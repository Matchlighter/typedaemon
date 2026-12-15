/**
 * The TypeDaemon app API. Types it uses are in {@link "@td/types"}.
 * @module \@td
 */

import './reload_lock';

export type { Configuration } from "./hypervisor/config"
export type { AppConfiguration, AppRegistry, AppConfigOf } from "./hypervisor/config_app"

export type { PluginRegistry, PluginRegistration, PluginRegistryEntry, PluginType, PluginConfig, PluginApiOf } from "./hypervisor/config_plugin"
export * from "./plugins"

export * from "./runtime"
