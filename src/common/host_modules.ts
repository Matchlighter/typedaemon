import * as fs from "fs";
import * as json5 from "json5";
import { Module } from "module";
import * as path from "path";

import { registerSourceMap } from "../app_transformer/source_maps";
import { createHostRequire } from "./daemon_modules";
import { parseYaml } from "./ha_yaml";
import { convertTypescript, resolveModuleFile } from "./util";

type Loader = (file: string, src: string, graph: HostModuleGraph) => { exports: any };
const parseData = (parse: (src: string, file: string) => any): Loader => (file, src) => ({ exports: parse(src, file) });

/** How {@link HostModuleGraph} loads each file type, in resolution order */
const LOADERS: Record<string, Loader> = {
    ".ts": (file, src, graph) => {
        const { code, map } = convertTypescript(src, file);
        // Kept until the file loads again (which replaces it), so logged stack traces point into the TS
        registerSourceMap(file, map);
        return graph.compile(file, code);
    },
    ".js": (file, src, graph) => graph.compile(file, src),
    ".json": parseData(src => json5.parse(src)),
    ".yaml": parseData((src, filename) => parseYaml(src, { filename })),
    ".yml": parseData((src, filename) => parseYaml(src, { filename })),
};

/** Extensions a file loaded by {@link HostModuleGraph} (or a file it imports) may have, in resolution order */
export const HOST_MODULE_EXTENSIONS: readonly string[] = Object.keys(LOADERS);

/**
 * Loads user files that run in the host (daemon) context, such as config files and local plugins, outside Node's
 * module cache: every graph loads its files afresh, so a reload sees edits.
 *
 * TS, JS, JSON and YAML files may import each other by relative path; those load into this graph. Any other import
 * goes to Node, except TypeDaemon specifiers (`typedaemon/*`, `@td/*`), which load the running daemon's own modules.
 */
export class HostModuleGraph {
    private readonly modules = new Map<string, { exports: any }>();

    /** Every file loaded (or being loaded when a load failed), first loaded first */
    get files() { return [...this.modules.keys()] }

    /** Load `file` (absolute) and what it imports. Returns its exports */
    load(file: string): any {
        const cached = this.modules.get(file);
        if (cached) return cached.exports;
        // Recorded before anything can fail, so a failed load still names this file
        this.modules.set(file, { exports: undefined });

        const loader = LOADERS[path.extname(file)];
        if (!loader) throw new Error(`Unknown file type: ${file}`);
        this.modules.set(file, loader(file, fs.readFileSync(file).toString(), this));
        return this.modules.get(file).exports;
    }

    /** @internal Run JS `code` as module `file` of this graph */
    compile(file: string, code: string) {
        const mod = new Module(file) as any;
        mod.filename = file;
        mod.paths = (Module as any)._nodeModulePaths(path.dirname(file));
        // Registered before running, so import cycles see the partial exports (as with Node's own require)
        this.modules.set(file, mod);
        const hostRequire = createHostRequire(file);
        mod.require = (request: string) => {
            if (!request.match(/^\.{0,2}\//)) return hostRequire(request);
            return this.load(this.resolveImport(request, file));
        };
        mod._compile(code, file);
        return mod;
    }

    private resolveImport(request: string, fromFile: string) {
        const found = resolveModuleFile(path.resolve(path.dirname(fromFile), request), HOST_MODULE_EXTENSIONS);
        if (!found) throw new Error(`Cannot find '${request}' imported from ${fromFile}`);
        return found;
    }
}
