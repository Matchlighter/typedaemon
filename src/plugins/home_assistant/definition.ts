import { definePlugin, type PluginDefinition } from "../definition";
import type { HomeAssistantPluginConfig } from "./plugin";
import { ENTITY_STATE_KEY_PREFIX, HA_PLUGIN_KEY_PREFIX } from "./storage_keys";

// Annotated: inferring it would cycle through the config types
export const homeAssistantPlugin: PluginDefinition<HomeAssistantPluginConfig> = definePlugin<HomeAssistantPluginConfig>({
    manifest: { internalKeyPrefixes: [HA_PLUGIN_KEY_PREFIX, ENTITY_STATE_KEY_PREFIX] },
    load: async () => (await import("./plugin.js")).HomeAssistantPlugin,
});
