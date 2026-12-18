
import { merger } from "@matchlighter/common_library/data/config";

import type { BUILTIN_PLUGINS } from "../plugins/builtin";
import type { PluginDefinitionConfig } from "../plugins/definition";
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

/** A built-in plugin type */
export type PluginType = keyof typeof BUILTIN_PLUGINS;
type BuiltinPluginConfigMap = {
    [K in PluginType]: PluginDefinitionConfig<(typeof BUILTIN_PLUGINS)[K]>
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

