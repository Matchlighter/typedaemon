/**
 * Boots a real Hypervisor in a separate plain Node process (ts-node). For checks that need TypeDaemon loaded through
 * Node's own module cache, as in production: under vitest the daemon's modules live in vitest's module graph, so host
 * code that `require`s `typedaemon/*` would not get the same instances.
 */
import { execFile } from "child_process";
import * as path from "path";

/** Prefixes the child's result line on stdout */
export const RESULT_MARKER = "@@TD_CHECK_RESULT ";

const REPO = path.resolve(__dirname, "../..");

/**
 * Run the daemon over config dir `wd` (its config should pin `dashboard.port: 0`, `sentry.system_dsn: null`) and,
 * once started, `checkFile`: a TS file (loaded like a config file) default-exporting `(hv) => result`. Resolves to
 * the JSON-serializable result; rejects with the check's error.
 */
export function runNodeHypervisor(wd: string, checkFile: string, { timeout = 30000 } = {}): Promise<any> {
    const tsNode = path.join(REPO, "node_modules/.bin/ts-node");
    const main = path.join(__dirname, "node_hypervisor_main.ts");
    return new Promise((resolve, reject) => {
        execFile(tsNode, ["--transpile-only", "--project", path.join(REPO, "tsconfig.json"), main, wd, checkFile], { cwd: REPO, timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
            const line = stdout.split("\n").find(l => l.startsWith(RESULT_MARKER));
            if (!line) return reject(new Error(`Hypervisor process gave no result${err ? ` (${err.message})` : ""}\n${stdout}\n${stderr}`));
            const { result, error } = JSON.parse(line.slice(RESULT_MARKER.length));
            if (error) return reject(new Error(`Check failed in hypervisor process:\n${error}`));
            resolve(result);
        });
    });
}
