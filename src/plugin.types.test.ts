import { typeTest } from "../test/helpers/types";

type SDK = typeof import("./plugin");
declare const sdk: SDK;
type PluginDefinitionConfig<D> = import("./plugin").PluginDefinitionConfig<D>;

describe("typedaemon/plugin typing", () => {
    typeTest("a plugin can be written against the SDK alone", () => {
        interface CounterConfig { type: "counter"; start?: number }

        class CounterPlugin extends sdk.Plugin<CounterConfig> {
            configuration_updated(new_config: CounterConfig, old_config: CounterConfig) { }
            readonly api = {
                bump: () => {
                    sdk.assert_application_context();
                    const app: import("./plugin").ApplicationInstance = sdk.current.application;
                    const n = sdk.getOrCreateLocalData(this, app, "count", () => ({ n: this.config.start ?? 0 }));
                    return ++n.n;
                },
            };
        }

        const def = sdk.definePlugin<CounterConfig>({ load: () => CounterPlugin });
        const config: PluginDefinitionConfig<typeof def> = { type: "counter", start: 1 };
        // @ts-expect-error config type is pinned by the definition
        const bad: PluginDefinitionConfig<typeof def> = { type: "other" };

        const plugin: import("./plugin").PluginInstance = sdk.current.plugin;
        void config; void bad; void plugin;
    });
});
