import type { OtherPluginConfig } from "../hypervisor/config_plugin";
import type { PluginClass, PluginDefinition } from "./definition";

/** The part of a plugin config entry resolvers see: `type` plus whatever else (eg. a future `source`) */
export type PluginLookup = Omit<OtherPluginConfig, "type"> & { type: string | null | undefined };

/** Somewhere plugin types come from (built-ins, local files, packages...) */
export interface PluginSource {
    /** The definition for this config entry, or `undefined` if this source doesn't provide it */
    resolve(config: PluginLookup): PluginDefinition | undefined | Promise<PluginDefinition | undefined>;
}

/** A source backed by a fixed map of type -> definition */
export function pluginSourceFromMap(definitions: Record<string, PluginDefinition>): PluginSource {
    return {
        resolve: ({ type }) => (type && Object.hasOwn(definitions, type)) ? definitions[type] : undefined,
    };
}

export class UnknownPluginTypeError extends Error {
    constructor(readonly type: string | null | undefined, readonly plugin_id?: string) {
        super(`No such plugin type ${JSON.stringify(type ?? null)}${plugin_id ? ` (plugin id ${JSON.stringify(plugin_id)})` : ""}`);
        this.name = "UnknownPluginTypeError";
    }
}

/** Resolves plugin config entries to definitions, asking each source in order */
export class PluginResolver {
    constructor(readonly sources: readonly PluginSource[]) { }

    async resolve(config: PluginLookup, plugin_id?: string): Promise<PluginDefinition> {
        for (const source of this.sources) {
            const def = await source.resolve(config);
            if (def) return def;
        }
        throw new UnknownPluginTypeError(config.type, plugin_id);
    }

    async resolveClass(config: PluginLookup, plugin_id?: string): Promise<PluginClass> {
        return (await this.resolve(config, plugin_id)).load();
    }
}
