import { homeAssistantPlugin } from "./home_assistant/definition";
import { httpPlugin } from "./http/definition";
import { mqttPlugin } from "./mqtt/definition";
import { registerPluginManifest } from "./definition";
import { pluginSourceFromMap } from "./resolver";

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
