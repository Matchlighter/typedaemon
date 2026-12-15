import "../../test/helpers/mock_hypervisor";

import { current } from "../hypervisor/current";
import { HyperWrapper } from "../hypervisor/managed_apps";
import { get_plugin } from "./index";

const api = { hello: true };
const plugins: Record<string, any> = {
    started: { [HyperWrapper]: { state: "started" }, config: { type: "mqtt" }, getAPI: () => api },
    untyped: { [HyperWrapper]: { state: "started" }, config: { source: "./counter.ts" }, getAPI: () => api },
};

beforeEach(() => {
    (current as any).application = { usedPlugins: new Set() };
    (current as any).hypervisor = { getPlugin: (id: string) => plugins[id] && { instance: plugins[id] } };
});

describe("get_plugin.or_null", () => {
    it("returns the plugin's API", () => {
        expect(get_plugin.or_null("started")).toBe(api);
    });

    it("returns null when there is no such plugin", () => {
        expect(get_plugin.or_null("missing")).toBeNull();
    });
});

describe("get_plugin with a type", () => {
    it("returns the API when the plugin is of that type", () => {
        expect(get_plugin("started", "mqtt")).toBe(api);
    });

    it("throws when the plugin is of another type", () => {
        expect(() => get_plugin("started", "http")).toThrow(/type 'mqtt', not 'http'/);
    });

    it("says so when the plugin has no `type` (loaded from `source` alone)", () => {
        expect(() => get_plugin("untyped", "counter" as any)).toThrow("Plugin 'untyped' has no `type` (it is loaded from `source` alone), so it can't be 'counter'. Add `type: \"counter\"` to its config entry");
    });
});
