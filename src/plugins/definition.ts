import type { PluginInstance } from "../hypervisor/plugin_instance";
import { registerInternalKeyPrefix } from "../hypervisor/persistent_storage";
import type { Plugin } from "./base";

/**
 * What the core needs to know about a plugin type without loading the plugin itself. Keep it plain data.
 */
export interface PluginManifest {
    /** Prefixes of persisted keys that are TypeDaemon bookkeeping rather than user data */
    internalKeyPrefixes?: string[];
    /**
     * Sentry DSN for this plugin type's errors (external plugins only; built-in ones report to TypeDaemon's). TypeDaemon
     * routes the plugin's errors there. Not used when the user turns `sentry.enable_remote` off, or sets the plugin's
     * own `sentry_dsn` (which may turn reporting off).
     */
    sentry_dsn?: string;
}

/** A plugin class, as TypeDaemon constructs it */
export type PluginClass<C = any> = new (instance: PluginInstance) => Plugin<C>;

/**
 * Everything about one plugin type. `C` is the plugin's config type, `A` the type of its per-app config (an app's
 * `plugins.<plugin id>`; `never`: takes none). Both are only carried in the type.
 *
 * The class comes from `load()` so a definition can be imported, and its manifest used, without loading the
 * plugin's module graph (built-in plugin modules import back into the hypervisor).
 */
export interface PluginDefinition<C = any, A = never> {
    manifest?: PluginManifest;
    load(): PluginClass<C> | Promise<PluginClass<C>>;
    /** @internal Phantom: carries `C` */
    readonly __config?: C;
    /** @internal Phantom: carries `A` (a method, so its parameter is bivariant: any definition is a `PluginDefinition`) */
    __app_config?(app_config: A): void;
}

/** The config type of a plugin definition */
export type PluginDefinitionConfig<D> = D extends { readonly __config?: infer C } ? C : never;

/** The per-app config type of a plugin definition (`never`: takes none) */
export type PluginDefinitionAppConfig<D> = D extends { __app_config?(app_config: infer A): void } ? A : never;

/** Declares a plugin type. Identity at runtime; pins the config types */
export function definePlugin<C = any, A = never>(definition: PluginDefinition<C, A>): PluginDefinition<C, A> {
    return definition;
}

/** Applies a definition's manifest to the core (idempotent) */
export function registerPluginManifest({ manifest }: PluginDefinition) {
    manifest?.internalKeyPrefixes?.forEach(registerInternalKeyPrefix);
}
