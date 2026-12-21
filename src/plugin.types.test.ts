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
                    const app: import("./plugin").AppHandle = sdk.assert_application_context();
                    const n = sdk.getOrCreateLocalData(this, app, "count", () => ({ n: this.config.start ?? 0 }));
                    return ++n.n;
                },
            };
        }

        const def = sdk.definePlugin<CounterConfig>({ load: () => CounterPlugin });
        const config: PluginDefinitionConfig<typeof def> = { type: "counter", start: 1 };
        // @ts-expect-error config type is pinned by the definition
        const bad: PluginDefinitionConfig<typeof def> = { type: "other" };

        void config; void bad;
    });

    typeTest("plugins and the daemon are narrow handles; PluginInstance and Hypervisor stay internal", () => {
        type PluginHandle = import("./plugin").PluginHandle;
        type HypervisorHandle = import("./plugin").HypervisorHandle;
        expectTypeOf<keyof PluginHandle>().toEqualTypeOf<"id" | "state" | "instance" | "logMessage">();
        expectTypeOf<keyof HypervisorHandle>().toEqualTypeOf<"getPlugin" | "listPlugins">();
        // null outside a plugin's own call stack, like current.application
        expectTypeOf(sdk.current.plugin).toEqualTypeOf<PluginHandle | null>();
        expectTypeOf(sdk.current.hypervisor).toEqualTypeOf<HypervisorHandle>();
        expectTypeOf(sdk.current.hypervisor.getPlugin("mqtt")).toEqualTypeOf<PluginHandle | undefined>();
        expectTypeOf(sdk.current.hypervisor.listPlugins()).toEqualTypeOf<PluginHandle[]>();
        // @ts-expect-error not exported
        type _PI = import("./plugin").PluginInstance;
        // @ts-expect-error not exported
        type _H = import("./plugin").Hypervisor;

        expectTypeOf<import("./hypervisor/plugin_instance").PluginInstance>().toMatchTypeOf<PluginHandle>();
        expectTypeOf<import("./hypervisor/hypervisor").Hypervisor>().toMatchTypeOf<HypervisorHandle>();
    });

    typeTest("the calling app is a narrow AppHandle; the daemon's ApplicationInstance stays internal", () => {
        type AppHandle = import("./plugin").AppHandle;
        expectTypeOf<keyof AppHandle>().toEqualTypeOf<
            "id" | "uuid" | "state" | "source_directory" | "cleanups" | "invoke" | "logMessage" | "logClientMessage" | "addLifeCycleHook" | "pluginConfig"
        >();
        // null outside an app call: assert_application_context() narrows it
        expectTypeOf(sdk.current.application).toEqualTypeOf<AppHandle | null>();
        expectTypeOf(sdk.assert_application_context()).toEqualTypeOf<AppHandle>();
        // @ts-expect-error not exported
        type _Internal = import("./plugin").ApplicationInstance;

        // SDK helpers take the handle; built-in plugins pass (and get back) the full instance
        type ApplicationInstance = import("./hypervisor/application_instance").ApplicationInstance;
        expectTypeOf<ApplicationInstance>().toMatchTypeOf<AppHandle>();
        expectTypeOf(sdk.plgmobx.autorun).parameter(0).toEqualTypeOf<AppHandle>();
        expectTypeOf(sdk.getOrCreateLocalData<number, import("./plugin").Plugin, ApplicationInstance>).parameter(3).parameter(1).toEqualTypeOf<ApplicationInstance>();
    });
});
