import * as path from "path";

import { HostModuleGraph, resolveHostModuleFile } from "../common/host_modules";
import type { PluginDefinition } from "./definition";
import type { PluginSource } from "./resolver";

/** A plugin type could not be loaded from where its config entry points */
export class PluginLoadError extends Error {
    /** `files`: what the load got to, so they can be watched for a fix */
    constructor(message: string, readonly files: string[] = [], options?: ErrorOptions) {
        super(message, options);
        this.name = "PluginLoadError";
    }
}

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
            const file = resolveHostModuleFile(base, PLUGIN_SOURCE_EXTENSIONS);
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
