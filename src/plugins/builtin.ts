import { homeAssistantPlugin } from "./home_assistant/definition";
import { httpPlugin } from "./http/definition";
import { mqttPlugin } from "./mqtt/definition";
import { registerPluginManifest } from "./definition";
import { pluginSourceFromMap } from "./resolver";
import type { PluginRegistration } from "../hypervisor/config_plugin";
import type { HomeAssistantApi } from "./home_assistant/api";
import type { HttpApi } from "./http/api";
import type { MqttApi } from "./mqtt/api";

// Built-in types register like any external plugin: config and API types, via `PluginRegistry` augmentation
declare module "../hypervisor/config_plugin" {
    interface PluginRegistry {
        home_assistant: PluginRegistration<typeof homeAssistantPlugin, HomeAssistantApi>;
        mqtt: PluginRegistration<typeof mqttPlugin, MqttApi>;
        http: PluginRegistration<typeof httpPlugin, HttpApi>;
    }
}

/**
 * Built-in plugin types. Definitions only: plugin classes load on use. Keep this module's imports light; the
 * hypervisor imports it eagerly.
 */
export const BUILTIN_PLUGINS = {
    home_assistant: homeAssistantPlugin,
    mqtt: mqttPlugin,
    http: httpPlugin,
};

export const builtinPluginSource = pluginSourceFromMap(BUILTIN_PLUGINS);

/** Declares every built-in plugin type's manifest (eg. internal keys), whether or not the plugin is configured */
export function registerPluginManifests() {
    Object.values(BUILTIN_PLUGINS).forEach(registerPluginManifest);
}
