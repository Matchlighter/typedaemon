import type { OtherPluginConfig } from "../hypervisor/config_plugin";
import type { PluginClass, PluginDefinition } from "./definition";

/** The part of a plugin config entry resolvers see: `type` plus whatever else (eg. `source`) */
export type PluginLookup = Omit<OtherPluginConfig, "type"> & { type?: string | null };

/** A config entry's plugin definition, and where it came from */
export interface PluginResolution {
    definition: PluginDefinition;
    /** A built-in plugin type (part of TypeDaemon) */
    builtin?: boolean;
    /** Files the definition was loaded from afresh (so a restart picks up edits); watched to restart on change */
    files?: string[];
    /**
     * The npm package the definition was loaded from (through Node's module cache), if any. It runs in the host, so
     * app sandboxes load it from the host too while the plugin exists, sharing the plugin's instance
     */
    hostedPackage?: string;
    /** Problems worth telling the user about that don't stop the plugin loading (logged by the plugin) */
    warnings?: string[];
}

/** Somewhere plugin types come from (built-ins, local files, packages...) */
export interface PluginSource {
    /** The definition for this config entry, or `undefined` if this source doesn't provide it */
    resolve(config: PluginLookup): PluginResolution | undefined | Promise<PluginResolution | undefined>;
    /** Why this source didn't resolve `config`, if it's worth saying (eg. "package not installed"); added to the error */
    unresolvedHint?(config: PluginLookup): string | undefined;
}

/** A source backed by a fixed map of type -> definition */
export function pluginSourceFromMap(definitions: Record<string, PluginDefinition>): PluginSource {
    return {
        resolve: ({ type }) => (type && Object.hasOwn(definitions, type)) ? { definition: definitions[type] } : undefined,
    };
}

/** A plugin type could not be loaded from where its config entry points */
export class PluginLoadError extends Error {
    /** The npm package the plugin type was being loaded from, if any: a (re)install of it may fix the load */
    readonly package?: string;

    /** `files`: what the load got to, so they can be watched for a fix */
    constructor(message: string, readonly files: string[] = [], options?: ErrorOptions & { package?: string }) {
        super(message, options);
        this.package = options?.package;
        this.name = "PluginLoadError";
    }
}

export class UnknownPluginTypeError extends Error {
    constructor(readonly type: string | null | undefined, readonly plugin_id?: string, readonly hints: string[] = []) {
        const which = plugin_id ? ` (plugin id ${JSON.stringify(plugin_id)})` : "";
        super(type == null
            ? `Plugin entry has no \`type\` or \`source\`${which}`
            : `No such plugin type ${JSON.stringify(type)}${which}${hints.length ? `: ${hints.join("; ")}` : ""}`);
        this.name = "UnknownPluginTypeError";
    }
}

export interface PluginResolverOptions {
    /**
     * Built-in plugin types. They resolve before any source, and an entry naming one may not give `source`: the file
     * would otherwise be silently ignored
     */
    builtins?: Record<string, PluginDefinition>;
}

/** Resolves plugin config entries to definitions: built-ins first, then each source in order */
export class PluginResolver {
    private readonly builtins: PluginSource;

    constructor(readonly sources: readonly PluginSource[], options: PluginResolverOptions = {}) {
        this.builtins = pluginSourceFromMap(options.builtins ?? {});
    }

    async resolve(config: PluginLookup, plugin_id?: string): Promise<PluginResolution> {
        const builtin = await this.builtins.resolve(config);
        if (builtin && config.source != null) {
            throw new PluginLoadError(`${JSON.stringify(config.type)} is a built-in plugin type; it can't be loaded from \`source\` (${JSON.stringify(config.source)}). Give the plugin type another name`);
        }
        if (builtin) return { ...builtin, builtin: true };

        for (const source of this.sources) {
            const resolution = await source.resolve(config);
            if (resolution) return resolution;
        }
        const hints = this.sources.map(s => s.unresolvedHint?.(config)).filter(Boolean);
        throw new UnknownPluginTypeError(config.type, plugin_id, hints);
    }

    async resolveClass(config: PluginLookup, plugin_id?: string): Promise<PluginClass> {
        return (await this.resolve(config, plugin_id)).definition.load();
    }
}
