import * as fs from "fs";
import { createRequire } from "module";
import * as path from "path";

import { TYPEDAEMON_PATH } from "./util";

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

const isFile = (p: string) => fs.statSync(p, { throwIfNoEntry: false })?.isFile();

/**
 * The file of the running daemon that a TypeDaemon specifier (`typedaemon`, `typedaemon/plugin`, `@td/ha`, ...)
 * names. `undefined` if the request isn't one, or names nothing.
 */
export function resolveDaemonModule(request: string): string | undefined {
    const target = matchAlias(request);
    if (!target) return undefined;

    const base = target.replace("@TYPEDAEMON", TYPEDAEMON_PATH);
    const candidates = [
        ...SOURCE_EXTENSIONS.map(e => base + e),
        ...SOURCE_EXTENSIONS.map(e => path.join(base, "index" + e)),
    ];
    return candidates.find(isFile);
}

/**
 * A Node `require` for host-context code at `fromFile` (config files, local plugins) that loads TypeDaemon
 * specifiers from the running daemon, and everything else as Node would.
 */
export function createHostRequire(fromFile: string) {
    const nodeRequire = createRequire(fromFile);
    return (request: string) => nodeRequire(resolveDaemonModule(request) ?? request);
}
