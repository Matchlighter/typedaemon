import { definePlugin, type PluginDefinition } from "../definition";
import type { HttpPluginConfig } from "./plugin";

// Annotated: inferring it would cycle through the config types
export const httpPlugin: PluginDefinition<HttpPluginConfig> = definePlugin<HttpPluginConfig>({
    load: async () => (await import("./plugin.js")).HttpPlugin,
});
