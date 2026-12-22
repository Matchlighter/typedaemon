
import { merger } from "@matchlighter/common_library/data/config";

import type { PluginDefinitionAppConfig, PluginDefinitionConfig } from "../plugins/definition";
import type { HomeAssistantApi } from "../plugins/home_assistant/api";
import type { homeAssistantPlugin } from "../plugins/home_assistant/definition";
import type { HttpApi } from "../plugins/http/api";
import type { httpPlugin } from "../plugins/http/definition";
import type { MqttApi } from "../plugins/mqtt/api";
import type { mqttPlugin } from "../plugins/mqtt/definition";
import { LogLevel } from "./logging";

/** Options every plugin entry accepts */
export interface BasePluginConfig {
    /**
     * Load the plugin type from this TS/JS file (relative to the config directory), which must
     * `export default definePlugin({ ... })` (from `typedaemon/plugin`). Built-in types take precedence over `source`.
     * The file runs in the daemon, unsandboxed. Edits apply on plugin restart (automatic with `watch.source: true`).
     *
     * @experimental
     */
    source?: string;

    watch?: {
        /** Restart the plugin when its config entry changes (unless the plugin applies the change in place) */
        config?: boolean;
        /**
         * Restart the plugin when a file it was loaded from (`source` and its local imports) changes. Default `false`:
         * plugin code runs unsandboxed, so a plugin that doesn't release what it holds (see `addCleanup`) leaks on
         * every reload.
         */
        source?: boolean;
    }

    /**
     * Sentry DSN for this plugin's errors, overriding its author's (see `sentry.enable_remote`). `null` or `''`: don't
     * report this plugin's errors. Unset: the author's DSN; for a built-in plugin, `sentry.system_dsn`. An external
     * plugin with neither reports nothing.
     */
    sentry_dsn?: string | null;

    logging?: {
        /** Log file, relative to the config directory */
        file?: string;
        level?: LogLevel;
    }
}

/** The unchecked part of a {@link PluginConfiguration}: `type` plus any plugin-specific options */
export interface OtherPluginConfig {
    /** The plugin type (absent for a `source` plugin without one) */
    type?: string;
    [key: string]: any;
}

/**
 * Maps plugin `type` names to their config and API types. Built-in types are declared here, so any program that sees
 * the registry sees them (an augmentation elsewhere only applies where its file is part of the program). External
 * types are added by augmentation of `typedaemon/plugin` (not `@td`: TypeScript merges only one module's augmentations
 * of a re-exported interface, and plugin packages can't name `@td`), eg.:
 *
 * ```ts
 * declare module "typedaemon/plugin" {
 *     interface PluginRegistry { counter: PluginRegistration<typeof counterPlugin, CounterApi> }
 * }
 * ```
 */
export interface PluginRegistry {
    home_assistant: PluginRegistration<typeof homeAssistantPlugin, HomeAssistantApi>;
    mqtt: PluginRegistration<typeof mqttPlugin, MqttApi>;
    http: PluginRegistration<typeof httpPlugin, HttpApi>;
}

/** Builds a {@link PluginRegistry} entry from a plugin definition (its config types) and the type's API */
export type PluginRegistration<D, A = never> = { config: PluginDefinitionConfig<D>, app_config: PluginDefinitionAppConfig<D> } & ([A] extends [never] ? {} : { api: A });

/** A registered plugin type */
export type PluginType = keyof PluginRegistry & string;
/** The (checked) config entry of registered plugin type `P`, as declared in {@link PluginRegistry} */
export type PluginConfig<P extends PluginType> = PluginRegistry[P] extends { config: infer C } ? C : never;
/** The per-app config (an app's `plugins.<plugin id>`) of registered plugin type `P`; `never` if it takes none */
export type PluginAppConfig<P extends PluginType> = PluginRegistry[P] extends { app_config: infer A } ? A : never;
/** Plugin types that declare an API */
export type PluginTypeWithApi = { [K in PluginType]: PluginRegistry[K] extends { api: any } ? K : never }[PluginType];
/** The API of plugin type `P` */
export type PluginApiOf<P extends PluginTypeWithApi> = PluginRegistry[P] extends { api: infer A } ? A : never;

/**
 * Maps configured plugin ids (keys of `plugins`) to their `type`, so `get_plugin(id)` is typed.
 *
 * Populated by the generated `.typedaemon/gen.plugins.d.ts` via `declare module "@td"` augmentation.
 * Plugins configured without a `type` are not listed.
 */
export interface PluginIdRegistry {}

/** The API of the configured plugin `K` (its type's API, as declared in {@link PluginRegistry}) */
export type PluginIdApi<K extends keyof PluginIdRegistry> =
    PluginIdRegistry[K] extends infer T extends PluginTypeWithApi ? PluginApiOf<T> : never;

/**
 * An app's `plugins` option: per-app config for each configured plugin, by plugin id, checked against the plugin
 * type's app config. Plugins configured without a `type` aren't listed (see {@link PluginIdRegistry}), so can't be given
 * any; until the registry is generated, anything goes.
 */
export type AppPluginsConfiguration = [keyof PluginIdRegistry] extends [never]
    ? Record<string, any>
    : { [K in keyof PluginIdRegistry]?: PluginIdRegistry[K] extends infer T extends PluginType ? PluginAppConfig<T> : never };

/** Ids of configured plugins whose type declares an API */
export type PluginIdWithApi = { [K in keyof PluginIdRegistry]: PluginIdRegistry[K] extends PluginTypeWithApi ? K : never }[keyof PluginIdRegistry];

/**
 * A plugin loaded from `source` without a `type`: needs no {@link PluginRegistry} entry, and its options aren't
 * checked. Give `type` (registered, eg. by the plugin file's own augmentation) to have them checked.
 */
export interface SourcePluginConfig extends BasePluginConfig {
    source: string;
    type?: undefined;
    [key: string]: any;
}

/**
 * Any plugin entry, unchecked: `type` (and/or `source`) selects the plugin, the rest is that plugin's business. What
 * the daemon handles once config is loaded. For writing config, see {@link PluginEntryConfiguration}.
 */
export type PluginConfiguration = BasePluginConfig & OtherPluginConfig;

/**
 * An entry as written in `Configuration.plugins` (the checked counterpart of {@link PluginConfiguration}, as
 * `AppEntryConfiguration` is of `AppConfiguration`): `type` must be a registered plugin type, and the rest is checked against that
 * type's config. (An external plugin type must be registered too; use `config: any` there to opt out of checking.)
 * Or a {@link SourcePluginConfig}: a plugin file without `type`, unchecked.
 */
export type PluginEntryConfiguration = (BasePluginConfig & { [K in PluginType]: PluginConfig<K> }[PluginType]) | SourcePluginConfig;

export const defaultPluginConfig: PluginConfiguration = {
    type: null,
}

export const PluginConfigMerger = merger<PluginConfiguration>({
    watch: merger(),
    logs: merger({

    }, (v) => (typeof v == 'string' ? { file: v } : v)),
})

