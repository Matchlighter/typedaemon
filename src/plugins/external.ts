import * as fs from "fs";
import * as path from "path";

import { createHostRequire, releaseHostModules } from "../common/daemon_modules";
import { HostModuleGraph } from "../common/host_modules";
import { resolveModuleFile } from "../common/util";
import type { PluginDefinition } from "./definition";
import { PluginLoadError, type PluginSource } from "./resolver";

/**
 * The plugin definition a loaded module provides: its default export (`export default definePlugin({ ... })`), or
 * the module itself (`module.exports = definePlugin({ ... })`). `origin` names the module in errors.
 */
export function pluginDefinitionFromModule(exports: any, origin: string): PluginDefinition {
    for (const candidate of [exports?.default, exports]) {
        if (typeof candidate?.load == "function") return candidate;
    }
    throw new PluginLoadError(`${origin} does not export a plugin definition (expected \`export default definePlugin({ load: () => MyPlugin })\`)`);
}

/** TS and JS only: `source` names a module, not data */
const PLUGIN_SOURCE_EXTENSIONS = [".ts", ".js"];

/**
 * Plugin types loaded from a local TS/JS file: config entries with `source`, a path relative to `baseDirectory()`.
 * The file runs in the host (unsandboxed) and loads afresh on each resolve, so a plugin restart picks up edits.
 */
export function localPluginSource(baseDirectory: () => string): PluginSource {
    return {
        resolve({ source }) {
            if (source == null) return undefined;
            if (typeof source != "string") throw new PluginLoadError(`Plugin \`source\` must be a path, got ${JSON.stringify(source)}`);

            const base = path.resolve(baseDirectory(), source);
            const file = resolveModuleFile(base, PLUGIN_SOURCE_EXTENSIONS);
            if (!file) throw new PluginLoadError(`Plugin source ${JSON.stringify(source)} not found (looked for ${base}[${PLUGIN_SOURCE_EXTENSIONS.join("|")}])`);

            const graph = new HostModuleGraph();
            try {
                const definition = pluginDefinitionFromModule(graph.load(file), file);
                return { definition, files: graph.files };
            } catch (ex) {
                if (ex instanceof PluginLoadError) throw new PluginLoadError(ex.message, graph.files);
                throw new PluginLoadError(`Failed to load plugin source ${file}: ${ex?.message ?? ex}`, graph.files, { cause: ex });
            }
        },
    };
}

/** An npm package name (optionally scoped), not a path */
const PACKAGE_NAME = /^(@[a-z0-9][\w.~-]*\/)?[a-z0-9][\w.~-]*$/i;

/**
 * Plugin types loaded from npm packages installed in `<baseDirectory()>/node_modules`: config entries without
 * `source` whose `type` is a package name (and not built in). The package's main export is the definition, as with
 * a local file. It (and everything it imports) runs in the host and loads through Node's module cache: the package's
 * own files stay cached until {@link releasePluginPackage}. TypeDaemon imports anywhere in it get the running daemon
 * (see `installDaemonModuleResolution`); packages should declare `typedaemon` as a peerDependency.
 */
export function packagePluginSource(baseDirectory: () => string): PluginSource {
    const installedDir = (type: unknown) => {
        if (typeof type != "string" || !PACKAGE_NAME.test(type)) return undefined;
        return path.join(baseDirectory(), "node_modules", type);
    };

    return {
        resolve({ type, source }) {
            if (source != null) return undefined;
            const dir = installedDir(type);
            if (!dir || !fs.existsSync(path.join(dir, "package.json"))) return undefined;

            // What a fix touches: the manifest (reinstalls rewrite it) and the entry file
            const watched = [path.join(dir, "package.json")];
            let definition: PluginDefinition;
            try {
                // From the config dir, so the package's own `exports`/`main` pick the entry. Resolving fails where the
                // load would (eg `exports` with only an `import` condition): package.json alone is watched then
                const hostRequire = createHostRequire(path.join(baseDirectory(), "package.json"));
                const entry = hostRequire.resolve(type);
                watched.push(entry);
                definition = pluginDefinitionFromModule(hostRequire(entry), type);
            } catch (ex) {
                // Failed loads leave their half-loaded files in Node's cache; drop them so a fix loads afresh
                releasePluginPackage(baseDirectory(), type);
                const [message, cause] = ex instanceof PluginLoadError
                    ? [ex.message, ex.cause]
                    : [`Failed to load plugin package ${JSON.stringify(type)}: ${ex?.message ?? ex}`, ex];
                throw new PluginLoadError(message, watched, { cause, package: type });
            }
            const warning = peerWarning(type, JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")));
            return { definition, hostedPackage: type, ...(warning ? { warnings: [warning] } : {}) };
        },
        unresolvedHint({ type, source }) {
            const dir = source == null && installedDir(type);
            if (dir) return `no package ${JSON.stringify(type)} is installed in ${path.join(baseDirectory(), "node_modules")} (add it to \`dependencies\`)`;
        },
    };
}

/**
 * Forget a plugin package loaded by {@link packagePluginSource} (its own files, not dependencies installed beside
 * it), so loading it again picks up a new version. For when no plugin uses it any more.
 */
export function releasePluginPackage(baseDirectory: string, name: string) {
    releaseHostModules(path.join(baseDirectory, "node_modules", name));
}

/** The `version` of package `name` installed in `<baseDirectory>/node_modules`; undefined if it isn't installed (or has none) */
export function installedPackageVersion(baseDirectory: string, name: string): string | undefined {
    try {
        return JSON.parse(fs.readFileSync(path.join(baseDirectory, "node_modules", name, "package.json"), "utf8")).version;
    } catch {
        return undefined;
    }
}

/** A warning about how a plugin package's `package.json` asks for TypeDaemon, if it's worth one */
function peerWarning(name: string, pkg: any): string | undefined {
    if (pkg?.dependencies?.typedaemon) {
        return `Plugin package ${JSON.stringify(name)} lists typedaemon in \`dependencies\`; make it a peerDependency (the running daemon's copy is used either way)`;
    }
}
