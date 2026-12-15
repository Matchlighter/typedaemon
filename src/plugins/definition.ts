import type { PluginInstance } from "../hypervisor/plugin_instance";
import { registerInternalKeyPrefix } from "../hypervisor/persistent_storage";
import type { Plugin } from "./base";

/**
 * What the core needs to know about a plugin type without loading the plugin itself. Keep it plain data.
 */
export interface PluginManifest {
    /** Prefixes of persisted keys that are TypeDaemon bookkeeping rather than user data */
    internalKeyPrefixes?: string[];
}

/** A plugin class, as TypeDaemon constructs it */
export type PluginClass<C = any> = new (instance: PluginInstance) => Plugin<C>;

/**
 * Everything about one plugin type. `C` is the plugin's config type (only carried in the type).
 *
 * The class comes from `load()` so a definition can be imported, and its manifest used, without loading the
 * plugin's module graph (built-in plugin modules import back into the hypervisor).
 */
export interface PluginDefinition<C = any> {
    manifest?: PluginManifest;
    load(): PluginClass<C> | Promise<PluginClass<C>>;
    /** @internal Phantom: carries `C` */
    readonly __config?: C;
}

/** The config type of a plugin definition */
export type PluginDefinitionConfig<D> = D extends { readonly __config?: infer C } ? C : never;

/** Declares a plugin type. Identity at runtime; pins the config type */
export function definePlugin<C = any>(definition: PluginDefinition<C>): PluginDefinition<C> {
    return definition;
}

/** Applies a definition's manifest to the core (idempotent) */
export function registerPluginManifest({ manifest }: PluginDefinition) {
    manifest?.internalKeyPrefixes?.forEach(registerInternalKeyPrefix);
}
