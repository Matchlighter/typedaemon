// Manifests must be usable without loading any plugin class (plugin modules import back into the hypervisor)
vi.mock("./home_assistant/plugin", () => { throw new Error("home_assistant plugin module loaded") });
vi.mock("./mqtt/plugin", () => { throw new Error("mqtt plugin module loaded") });
vi.mock("./http/plugin", () => { throw new Error("http plugin module loaded") });

import { isInternalStorageKey } from "../hypervisor/persistent_storage";
import { registerPluginManifests } from "./builtin";

describe("registerPluginManifests", () => {
    it("registers built-in internal key prefixes without loading plugin classes", () => {
        expect(isInternalStorageKey("entity_state:abc")).toBe(false);
        registerPluginManifests();
        expect(isInternalStorageKey("entity_state:abc")).toBe(true);
        expect(isInternalStorageKey("ha[main]:x")).toBe(true);
        expect(isInternalStorageKey("user_key")).toBe(false);
    });
});
