/**
 * Plugin SDK: what a plugin type outside TypeDaemon needs, in one place.
 *
 * **Experimental.** Not covered by semver: anything here may change or go away in any release.
 *
 * Plugins run in the daemon (host context), unsandboxed. They must use the running daemon's copy of this module:
 * import it as `typedaemon/plugin` and, in an npm package, list `typedaemon` as a peer dependency.
 *
 * @experimental
 * @module typedaemon/plugin
 */

export { definePlugin } from "./plugins/definition";
export type { PluginClass, PluginDefinition, PluginDefinitionConfig, PluginManifest } from "./plugins/definition";

export {
    Plugin,
    assert_application_context,
    bind_callback_env,
    client_call_safe,
    getOrCreateLocalData,
    makeApiExport,
    notePluginAnnotation,
    peekLocalData,
    pluginAnnotationDecorator,
} from "./plugins/base";
export type { Annotable, ApiFactory, DefaultApiExport, PluginConnectionState } from "./plugins/base";
export { plgmobx } from "./plugins/mobx";

export { BaseInstanceClient, HyperWrapper } from "./hypervisor/managed_apps";
/** Throw from `configuration_updated` when a config change can't be applied in place: the plugin restarts instead */
export { RequireRestart } from "./hypervisor/managed_config_events";
/** The instance (app or plugin) the calling code runs for, and the hypervisor. Host-side; apps use `current` from `@td` */
export { current } from "./hypervisor/current";

export type { ApplicationInstance } from "./hypervisor/application_instance";
export type { PluginInstance } from "./hypervisor/plugin_instance";
export type {
    BasePluginConfig,
    PluginApiOf,
    PluginConfig,
    PluginRegistration,
    PluginRegistry,
    PluginRegistryEntry,
    PluginType,
} from "./hypervisor/config_plugin";
