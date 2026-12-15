
import { merger } from "@matchlighter/common_library/data/config";

import type { PluginDefinitionConfig } from "../plugins/definition";
import { LogLevel } from "./logging";

/** Options every plugin entry accepts */
export interface BasePluginConfig {
    watch?: {
        /** Restart the plugin when its config entry changes (unless the plugin applies the change in place) */
        config?: boolean;
    }

    logging?: {
        /** Log file, relative to the config directory */
        file?: string;
        level?: LogLevel;
    }
}

/** A plugin of a type not built in */
export interface OtherPluginConfig {
    /** The plugin type */
    type: string;
    [key: string]: any;
}

/** What a plugin type declares in {@link PluginRegistry} */
export interface PluginRegistryEntry {
    /** The type's config entry (including `type: "<name>"`) */
    config: any;
    /** The type's API, as `get_plugin(id, "<name>")` returns it */
    api?: any;
}

/**
 * Maps plugin `type` names to their config and API types. Built-in and external plugin types alike are added by
 * augmentation (`declare module "typedaemon/plugin"`, or `"@td"`), eg.:
 *
 * ```ts
 * declare module "typedaemon/plugin" {
 *     interface PluginRegistry { counter: PluginRegistration<typeof counterPlugin, CounterApi> }
 * }
 * ```
 */
export interface PluginRegistry {}

/** Builds a {@link PluginRegistry} entry from a plugin definition (its config type) and the type's API */
export type PluginRegistration<D, A = never> = { config: PluginDefinitionConfig<D> } & ([A] extends [never] ? {} : { api: A });

/** A registered plugin type */
export type PluginType = keyof PluginRegistry & string;
/** The config entry type of plugin type `P` */
export type PluginConfig<P extends PluginType> = PluginRegistry[P] extends { config: infer C } ? C : never;
/** Plugin types that declare an API */
export type PluginTypeWithApi = { [K in PluginType]: PluginRegistry[K] extends { api: any } ? K : never }[PluginType];
/** The API of plugin type `P` */
export type PluginApiOf<P extends PluginTypeWithApi> = PluginRegistry[P] extends { api: infer A } ? A : never;

/** A plugin entry as the daemon handles it: `type` selects the plugin, the rest is that plugin's business */
export type PluginConfiguration = BasePluginConfig & OtherPluginConfig;

/**
 * Entries for `Configuration.plugins`: `type` must be a registered plugin type, and the rest is checked against that
 * type's config. (An external plugin type must be registered too; use `config: any` there to opt out of checking.)
 */
export type PluginEntryConfiguration = [PluginType] extends [never]
    ? PluginConfiguration
    : BasePluginConfig & { [K in PluginType]: PluginConfig<K> }[PluginType];

export const defaultPluginConfig: PluginConfiguration = {
    type: null,
}

export const PluginConfigMerger = merger<PluginConfiguration>({
    watch: merger(),
    logs: merger({

    }, (v) => (typeof v == 'string' ? { file: v } : v)),
})

