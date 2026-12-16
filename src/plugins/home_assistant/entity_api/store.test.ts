import { fakeStore, fakeWsStore } from "../../../../test/helpers/entity_api";
import { HyperWrapper } from "../../../hypervisor/managed_apps";
import { EntityStore, SWITCH_ATTEMPTS } from "./store";
import { autoCleanEntitiesKey, entityBackendsKey } from "./auto_cleaning";
import { flush } from "../../../../test/helpers/entity_api";
import { TDStreamCamera } from "./domains/stream_camera";
import { TDCamera } from "./domains/camera";
import { TDSwitch } from "./domains/switch";
import { TDDeviceTrigger } from "./domains/device_trigger";
import { TDTag } from "./domains/tag";

/** The app's persisted storage (the calls the entity API makes), in memory */
function memoryStorage() {
    const kv: Record<string, any> = {};
    return {
        kv,
        getValue: (k: string) => kv[k],
        setValue: (k: string, v: any) => { kv[k] = v },
        objectSet: (k: string, sub: string, v: any) => {
            kv[k] ??= {};
            if (v === undefined) delete kv[k][sub]; else kv[k][sub] = v;
        },
    };
}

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
        persistedStorage: memoryStorage(),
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

    /**
     * Store under `entities` option `option` whose app remembers the switch's entry from `previous` in its backend
     * registry (`in: "backends"`), else (from before it had one) in its autoclean registry
     */
    function switchingStore(option: string, previous: Record<string, any> | undefined, domain = "switch", where: "backends" | "autoclean" = "autoclean") {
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
        const storage = store.application.persistedStorage as any as ReturnType<typeof memoryStorage>;
        if (previous) {
            const key = where == "backends" ? entityBackendsKey(store.plugin) : autoCleanEntitiesKey(store.plugin);
            storage.kv[key] = {
                [`ent1-${domain}`]: { uuid: "ent1", cleaner_key: `td_abstract_entity-${domain}`, cleaner_opts: { id: UUID, domain, command_keys: ["command"], ...previous } },
            };
        }
        const recorded = () => storage.kv[entityBackendsKey(store.plugin)]?.[`ent1-${domain}`]?.cleaner_opts.backend;
        return { store, mqtt, ws, log, storage, recorded };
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
        (store.application.persistedStorage as any).kv[autoCleanEntitiesKey(store.plugin)] = {
            "cam-stream_camera": { uuid: "cam", cleaner_key: "td_abstract_entity-stream_camera", cleaner_opts: { id: "uuid:cam", domain: "camera" } },
        };
        await store.registerEntity(new TDStreamCamera("uuid:cam"));
        expect(log).toEqual(["typedaemon/entity/register"]);
    });

    it("moves an entity the backend registry knows (eg hand-registered, without autoclean entry)", async () => {
        const { store, log, recorded } = switchingStore("integration", { backend: "mqtt" }, "switch", "backends");
        await register(store);
        expect(log).toEqual([
            "typedaemon/entity/register",
            `publish ${DISCOVERY} null`,
            `publish td/apps/app1/entities/ent1/status null`,
            `publish td/apps/app1/entities/ent1/stat null`,
            `publish td/apps/app1/entities/ent1/cmd null`,
        ]);
        await flush();
        expect(recorded()).toBe("websocket");
    });

    it("prefers the backend registry to the autoclean entry", async () => {
        const { store, log, storage } = switchingStore("integration", { backend: "websocket" }, "switch", "backends");
        storage.kv[autoCleanEntitiesKey(store.plugin)] = { "ent1-switch": { uuid: "ent1", cleaner_key: "td_abstract_entity-switch", cleaner_opts: { id: UUID, domain: "switch", backend: "mqtt" } } };
        await register(store);
        expect(log).toEqual(["typedaemon/entity/register"]);
    });

    it("records the backend of every registered entity, auto_clean or not", async () => {
        const { store, recorded, storage } = switchingStore("integration", undefined);
        await register(store);
        expect(recorded()).toBe("websocket");
        expect(storage.kv[autoCleanEntitiesKey(store.plugin)]).toBeUndefined();
    });

    describe("when the old backend fails", () => {
        beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
        afterEach(() => vi.useRealTimers());

        it("still registers, and retries removing it in the background until it works", async () => {
            const { store, log, mqtt, recorded } = switchingStore("integration", { backend: "mqtt" }, "switch", "backends");
            const backend = mqtt.store.backend;
            delete (store as any).backends.mqtt; // MQTT plugin gone for now
            await register(store);
            expect(log).toEqual(["typedaemon/entity/register"]);
            expect(store.tracked_entities.size).toBe(1);
            expect(recorded()).toBe("mqtt"); // Not removed yet: kept for the next start

            await vi.advanceTimersByTimeAsync(1000);
            expect(log).toEqual(["typedaemon/entity/register"]);
            (store as any).backends.mqtt = backend; // Back
            await vi.advanceTimersByTimeAsync(2000);
            expect(log).toContain(`publish ${DISCOVERY} null`);
            expect(recorded()).toBe("websocket");
        });

        it("gives up after a few attempts, keeping the old backend for the next start", async () => {
            const { store, log, recorded } = switchingStore("integration", { backend: "mqtt" }, "switch", "backends");
            delete (store as any).backends.mqtt;
            await register(store);
            await vi.advanceTimersByTimeAsync(10 * 60_000);
            expect(log).toEqual(["typedaemon/entity/register"]);
            expect(recorded()).toBe("mqtt");
        });

        it("stops retrying once the entity unlinks", async () => {
            const { store, recorded } = switchingStore("integration", { backend: "mqtt" }, "switch", "backends");
            const backend = (store as any).backends.mqtt;
            delete (store as any).backends.mqtt;
            const entity = new TDSwitch(UUID, { name: "Pump" });
            await store.registerEntity(entity);
            await entity.unlink();
            (store as any).backends.mqtt = backend;
            await vi.advanceTimersByTimeAsync(10 * 60_000);
            expect(recorded()).toBe("mqtt");
        });

        it("retries handing the entity over before registering it", async () => {
            const { store, ws, log } = switchingStore("mqtt", { backend: "websocket" });
            const request = ws.store.backend.transport.request;
            let failures = SWITCH_ATTEMPTS.handOver - 1;
            ws.store.backend.transport.request = async (type: string, params: any) => {
                if (type == "typedaemon/entity/release" && failures-- > 0) throw new Error("not connected");
                return request(type, params);
            };
            const registered = register(store);
            await vi.advanceTimersByTimeAsync(1000 + 2000);
            await registered;
            expect(log[0]).toBe("typedaemon/entity/release");
            expect(log.findIndex(l => l.startsWith(`publish ${DISCOVERY} {`))).toBeGreaterThan(0);
        });
    });
});
