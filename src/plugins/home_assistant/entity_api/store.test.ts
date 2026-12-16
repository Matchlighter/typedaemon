import "../../../../test/helpers/entity_api";
import { HyperWrapper } from "../../../hypervisor/managed_apps";
import { EntityStore } from "./store";
import { TDStreamCamera } from "./domains/stream_camera";
import { TDCamera } from "./domains/camera";
import { TDSwitch } from "./domains/switch";

function makeStore(config: any, mqtt?: any) {
    const plugin: any = {
        config,
        mqttPlugin: () => mqtt,
        mqttApi: () => mqtt?.api,
        entityEvents: { emit: () => { } },
        [HyperWrapper]: { id: "ha" },
    };
    const application: any = {
        uuid: "app1",
        state: "running",
        cleanups: { append: () => { } },
        destroyerStore: { requireDestroyer: () => { } },
        addLifeCycleHook: () => { },
    };
    return new EntityStore(plugin, application);
}

describe("EntityStore backend routing", () => {
    it("constructs without MQTT under the default option when nothing uses MQTT", () => {
        expect(() => makeStore({})).not.toThrow();
    });

    it("registers entities whose class names a backend on it, whatever the `entities` option", async () => {
        const store = makeStore({ entities: "mqtt" });
        const ent = new TDStreamCamera("cam");
        (ent as any)._register_in_ha = async () => { };
        await store.registerEntity(ent);
        expect((ent as any).backend.kind).toBe("websocket");
        expect(store.tracked_entities.has(ent)).toBe(true);
    });

    it("uses the plugin's default backend for classes without one", async () => {
        const store = makeStore({ entities: "integration" });
        const ent = new TDSwitch("sw");
        (ent as any)._register_in_ha = async () => { };
        await store.registerEntity(ent);
        expect((ent as any).backend.kind).toBe("websocket");
    });

    it("names the missing MQTT plugin when a class needs MQTT and there is none", async () => {
        const store = makeStore({ entities: "integration" });
        const ent = new TDCamera("cam");
        (ent as any)._register_in_ha = async () => { };
        await expect(store.registerEntity(ent)).rejects.toThrow(/MQTT entities need an MQTT plugin \('mqtt' not found\)/);
        expect(store.tracked_entities.size).toBe(0);
    });
});
