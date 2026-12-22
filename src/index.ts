/**
 * The TypeDaemon app API. Types it uses are in {@link "@td/types"}.
 * @module \@td
 */

import './reload_lock';

export type { Configuration } from "./hypervisor/config"
export type { CrossCallHistoryConfig } from "./hypervisor/cross_call_history"
export type { AppConfiguration, AppRegistry, AppConfigOf } from "./hypervisor/config_app"

// The registries (augmented as `@td`) and the API lookups they feed; constraint helpers (`*WithApi`) are in @td/types
export type { PluginRegistry, PluginRegistration, PluginType, PluginConfig, PluginApiOf, PluginIdRegistry, PluginIdApi } from "./hypervisor/config_plugin"
export * from "./plugins"

export * from "./runtime"
