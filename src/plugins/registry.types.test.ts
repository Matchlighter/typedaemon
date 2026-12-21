import { typeTest } from "../../test/helpers/types";

type Config = import("../hypervisor/config").Configuration;
type PluginEntry = NonNullable<Config["plugins"]>[string];
type AppPlugins = NonNullable<Config["apps"][string]["plugins"]>;
type SDK = typeof import("../plugin");
declare const sdk: SDK;
declare const get_plugin: typeof import("../runtime").get_plugin;

interface CounterConfig { type: "counter"; start?: number }
interface CounterApi { bump(): number }
interface CounterAppConfig { verbose?: boolean }
declare const counterPlugin: import("./definition").PluginDefinition<CounterConfig, CounterAppConfig>;

// An external plugin type registers exactly as a plugin author would (via the SDK module)
// What the generated gen.plugins.d.ts adds for the config's plugin ids
declare module "../index" {
    interface PluginIdRegistry { counter: "counter"; garage: "mqtt"; hush: "quiet"; ha: "home_assistant" }
}

declare module "../plugin" {
    interface PluginRegistry {
        counter: import("../plugin").PluginRegistration<typeof counterPlugin, CounterApi>;
        // No API declared
        quiet: import("../plugin").PluginRegistration<import("./definition").PluginDefinition<{ type: "quiet"; level?: number }>>;
    }
}

describe("PluginRegistry", () => {
    typeTest("config entries are checked per plugin type", () => {
        const ok: PluginEntry[] = [
            { type: "mqtt", host: "broker", watch: { config: false } },
            { type: "http", port: 8080 },
            { type: "counter", start: 3 },
        ];
        // @ts-expect-error wrong option type for a built-in type
        const bad1: PluginEntry = { type: "mqtt", host: 5 };
        // @ts-expect-error wrong option type for an external type
        const bad2: PluginEntry = { type: "counter", start: "x" };
        // @ts-expect-error unknown option for a registered type
        const bad3: PluginEntry = { type: "counter", nope: 1 };
        void ok; void bad1; void bad2; void bad3;
    });

    typeTest("unregistered plugin types are rejected", () => {
        // @ts-expect-error not registered
        const bad: PluginEntry = { type: "mystery" };
        void bad;
    });

    typeTest("a `source` entry needs no registration without `type`, and is checked with one", () => {
        const ok: PluginEntry[] = [
            { source: "./plugins/mine.ts", anything: [1], watch: { source: false } },
            { type: "counter", source: "./plugins/counter.ts", start: 1 },
        ];
        // @ts-expect-error a registered type's options are still checked
        const bad1: PluginEntry = { type: "counter", source: "./plugins/counter.ts", start: "x" };
        // @ts-expect-error `type`, if given, must be registered
        const bad2: PluginEntry = { type: "mystery", source: "./plugins/mystery.ts" };
        // @ts-expect-error `source` must be a path
        const bad3: PluginEntry = { source: 5 };
        void ok; void bad1; void bad2; void bad3;
    });

    typeTest("get_plugin infers the API from the plugin type", () => {
        const c: CounterApi = get_plugin("c", "counter");
        const n: number = get_plugin("c", "counter").bump();
        const mqtt: import("./mqtt/api").MqttApi = get_plugin("m", "mqtt");
        // @ts-expect-error `quiet` declares no API
        get_plugin("q", "quiet");
        // @ts-expect-error not registered
        get_plugin("x", "mystery");
        // Explicit type argument still works
        const explicit = get_plugin<{ a: 1 }>("e");
        const a: 1 = explicit.a;
        void c; void n; void mqtt; void a;
    });

    typeTest("get_plugin infers the API from a configured plugin id", () => {
        const c: CounterApi = get_plugin("counter");
        const m: import("./mqtt/api").MqttApi = get_plugin("garage");
        // `quiet` declares no API: falls back to the untyped overload
        const u: unknown = get_plugin("hush");
        // Ids not in the config fall back to an explicit type
        const explicit = get_plugin<{ a: 1 }>("other");
        const a: 1 = explicit.a;
        void c; void m; void a; void u;
    });

    typeTest("an app's `plugins` settings are checked per configured plugin id, against its type's app config", () => {
        const ok: AppPlugins[] = [
            { counter: { verbose: true } },
            { counter: {} },
            {},
        ];
        // @ts-expect-error unknown option of the type's app config
        const bad1: AppPlugins = { counter: { nope: 1 } };
        // @ts-expect-error wrong option type for the type's app config
        const bad2: AppPlugins = { counter: { verbose: "yes" } };
        // @ts-expect-error `mqtt` takes no app config
        const bad3: AppPlugins = { garage: {} };
        // @ts-expect-error not a configured plugin id
        const bad4: AppPlugins = { nope: {} };
        void ok; void bad1; void bad2; void bad3; void bad4;
    });

    typeTest("the HA plugin's app settings are checked", () => {
        const ok: AppPlugins[] = [{ ha: { system_entities: "always" } }, { ha: { system_entities: false } }];
        // @ts-expect-error not a `system_entities` value
        const bad: AppPlugins = { ha: { system_entities: "awlays" } };
        void ok; void bad;
    });

    typeTest("PluginAppConfig resolves a registered type's app config", () => {
        const cfg: import("../plugin").PluginAppConfig<"counter"> = { verbose: true };
        void cfg;
    });

    typeTest("PluginConfig / PluginApiOf resolve registered types", () => {
        const cfg: import("../plugin").PluginConfig<"counter"> = { type: "counter" };
        const api: import("../plugin").PluginApiOf<"counter"> = { bump: () => 1 };
        void cfg; void api; void sdk;
    });
});
