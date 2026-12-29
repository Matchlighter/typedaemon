import * as fs from "fs";
import * as path from "path";
import { Worker } from "worker_threads";

import { resolveModuleFile } from "../common/util";
import { transpileApp, type TranspiledFile } from "./transpile";
import type { TranspileRequest, TranspileResponse } from "./transpile_worker";

/** Extensions of app source files, which are transpiled when loaded */
export const APP_SOURCE_EXTENSIONS = ["js", "ts", "jsx", "tsx"];
const DOTTED_EXTENSIONS = APP_SOURCE_EXTENSIONS.map(e => "." + e);

/** The worker holds its own copy of Babel, so it only lives while apps are (re)loading */
const WORKER_IDLE_MS = 30_000;

/** Relative `require`s in transpiled (CommonJS) code */
const RELATIVE_REQUIRE = /\brequire\(\s*["'](\.{1,2}\/[^"']*)["']\s*\)/g;

function startWorker() {
    const file = path.join(__dirname, "transpile_worker");
    if (!__filename.endsWith(".ts")) return new Worker(file + ".js");
    // Running from source (dev, tests): Node can't load TD's TypeScript by itself
    const boot = `require("ts-node").register({ transpileOnly: true }); require(${JSON.stringify(file + ".ts")});`;
    return new Worker(boot, { eval: true, execArgv: [] });
}

/**
 * Transpiles app sources, keeping the latest result per file. Apps share the main thread and the sandbox compiles
 * synchronously as it `require`s, so transpiling there stalls every app: `prepare` does it in a worker beforehand.
 */
export class AppTranspiler {
    private readonly cache = new Map<string, { source: string, result: TranspiledFile }>();
    private worker?: Worker;
    private idleTimer?: NodeJS.Timeout;
    private nextId = 0;
    private readonly pending = new Map<number, (result: TranspiledFile | undefined) => void>();

    /** The transpiled `source` of `filename`. Transpiles on this thread unless prepared (or loaded before, unchanged) */
    transpile(source: string, filename: string): TranspiledFile {
        const cached = this.cached(source, filename);
        if (cached) return cached;
        const result = transpileApp(source, filename);
        this.cache.set(filename, { source, result });
        return result;
    }

    /**
     * Transpile `entrypoint` and the files it imports by relative path, off this thread. Never rejects: whatever
     * can't be prepared is left to `transpile`, which throws the error where the app loads the file.
     */
    async prepare(entrypoint: string): Promise<void> {
        const seen = new Set<string>();
        const visit = async (file: string): Promise<void> => {
            if (seen.has(file) || file.includes("node_modules") || !DOTTED_EXTENSIONS.includes(path.extname(file))) return;
            seen.add(file);
            const source = await fs.promises.readFile(file, "utf8").catch(() => undefined);
            if (source === undefined) return;

            let result = this.cached(source, file);
            if (!result) {
                result = await this.transpileInWorker(source, file);
                if (!result) return;
                this.cache.set(file, { source, result });
            }

            const imports = [...result.code.matchAll(RELATIVE_REQUIRE)]
                .map(([, request]) => resolveModuleFile(path.resolve(path.dirname(file), request), DOTTED_EXTENSIONS));
            await Promise.all(imports.filter(f => f).map(visit));
        };
        await visit(entrypoint);
    }

    private cached(source: string, filename: string) {
        const entry = this.cache.get(filename);
        return entry?.source === source ? entry.result : undefined;
    }

    private transpileInWorker(source: string, filename: string) {
        return new Promise<TranspiledFile | undefined>(resolve => {
            const id = this.nextId++;
            this.pending.set(id, resolve);
            clearTimeout(this.idleTimer);
            try {
                this.worker ??= this.openWorker();
                this.worker.ref();
                this.worker.postMessage({ id, source, filename } satisfies TranspileRequest);
            } catch {
                this.settle(id, undefined);
            }
        });
    }

    private openWorker() {
        const worker = startWorker();
        worker.on("message", ({ id, result }: TranspileResponse) => this.settle(id, result));
        // A broken worker only costs the stall it would have saved. The next request starts a new one
        const onGone = () => {
            if (this.worker !== worker) return;
            this.worker = undefined;
            for (const id of [...this.pending.keys()]) this.settle(id, undefined);
        };
        worker.on("error", onGone);
        worker.on("exit", onGone);
        return worker;
    }

    private settle(id: number, result: TranspiledFile | undefined) {
        this.pending.get(id)?.(result);
        this.pending.delete(id);
        if (this.pending.size) return;
        // Doesn't keep the process alive while idle
        this.worker?.unref();
        clearTimeout(this.idleTimer);
        this.idleTimer = setTimeout(() => this.close(), WORKER_IDLE_MS);
        this.idleTimer.unref();
    }

    /** Stop the worker, if running. Later requests start a new one */
    close() {
        clearTimeout(this.idleTimer);
        const worker = this.worker;
        this.worker = undefined;
        for (const id of [...this.pending.keys()]) this.settle(id, undefined);
        clearTimeout(this.idleTimer);
        void worker?.terminate();
    }
}

/** Shared by all apps: files they have in common are transpiled once */
export const appTranspiler = new AppTranspiler();
