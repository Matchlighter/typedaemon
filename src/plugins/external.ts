import * as fs from "fs";
import { createRequire } from "module";
import * as path from "path";

import { installDaemonModuleResolution } from "../common/daemon_modules";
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

/** Plugin types from npm packages: a `type` that names a package installed in the config dir (config `dependencies`) */
export interface PackagePluginSource extends PluginSource {
    /** Packages loaded as plugin types. They run in the host, so apps importing them share the plugin's instance */
    readonly packages: ReadonlySet<string>;
}

/**
 * Plugin types loaded from npm packages installed in `<baseDirectory()>/node_modules`: config entries without
 * `source` whose `type` is a package name (and not built in). The package's main export is the definition, as with
 * a local file. It (and everything it imports) runs in the host and loads through Node's module cache, so a new
 * version needs a daemon restart. TypeDaemon imports anywhere in it get the running daemon (see
 * `installDaemonModuleResolution`); packages should declare `typedaemon` as a peerDependency.
 */
export function packagePluginSource(baseDirectory: () => string): PackagePluginSource {
    const packages = new Set<string>();
    const installedDir = (type: unknown) => {
        if (typeof type != "string" || !PACKAGE_NAME.test(type)) return undefined;
        return path.join(baseDirectory(), "node_modules", type);
    };

    return {
        packages,
        resolve({ type, source }) {
            if (source != null) return undefined;
            const dir = installedDir(type);
            if (!dir || !fs.existsSync(path.join(dir, "package.json"))) return undefined;

            installDaemonModuleResolution();
            let exports: any;
            try {
                // From the config dir, so the package's own `exports`/`main` pick the entry
                exports = createRequire(path.join(baseDirectory(), "package.json"))(type);
            } catch (ex) {
                throw new PluginLoadError(`Failed to load plugin package ${JSON.stringify(type)}: ${ex?.message ?? ex}`, [], { cause: ex });
            }
            const definition = pluginDefinitionFromModule(exports, type);
            packages.add(type);

            const warnings = peerWarnings(type, JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")));
            return { definition, ...(warnings.length ? { warnings } : {}) };
        },
        unresolvedHint({ type, source }) {
            const dir = source == null && installedDir(type);
            if (dir) return `no package ${JSON.stringify(type)} is installed in ${path.join(baseDirectory(), "node_modules")} (add it to \`dependencies\`)`;
        },
    };
}

/** How a plugin package's `package.json` asks for TypeDaemon, if that's worth a warning */
function peerWarnings(name: string, pkg: any) {
    const warnings: string[] = [];
    if (pkg?.dependencies?.typedaemon) {
        warnings.push(`Plugin package ${JSON.stringify(name)} lists typedaemon in \`dependencies\`; make it a peerDependency (the running daemon's copy is used either way)`);
    }
    return warnings;
}
