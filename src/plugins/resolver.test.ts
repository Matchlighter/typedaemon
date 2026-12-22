import { definePlugin } from "./definition";
import { PluginLoadError, PluginResolver, UnknownPluginTypeError, pluginSourceFromMap } from "./resolver";
import { BUILTIN_PLUGINS } from "./builtin";
import type { PluginConfig, PluginType } from "../hypervisor/config_plugin";
import type { HomeAssistantPluginConfig } from "./home_assistant/plugin";
import type { HttpPluginConfig } from "./http/plugin";
import type { MQTTPluginConfig } from "./mqtt/plugin";

class FakePlugin { constructor(readonly hw: any) { } }
const fake = definePlugin<{ x?: number }>({ load: () => FakePlugin as any, manifest: { internalKeyPrefixes: ["fake:"] } });

describe("PluginResolver", () => {
    it("resolves a type through the first source that provides it", async () => {
        const other = definePlugin({ load: () => FakePlugin as any });
        const r = new PluginResolver([pluginSourceFromMap({ fake }), pluginSourceFromMap({ fake: other, other })]);
        expect((await r.resolve({ type: "fake" })).definition).toBe(fake);
        expect((await r.resolve({ type: "other" })).definition).toBe(other);
    });

    it("asks async sources, passing the whole config entry", async () => {
        const seen: any[] = [];
        const r = new PluginResolver([{ async resolve(cfg) { seen.push(cfg); return cfg.source == "./x.ts" ? { definition: fake, files: ["/x.ts"] } : undefined } }]);
        expect(await r.resolve({ type: "custom", source: "./x.ts" })).toEqual({ definition: fake, files: ["/x.ts"] });
        expect(seen).toEqual([{ type: "custom", source: "./x.ts" }]);
    });

    it("throws a clear error for an unknown or missing type", async () => {
        const r = new PluginResolver([pluginSourceFromMap({ fake })]);
        await expect(r.resolve({ type: "nope" }, "myplug")).rejects.toThrow(UnknownPluginTypeError);
        await expect(r.resolve({ type: "nope" }, "myplug")).rejects.toThrow(/No such plugin type "nope" \(plugin id "myplug"\)/);
        await expect(r.resolve({ type: null }, "p")).rejects.toThrow('Plugin entry has no `type` or `source` (plugin id "p")');
        await expect(r.resolve({}, "p")).rejects.toThrow('Plugin entry has no `type` or `source` (plugin id "p")');
    });

    it("adds what sources say about an unresolved entry to the error", async () => {
        const r = new PluginResolver([pluginSourceFromMap({ fake }), { resolve: () => undefined, unresolvedHint: ({ type }) => type == "pkg" ? "no package \"pkg\" installed" : undefined }]);
        await expect(r.resolve({ type: "pkg" }, "p")).rejects.toThrow(/No such plugin type "pkg" \(plugin id "p"\): no package "pkg" installed$/);
        await expect(r.resolve({ type: "x" }, "p")).rejects.toThrow(/No such plugin type "x" \(plugin id "p"\)$/);
    });

    it("loads the class (sync or async loader)", async () => {
        const asyncDef = definePlugin({ load: async () => FakePlugin as any });
        const r = new PluginResolver([pluginSourceFromMap({ fake, asyncDef })]);
        expect(await r.resolveClass({ type: "fake" })).toBe(FakePlugin);
        expect(await r.resolveClass({ type: "asyncDef" })).toBe(FakePlugin);
    });

    it("resolves built-in types first, and refuses one given with `source` (a local file can't replace it)", async () => {
        const local = { resolve: vi.fn(() => ({ definition: definePlugin({ load: () => FakePlugin as any }) })) };
        const r = new PluginResolver([local], { builtins: { fake } });
        expect((await r.resolve({ type: "fake" })).definition).toBe(fake);
        await expect(r.resolve({ type: "fake", source: "./fake.ts" }, "p")).rejects.toThrow(PluginLoadError);
        await expect(r.resolve({ type: "fake", source: "./fake.ts" }, "p")).rejects.toThrow(/"fake" is a built-in plugin type; it can't be loaded from `source` \("\.\/fake\.ts"\)/);
        expect(local.resolve).not.toHaveBeenCalled();
        expect((await r.resolve({ type: "mine", source: "./mine.ts" })).definition).not.toBe(fake);
    });

    it("marks built-in resolutions (sources' are not)", async () => {
        const r = new PluginResolver([pluginSourceFromMap({ other: fake })], { builtins: { fake } });
        expect((await r.resolve({ type: "fake" })).builtin).toBe(true);
        expect((await r.resolve({ type: "other" })).builtin).toBeUndefined();
    });

    it("does not resolve inherited object keys as types", async () => {
        const r = new PluginResolver([pluginSourceFromMap({ fake })]);
        await expect(r.resolve({ type: "toString" })).rejects.toThrow(UnknownPluginTypeError);
    });
});

describe("built-in plugins", () => {
    it.each(Object.keys(BUILTIN_PLUGINS))("%s resolves to its plugin class", async (type) => {
        const Cls = await new PluginResolver([], { builtins: BUILTIN_PLUGINS }).resolveClass({ type });
        const { Plugin } = await import("./base.js");
        expect(Cls.prototype).toBeInstanceOf(Plugin);
    });

    it("covers home_assistant, mqtt and http", () => {
        expect(Object.keys(BUILTIN_PLUGINS).sort()).toEqual(["home_assistant", "http", "mqtt"]);
    });

    it("declares home_assistant's internal key prefixes", () => {
        expect(BUILTIN_PLUGINS.home_assistant.manifest?.internalKeyPrefixes).toEqual(["ha[", "entity_state:"]);
    });
});

describe("built-in plugin config types", () => {
    it("derive from the definitions", () => {
        expectTypeOf<PluginConfig<"home_assistant">>().toEqualTypeOf<HomeAssistantPluginConfig>();
        expectTypeOf<PluginConfig<"mqtt">>().toEqualTypeOf<MQTTPluginConfig>();
        expectTypeOf<PluginConfig<"http">>().toEqualTypeOf<HttpPluginConfig>();
        // (`extends`: other test files register external types in the same program)
        expectTypeOf<"home_assistant" | "mqtt" | "http">().toExtend<PluginType>();
    });
});
