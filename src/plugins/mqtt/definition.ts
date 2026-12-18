import { definePlugin, type PluginDefinition } from "../definition";
import type { MQTTPluginConfig } from "./plugin";

// Annotated: inferring it would cycle through the config types
export const mqttPlugin: PluginDefinition<MQTTPluginConfig> = definePlugin<MQTTPluginConfig>({
    load: async () => (await import("./plugin.js")).MqttPlugin,
});
