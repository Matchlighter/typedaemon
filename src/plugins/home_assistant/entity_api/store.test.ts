import { fakeStore, fakeWsStore } from "../../../../test/helpers/entity_api";
import { HyperWrapper } from "../../../hypervisor/managed_apps";
import { EntityStore } from "./store";
import { TDStreamCamera } from "./domains/stream_camera";
import { TDCamera } from "./domains/camera";
import { TDSwitch } from "./domains/switch";
import { TDDeviceTrigger } from "./domains/device_trigger";
import { TDTag } from "./domains/tag";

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
        persistedStorage: { getValue: () => undefined },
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

describe("EntityStore backend switch", () => {
    const UUID = "uuid:ent1";
    const DISCOVERY = "homeassistant/switch/ent1/config";

    /** Store under `entities` option `option` whose app's autoclean registry holds the switch's entry from `previous` */
    function switchingStore(option: string, previous: Record<string, any> | undefined, domain = "switch") {
        const store = makeStore({ entities: option });
        const mqtt = fakeStore();
        const ws = fakeWsStore();
        const log: string[] = [];
        const publish = (topic: string, payload: any) => { log.push(`publish ${topic} ${payload}`) };
        const transport = mqtt.store.backend.transport;
        const api = transport.api();
        transport.connection = () => ({ publish }) as any;
        transport.api = () => ({ ...api, publish }) as any;
        ws.conn.subscribeMessage.mockImplementationOnce(async (_cb: any, msg: any) => { log.push(msg.type); return async () => { } });
        ws.store.backend.transport.request = async (type: string, params: any) => { log.push(type); ws.requests.push({ type, ...params }) };
        (store as any).backends = { mqtt: mqtt.store.backend, websocket: ws.store.backend };
        const registry = previous ? {
            [`ent1-${domain}`]: { uuid: "ent1", cleaner_key: `td_abstract_entity-${domain}`, cleaner_opts: { id: UUID, domain, command_keys: ["command"], ...previous } },
        } : {};
        store.application.persistedStorage.getValue = (() => registry) as any;
        return { store, mqtt, ws, log };
    }

    const register = (store: EntityStore) => store.registerEntity(new TDSwitch(UUID, { name: "Pump" }));

    it.each([["mqtt"], [undefined]])("moving to the integration clears the MQTT topics after registering (previous backend %s)", async (backend) => {
        const { store, log } = switchingStore("integration", { backend });
        await register(store);

        expect(log).toEqual([
            "typedaemon/entity/register",
            `publish ${DISCOVERY} null`,
            `publish td/apps/app1/entities/ent1/status null`,
            `publish td/apps/app1/entities/ent1/stat null`,
            `publish td/apps/app1/entities/ent1/cmd null`,
        ]);
    });

    it.each([
        ["device trigger", () => new TDDeviceTrigger(UUID, { type: "button_short_press", subtype: "button_1" }), ["typedaemon/entity/register"]],
        ["tag", () => new TDTag(UUID), []], // Registers nothing over the integration
    ])("moving a %s to the integration clears its MQTT discovery after registering", async (_, make, registered) => {
        const entity = make();
        const { store, log } = switchingStore("integration", { backend: "mqtt" }, entity.domain);
        await store.registerEntity(entity);

        expect(log.slice(0, registered.length)).toEqual(registered);
        expect(log).toContain(`publish homeassistant/${entity.domain}/ent1/config null`);
    });

    it("moving to MQTT releases the integration entity before discovery, then removes it", async () => {
        const { store, ws, log } = switchingStore("mqtt", { backend: "websocket" });
        await register(store);

        expect(log[0]).toBe("typedaemon/entity/release");
        expect(ws.requests[0]).toEqual({ type: "typedaemon/entity/release", unique_id: "ent1", domain: "switch", to: "mqtt" });
        expect(log.findIndex(l => l.startsWith(`publish ${DISCOVERY} {`))).toBeGreaterThan(0);
        expect(log[log.length - 1]).toBe("typedaemon/entity/remove");
    });

    it.each([
        ["no autoclean entry", undefined],
        ["same backend", { backend: "websocket" }],
    ])("does nothing extra with %s", async (_, previous) => {
        const { store, log } = switchingStore("integration", previous);
        await register(store);
        expect(log).toEqual(["typedaemon/entity/register"]);
    });

    it("takes an old entry without a backend from a class with a fixed one as that backend", async () => {
        const { store, log } = switchingStore("mqtt", undefined);
        store.application.persistedStorage.getValue = (() => ({
            "cam-stream_camera": { uuid: "cam", cleaner_key: "td_abstract_entity-stream_camera", cleaner_opts: { id: "uuid:cam", domain: "camera" } },
        })) as any;
        await store.registerEntity(new TDStreamCamera("uuid:cam"));
        expect(log).toEqual(["typedaemon/entity/register"]);
    });

    it("still registers when the old backend can't be cleared", async () => {
        const { store, log } = switchingStore("integration", { backend: "mqtt" });
        delete (store as any).backends.mqtt; // No MQTT plugin any more
        await register(store);
        expect(log).toEqual(["typedaemon/entity/register"]);
        expect(store.tracked_entities.size).toBe(1);
    });
});
