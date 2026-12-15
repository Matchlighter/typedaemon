import * as fs from "fs";
import * as json5 from "json5";
import { Module } from "module";
import * as path from "path";

import { createHostRequire } from "./daemon_modules";
import { parseYaml } from "./ha_yaml";
import { convertTypescript } from "./util";

/** Extensions a file loaded by {@link HostModuleGraph} (or a file it imports) may have, in resolution order */
export const HOST_MODULE_EXTENSIONS = [".ts", ".js", ".json", ".yaml", ".yml"];

/** The file a module path (absolute, maybe without extension, maybe a directory) names, or `undefined` */
export function resolveHostModuleFile(base: string, extensions = HOST_MODULE_EXTENSIONS): string | undefined {
    const candidates = [
        base,
        ...extensions.map(e => base + e),
        ...extensions.map(e => path.join(base, "index" + e)),
    ];
    return candidates.find(c => fs.statSync(c, { throwIfNoEntry: false })?.isFile());
}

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

        const src = fs.readFileSync(file).toString();
        const ext = path.extname(file);

        if (ext == ".json") {
            this.modules.set(file, { exports: json5.parse(src) });
        } else if (ext == ".yaml" || ext == ".yml") {
            this.modules.set(file, { exports: parseYaml(src, { filename: file }) });
        } else if (ext == ".ts" || ext == ".js") {
            const code = ext == ".ts" ? convertTypescript(src, file) : src;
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
        } else {
            throw new Error(`Unknown file type: ${file}`);
        }

        return this.modules.get(file).exports;
    }

    private resolveImport(request: string, fromFile: string) {
        const found = resolveHostModuleFile(path.resolve(path.dirname(fromFile), request));
        if (!found) throw new Error(`Cannot find '${request}' imported from ${fromFile}`);
        return found;
    }
}
