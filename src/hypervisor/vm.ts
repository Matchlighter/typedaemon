

import * as babel from "@babel/core";
import * as fs from "fs";
import * as json5 from 'json5';
import * as Module from "module";
import * as VM from "vm2";
import * as path from "path";

import { loadTsConfig } from "load-tsconfig";
import { createMatchPath } from 'tsconfig-paths';

import { APP_BABEL_CONFIG } from "../app_transformer";
import { registerSourceMap } from "../app_transformer/source_maps";
import { toMs, type Duration } from "../common/duration";
import { parseYaml } from "../common/ha_yaml";
import { TD_MODULES_PATH, TYPEDAEMON_PATH, patch } from "../common/util";
import { ApplicationInstance } from "./application_instance";
import { CONSOLE_METHODS, logMessage } from "./logging";
import { patchModule } from "./vm_patches";

type VMExtensions = Record<`.${string}`, (mod: Module, filename: string) => void>;

interface VMInternalResolver {
    checkPath(path: string): boolean;
    pathContext(filename: string, filetype: string): 'host' | 'sandbox'
    resolve(mod: Module, x: string | symbol, options, ext: Record<string, VMExtensions>, direct: boolean): string;
    genLookupPaths(curPath: string): string[];

    loadNodeModules(x: string, dirs: string[], extList: string[]): string;

    customResolver
    compiler
    strict
    packageCache: any;
    scriptCache: any;
}

interface VMModule {
    _extensions: VMExtensions;
    globalPaths: string[];
}

export const PATH_ALIASES = {
    "@td": "@TYPEDAEMON",
    "@td/ha": "@TYPEDAEMON/plugins/home_assistant/api",
    "@td/mqtt": "@TYPEDAEMON/plugins/mqtt/api",
    "@td/http": "@TYPEDAEMON/plugins/http/api",
    "@td/types": "@TYPEDAEMON/types",
    "@td/util/*": "@TYPEDAEMON/runtime/util/*",
    "typedaemon/*": "@TYPEDAEMON/*",
}

export const TYPE_ALIASES = {
    ...PATH_ALIASES,
    "mobx": "@SYS_NODE_MODULES/mobx",
    "axios": "@SYS_NODE_MODULES/axios",
    // The generated entity types augment ha-typegen, and @td re-exports it: both must resolve to this one copy (with
    // TD's own sources in developer mode, they'd otherwise reach TD's node_modules copy, and the augmentation is lost)
    "ha-typegen": "@SYS_NODE_MODULES/ha-typegen",
}

export async function loadPathMaps(entrypoint: string) {
    const path_maps = {};

    // TODO Allow user to specify additional aliases

    const LOAD_TS_MAPS = false;
    if (LOAD_TS_MAPS) {
        const loadedConfig = loadTsConfig(path.dirname(entrypoint));
        for (let cfg of loadedConfig.files) {
            const data = await fs.promises.readFile(cfg);
            const fl = json5.parse(data.toString());
            const paths: Record<string, string[]> = fl.compilerOptions?.paths || {};
            for (let [p, r] of Object.entries(paths)) {
                if (p == '*') continue;

                path_maps[p] = r.map(m => {
                    if (m.match(/^\.\.?\//)) {
                        m = path.join(path.dirname(cfg), m)
                    }
                    return m;
                })
            }
        }
    }

    for (let [k, v] of Object.entries(PATH_ALIASES)) {
        path_maps[k] = [v.replace("@TYPEDAEMON", TYPEDAEMON_PATH).replace("@SYS_NODE_MODULES", TD_MODULES_PATH)]
    }

    return path_maps;
}

const SYSTEM_MODULES: (string | RegExp)[] = [
    'mobx',
    'typedaemon',
    'axios',
]
const EXTENSIONS = ["js", "ts", "jsx", "tsx"];

function isSystemModule(x: string) {
    let matched = false;
    for (let sm of SYSTEM_MODULES) {
        if (sm instanceof RegExp) {
            if (x.match(sm)) {
                matched = true;
                break;
            };
        } else {
            if (x == sm || x.startsWith(sm + '/')) {
                matched = true;
                break;
            }
        }
    }
    return matched;
}

/**
 * Inject TD-managed install locations into a VM module lookup chain:
 * the app's own dependencies take precedence; pre-installed packages in the config root are the fallback.
 */
export function injectModuleLookupPaths(paths: string[], dirs: { appModules: string, configModules: string }) {
    paths = [...paths];
    if (!paths.includes(dirs.appModules)) paths.unshift(dirs.appModules);
    if (!paths.includes(dirs.configModules)) paths.push(dirs.configModules);
    return paths;
}

/** Name of the npm package a file belongs to (by its innermost `node_modules` dir), if it is in one */
export function packageNameOf(filename: string): string | undefined {
    const marker = `${path.sep}node_modules${path.sep}`;
    const idx = filename.lastIndexOf(marker);
    if (idx < 0) return undefined;
    const parts = filename.slice(idx + marker.length).split(path.sep);
    return parts[0].startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

/** Does `filename` belong to a package matched by a `hosted_modules` entry (exact name, or RegExp tested on the name) */
export function isHostedPackageFile(filename: string, hosted: readonly (string | RegExp)[] | undefined) {
    if (!hosted?.length) return false;
    const name = packageNameOf(filename);
    if (!name) return false;
    return hosted.some(h => h instanceof RegExp ? h.test(name) : h === name);
}

export function determineModuleContext(filename: string, hosted?: readonly (string | RegExp)[]) {
    if (filename.startsWith(TYPEDAEMON_PATH)) {
        let sys_rel = path.relative(TYPEDAEMON_PATH, filename);

        if (!sys_rel.startsWith("node_modules/")) { // In dev, node_modules are a subdir of TD
            if (sys_rel.match(/^(\w+\/)?runtime\/util\//)) {
                return "sandbox";
            }

            return "host";
        }
    }

    if (filename.startsWith(TD_MODULES_PATH)) {
        let sys_rel = path.relative(TD_MODULES_PATH, filename);

        if (isSystemModule(sys_rel)) {
            return "host";
        }
    }

    // Packages the user asked to always load in the host (shared across apps)
    if (isHostedPackageFile(filename, hosted)) return "host";

    return "sandbox";
}

const _eval_in_module = (code: string, scope?: any) => {
    const gcode = [];
    gcode.push("(function() {");
    if (scope) {
        for (let k of Object.keys(scope)) {
            gcode.push(`const ${k} = this["${k}"];`);
        }
    }
    gcode.push("return (" + code + ");");
    gcode.push("});");

    const finalCode = gcode.join('\n');
    return eval(finalCode).call(scope || {});
}

const STD_APPEND = `
module.exports._eval_in_module = ${_eval_in_module.toString()};
`;

/**
 * Timer globals for an app sandbox that track every live timer so they can all be cleared when the app shuts down.
 * `delay` may also be a duration string (eg `"5m"`); see `gen.globals.d.ts` for the matching app typings.
 * Node's Timeout handles are interchangeable between clearTimeout/clearInterval, so one set tracks both kinds.
 */
export function createSandboxTimers() {
    const live = new Set<NodeJS.Timeout>();

    const clear = (id: NodeJS.Timeout) => {
        clearTimeout(id);
        live.delete(id);
    }

    const globals = {
        setTimeout: (callback: (...args: any[]) => void, delay?: Duration, ...args: any[]) => {
            const timer = setTimeout(() => {
                // One-shot: no longer live once fired
                live.delete(timer);
                callback(...args);
            }, toMs(delay));
            live.add(timer);
            return timer;
        },
        setInterval: (callback: (...args: any[]) => void, delay?: Duration, ...args: any[]) => {
            // Stays live until explicitly cleared (or app shutdown)
            const timer = setInterval(callback, toMs(delay), ...args);
            live.add(timer);
            return timer;
        },
        clearTimeout: clear,
        clearInterval: clear,
    };

    return {
        globals,
        clearAll() {
            for (let t of live) clearTimeout(t);
            live.clear();
        },
        get size() { return live.size },
    };
}

export async function createApplicationVM(app: ApplicationInstance) {
    const consoleMethods: Console = {} as any;
    for (let m of CONSOLE_METHODS) {
        consoleMethods[m] = (...args) => app.logClientMessage(m, ...args)
    }
    consoleMethods["log"] = (...args) => {
        consoleMethods.info(...args)
    }

    const matchPath = createMatchPath(
        path.dirname(app.entrypoint),
        await loadPathMaps(app.entrypoint),
    );

    const lookupDirs = {
        appModules: path.join(app.shared_operating_directory, "node_modules"),
        // Pre-installed packages (global `dependencies` config)
        configModules: path.join(app.hypervisor.working_directory, "node_modules"),
    };

    const sandboxTimers = createSandboxTimers();
    app.cleanups.append(() => sandboxTimers.clearAll());

    const vm = new VM.NodeVM({
        sourceExtensions: EXTENSIONS,

        sandbox: {
            ...sandboxTimers.globals,
            console: consoleMethods,
            Symbol: Symbol,
            IS_TYPEDAEMON_VM: true,
        },

        console: 'redirect',

        compiler: (code, filename) => {
            if (filename.includes("node_modules")) return code;

            const result = babel.transformSync(code, {
                ...APP_BABEL_CONFIG,
                filename,
            })

            const sourceMapCleanup = registerSourceMap(filename, result.map);
            app.cleanups.append(sourceMapCleanup);

            const transpiled = result.code + `;\n` + STD_APPEND;
            // console.log(filename, transpiled);
            return transpiled;
        },

        require: {
            builtin: ['*'],
            context: "host",
            external: true,
            customRequire(id) {
                logMessage("debug", `Requiring host module '${id}'`)

                let mod = require(id);
                mod = patchModule(id, mod);

                return mod;
            },
            // Fallback Resolver if nothing else works
            resolve(moduleName, parentDirname) {
                return null;
            },
        },
    })

    const vmResolver: VMInternalResolver = vm['_resolver'];

    patch(vmResolver, 'pathContext', original => function (filename, filetype) {
        return determineModuleContext(filename, app.hypervisor.currentConfig?.hosted_modules);
    });

    // Can the specified file be loaded by the VM
    patch(vmResolver, 'checkPath', original => function (filename) {
        return true;
    });

    patch(vmResolver, 'resolve', original => function (...args) {
        let [calling_module, requested_module, opts, extension_handlers, direct] = args;

        const mappedPath = matchPath(requested_module as string);
        if (mappedPath) requested_module = mappedPath;

        const resolvedTo: string = original.call(this, calling_module, requested_module, opts, extension_handlers, direct)
        // resolvedTo should be either an absolute path or an internal module. Don't try to watch an internal
        // TODO Watch client node_modules in a better way (eg detect re-installation)
        if (resolvedTo.startsWith('/') && !resolvedTo.includes(TD_MODULES_PATH)) {
            app.markFileDependency(resolvedTo, calling_module.filename);
        }
        logMessage("debug", `Resolved module '${requested_module.toString()}' from ${calling_module.filename} to ${resolvedTo}`);
        return resolvedTo;
    })

    const system_modules_folders = vmResolver.genLookupPaths(TD_MODULES_PATH)

    patch(vmResolver, 'genLookupPaths', original => function (curPath) {
        return injectModuleLookupPaths(original(curPath), lookupDirs);
    });

    patch(vmResolver, 'loadNodeModules', original => function (x, dirs, extList) {
        // Ensure typedaemon, MobX, etc. will _never_ load from an application's node_modules.
        if (isSystemModule(x)) {
            const resolv = original(x, system_modules_folders, extList);
            if (resolv) return resolv;
            logMessage("warn", `${x} was determined to be a system module, but it could not be found in the system. Falling back to app resolution.`)
        }

        return original(x, dirs, extList);
    });

    const vmModule: VMModule = vm['_Module'];
    vmModule._extensions[".yml"] = vmModule._extensions[".yaml"] = (mod, filename) => {
        const yaml = fs.readFileSync(filename).toString();
        const parsed = parseYaml(yaml, { filename })
        mod.exports = parsed;
    }
    vmModule._extensions[".json"] = (mod, filename) => {
        const raw = fs.readFileSync(filename).toString();
        const parsed = json5.parse(raw);
        mod.exports = parsed;
    }

    return vm;
}
