
import { merger } from "@matchlighter/common_library/data/config";

import { PLUGIN_TYPES } from "..";
import { HomeAssistantPluginConfig } from "../plugins/home_assistant/plugin";
import { HttpPluginConfig } from "../plugins/http/plugin";
import { MQTTPluginConfig } from "../plugins/mqtt/plugin";
import { LogLevel } from "./logging";

/** Options every plugin entry accepts */
export interface BasePluginConfig {
    watch?: {
        /** Restart the plugin when its config entry changes (unless the plugin applies the change in place) */
        config?: boolean;
    }

    logging?: {
        /** Log file, relative to the config directory */
        file?: string;
        level?: LogLevel;
    }
}

/** A plugin of a type not built in */
export interface OtherPluginConfig {
    /** The plugin type */
    type: string;
    [key: string]: any;
}

export type PluginType = keyof (typeof PLUGIN_TYPES);
export type PluginClass<P extends PluginType> = (typeof PLUGIN_TYPES)[P];
type BuiltinPluginConfigMap = {
    // [K in PluginType]: PluginClass<K> extends typeof Plugin<infer C> ? C : never
    home_assistant: HomeAssistantPluginConfig;
    mqtt: MQTTPluginConfig;
    http: HttpPluginConfig;
}
export type PluginConfig<P extends PluginType> = BuiltinPluginConfigMap[P];

type BuiltinPluginConfig = BuiltinPluginConfigMap[keyof BuiltinPluginConfigMap];
/** One entry of `Configuration.plugins`: `type` selects the plugin and its options */
export type PluginConfiguration = BasePluginConfig & (BuiltinPluginConfig | OtherPluginConfig);

export const defaultPluginConfig: PluginConfiguration = {
    type: null,
}

export const PluginConfigMerger = merger<PluginConfiguration>({
    watch: merger(),
    logs: merger({

    }, (v) => (typeof v == 'string' ? { file: v } : v)),
})

