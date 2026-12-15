import * as Module from "module";
import { createRequire } from "module";

import { TYPEDAEMON_PATH, resolveModuleFile } from "./util";

/**
 * Specifiers that name TypeDaemon itself, mapped (tsconfig `paths` style) onto its install. `@TYPEDAEMON` is the
 * TD source/dist root. Code importing these must get the running daemon's own modules, never another copy, or
 * `current`, `HyperWrapper`, `instanceof Plugin`, etc. break.
 */
export const PATH_ALIASES = {
    "@td": "@TYPEDAEMON",
    "@td/ha": "@TYPEDAEMON/plugins/home_assistant/api",
    "@td/mqtt": "@TYPEDAEMON/plugins/mqtt/api",
    "@td/http": "@TYPEDAEMON/plugins/http/api",
    "@td/types": "@TYPEDAEMON/types",
    "@td/util/*": "@TYPEDAEMON/runtime/util/*",
    "typedaemon": "@TYPEDAEMON",
    "typedaemon/*": "@TYPEDAEMON/*",
}

/** Dist ships `.js`; dev runs `src/` (`.ts`) */
const SOURCE_EXTENSIONS = [".js", ".ts"];

function matchAlias(request: string): string | undefined {
    const exact = PATH_ALIASES[request];
    if (exact) return exact;

    let best: { prefix: string, target: string } | undefined;
    for (const [pattern, target] of Object.entries(PATH_ALIASES)) {
        if (!pattern.endsWith("/*")) continue;
        const prefix = pattern.slice(0, -1);
        if (request.startsWith(prefix) && (!best || prefix.length > best.prefix.length)) {
            best = { prefix, target: target.replace("*", request.slice(prefix.length)) };
        }
    }
    return best?.target;
}

/**
 * The file of the running daemon that a TypeDaemon specifier (`typedaemon`, `typedaemon/plugin`, `@td/ha`, ...)
 * names. `undefined` if the request isn't one, or names nothing.
 */
export function resolveDaemonModule(request: string): string | undefined {
    const target = matchAlias(request);
    if (!target) return undefined;
    return resolveModuleFile(target.replace("@TYPEDAEMON", TYPEDAEMON_PATH), SOURCE_EXTENSIONS);
}

type ResolveHook = (specifier: string, context: object, nextResolve: (specifier: string, context: object) => unknown) => unknown;
type RegisterHooks = (hooks: { resolve: ResolveHook }) => void;

let resolutionInstalled = false;

/**
 * Make every `require`/`import` of a TypeDaemon specifier in host (unsandboxed) code load the running daemon's own
 * module, wherever it's made from: config files, local plugins, and plugin packages plus their dependencies, even if
 * one installed its own copy of `typedaemon`. Process-wide and idempotent. Sandboxed apps resolve through vm2's
 * resolver instead (see vm.ts), which maps the same specifiers.
 */
export function installDaemonModuleResolution() {
    if (resolutionInstalled) return;
    // `module.registerHooks` (Node >= 22.15; not in our @types/node yet): in-thread hooks for both `require` and `import`
    const registerHooks: RegisterHooks | undefined = (Module as any).registerHooks;
    if (typeof registerHooks != "function") {
        throw new Error(`TypeDaemon needs Node.js 22.15 or newer (module.registerHooks); this is ${process.version}`);
    }
    registerHooks({
        resolve(specifier, context, nextResolve) {
            // An absolute path suits both resolvers (`require` takes no file: URLs; `import` reads it as one)
            return nextResolve(resolveDaemonModule(specifier) ?? specifier, context);
        },
    });
    resolutionInstalled = true;
}

/**
 * A Node `require` for host-context code at `fromFile` (config files, local plugins) that loads TypeDaemon
 * specifiers from the running daemon, and everything else as Node would.
 */
export function createHostRequire(fromFile: string) {
    installDaemonModuleResolution();
    return createRequire(fromFile);
}
