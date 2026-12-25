import { APP_DEVICE_MQTT, fakeStore, fakeWsStore, memoryStorage } from "../../../../test/helpers/entity_api";
import { HyperWrapper } from "../../../hypervisor/managed_apps";
import { EntityStore, SWITCH_ATTEMPTS } from "./store";
import { autoCleanEntitiesKey, autocleanEntities, entityBackendsKey, entityLeftoversKey } from "./auto_cleaning";
import { flush } from "../../../../test/helpers/entity_api";
import { TDRemote } from "./domains/remote";
import { TDSwitch } from "./domains/switch";
import { TDDeviceTrigger } from "./domains/device_trigger";
import { TDTag } from "./domains/tag";

function makeStore(config: any, mqtt?: any, { systemEntities = false, appConfig = undefined as any } = {}) {
    const plugin: any = {
        config,
        entityBackendKind: vi.fn(async () => config.entities == "integration" ? "websocket" : "mqtt"),
        appConfig: () => appConfig,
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
    const store = new EntityStore(plugin, application);
    // Most tests watch one entity: skip the app device's diagnostic entity (see its own tests)
    if (!systemEntities) (store as any).system_entities_registration = Promise.resolve();
    return store;
}

describe("EntityStore system entities (\"Running\")", () => {
    const appDeviceStore = (appConfig?: any) => {
        const store = makeStore({ entities: "mqtt" }, undefined, { systemEntities: true, appConfig });
        const mqtt = fakeStore();
        (store as any).backends = { mqtt: mqtt.store.backend };
        const discoveries = () => mqtt.published.filter(p => p.topic.endsWith("/config") && p.payload).map(p => ({ topic: p.topic, ...JSON.parse(p.payload) }));
        return { store, discoveries };
    };

    it("registers a diagnostic entity on the app's service device before the app's first entity, once", async () => {
        const { store, discoveries } = appDeviceStore();
        await store.registerEntity(new TDSwitch("uuid:ent1", { device: "device" }));
        await store.registerEntity(new TDSwitch("uuid:ent2"));
        expect(discoveries().map(d => d.unique_id)).toEqual(["td-app1-running", "ent1", "ent2"]);
        expect(discoveries()[0]).toMatchObject({
            topic: "homeassistant/binary_sensor/td-app1-running/config",
            name: "Running", device_class: "running", entity_category: "diagnostic", device: APP_DEVICE_MQTT,
        });
        expect(store.tracked_entities.size).toBe(3);
    });

    it("auto-cleans it only when registered while the app starts", async () => {
        const { store } = appDeviceStore();
        (store.application as any).state = "starting";
        await store.registerEntity(new TDSwitch("uuid:ent1"));
        const entries = (store.application.persistedStorage as any).kv[autoCleanEntitiesKey(store.plugin)];
        expect(Object.values(entries).map((e: any) => e.uuid)).toEqual(["td-app1-running"]);
    });

    it("leaves its auto-clean tracking as it was when registered after the app started", async () => {
        const key = (store: EntityStore) => autoCleanEntitiesKey(store.plugin);
        const uuids = (store: EntityStore) => Object.values((store.application.persistedStorage as any).kv[key(store)] ?? {}).map((e: any) => e.uuid);

        const first = appDeviceStore();
        (first.store.application as any).state = "starting";
        await first.store.registerEntity(new TDSwitch("uuid:ent1"));
        expect(uuids(first.store)).toEqual(["td-app1-running"]);

        // Next run: the app's first entity comes after startup
        const { store } = appDeviceStore();
        (store.application as any).persistedStorage = first.store.application.persistedStorage;
        (store.application as any).state = "started";
        await store.registerEntity(new TDSwitch("uuid:ent2"));
        expect(uuids(store)).toEqual(["td-app1-running"]);
    });

    it("registers none with `system_entities: false`", async () => {
        const { store, discoveries } = appDeviceStore({ system_entities: false });
        await store.registerEntity(new TDSwitch("uuid:ent1"));
        expect(discoveries().map(d => d.unique_id)).toEqual(["ent1"]);
    });

    it("refuses an unknown `system_entities` value, naming it", async () => {
        const { store } = appDeviceStore({ system_entities: "awlays" });
        await expect(store.registerEntity(new TDSwitch("uuid:ent1"))).rejects.toThrow(/Unknown 'system_entities' value "awlays"/);
    });

    it("registers it on its own with `ensureSystemEntities()` (`\"always\"`)", async () => {
        const { store, discoveries } = appDeviceStore({ system_entities: "always" });
        await store.ensureSystemEntities();
        expect(discoveries().map(d => d.unique_id)).toEqual(["td-app1-running"]);
    });

    it("still registers the app's entity when the diagnostic one fails", async () => {
        const store = makeStore({ entities: "mqtt" }, undefined, { systemEntities: true }); // No MQTT plugin
        const ent = new TDRemote("uuid:rem"); // Integration
        const registered = vi.fn(async () => { });
        (ent as any)._register_in_ha = registered;
        await store.registerEntity(ent);
        expect(registered).toHaveBeenCalled();
        expect(store.tracked_entities.has(ent)).toBe(true);
    });
});

describe("EntityStore backend routing", () => {
    it("constructs without MQTT under the default option when nothing uses MQTT", () => {
        expect(() => makeStore({})).not.toThrow();
    });

    it("registers entities whose class names a backend on it, whatever the `entities` option", async () => {
        const store = makeStore({ entities: "mqtt" });
        const ent = new TDRemote("rem");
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

    it("asks for the default backend once, so the app's entities stay on one", async () => {
        const store = makeStore({ entities: "integration" });
        for (const uuid of ["sw1", "sw2"]) {
            const ent = new TDSwitch(uuid);
            (ent as any)._register_in_ha = async () => { };
            await store.registerEntity(ent);
        }
        expect(store.plugin.entityBackendKind).toHaveBeenCalledTimes(1);
    });

    it("names the missing MQTT plugin when a class needs MQTT and there is none", async () => {
        const store = makeStore({ entities: "integration" });
        class MqttOnlySwitch extends TDSwitch { static backend = "mqtt" as const }
        const ent = new MqttOnlySwitch("sw");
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
        /** Backends the entity's leftovers (not yet removed after a switch) are on */
        const leftovers = () => Object.keys(storage.kv[entityLeftoversKey(store.plugin)]?.[`ent1-${domain}`] ?? {});
        return { store, mqtt, ws, log, storage, recorded, leftovers };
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

    describe("an entity nothing is recorded about (registered without auto_clean before 0.9)", () => {
        it("is cleared from MQTT once on the integration, when there's an MQTT plugin", async () => {
            const { store, log, recorded, leftovers } = switchingStore("integration", undefined);
            (store.plugin as any).mqttPlugin = () => ({});
            await register(store);
            await flush();
            expect(log[0]).toBe("typedaemon/entity/register");
            expect(log).toContain(`publish ${DISCOVERY} null`);
            expect(recorded()).toBe("websocket");
            expect(leftovers()).toEqual([]);
        });

        it("is left alone when it stays on MQTT", async () => {
            const { store, log } = switchingStore("mqtt", undefined);
            (store.plugin as any).mqttPlugin = () => ({});
            await register(store);
            await flush();
            expect(log).not.toContain(`publish ${DISCOVERY} null`);
            expect(log.some(l => l.startsWith("typedaemon/"))).toBe(false);
        });

        it("isn't looked for on MQTT when its class never was there", async () => {
            const { store, log } = switchingStore("integration", undefined);
            (store.plugin as any).mqttPlugin = () => ({});
            await store.registerEntity(new TDRemote("uuid:rem"));
            await flush();
            expect(log).toEqual(["typedaemon/entity/register"]);
        });
    });

    it("takes an old entry without a backend from a class with a fixed one as that backend", async () => {
        const { store, log } = switchingStore("mqtt", undefined);
        (store.application.persistedStorage as any).kv[autoCleanEntitiesKey(store.plugin)] = {
            "rem-remote": { uuid: "rem", cleaner_key: "td_abstract_entity-remote", cleaner_opts: { id: "uuid:rem", domain: "remote" } },
        };
        await store.registerEntity(new TDRemote("uuid:rem"));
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

        it("leaves the MQTT copy (and what is recorded) alone until the integration has the entity", async () => {
            const { store, ws, log, recorded, leftovers, storage } = switchingStore("integration", { backend: "mqtt" });
            const autoclean = () => storage.kv[autoCleanEntitiesKey(store.plugin)]["ent1-switch"].cleaner_opts.backend;
            ws.conn.subscribeMessage.mockReset();
            ws.conn.subscribeMessage.mockRejectedValueOnce({ code: "not_loaded", message: "Not loaded" });
            ws.conn.subscribeMessage.mockImplementation(async (_cb: any, msg: any) => { log.push(msg.type); return async () => { } });

            await store.registerEntity(new TDSwitch(UUID, { name: "Pump" }), { auto_clean: true });
            expect(log).toEqual([]);
            expect([recorded(), autoclean(), leftovers()]).toEqual([undefined, "mqtt", []]);

            await vi.advanceTimersByTimeAsync(1000);
            expect(log.slice(0, 2)).toEqual(["typedaemon/entity/register", `publish ${DISCOVERY} null`]);
            expect([recorded(), autoclean(), leftovers()]).toEqual(["websocket", "websocket", []]);
        });

        it("still registers, and retries removing it in the background until it works", async () => {
            const { store, log, mqtt, recorded, leftovers } = switchingStore("integration", { backend: "mqtt" }, "switch", "backends");
            const backend = mqtt.store.backend;
            delete (store as any).backends.mqtt; // MQTT plugin gone for now
            await register(store);
            expect(log).toEqual(["typedaemon/entity/register"]);
            expect(store.tracked_entities.size).toBe(1);
            expect(recorded()).toBe("websocket");
            expect(leftovers()).toEqual(["mqtt"]); // Not removed yet: kept for the next start

            await vi.advanceTimersByTimeAsync(1000);
            expect(log).toEqual(["typedaemon/entity/register"]);
            (store as any).backends.mqtt = backend; // Back
            await vi.advanceTimersByTimeAsync(2000);
            expect(log).toContain(`publish ${DISCOVERY} null`);
            expect(leftovers()).toEqual([]);
        });

        it("gives up after a few attempts, keeping the leftover for the next start", async () => {
            const { store, log, leftovers } = switchingStore("integration", { backend: "mqtt" }, "switch", "backends");
            delete (store as any).backends.mqtt;
            await register(store);
            await vi.advanceTimersByTimeAsync(10 * 60_000);
            expect(log).toEqual(["typedaemon/entity/register"]);
            expect(leftovers()).toEqual(["mqtt"]);
        });

        /** Switch `ent1` from MQTT to the integration, failing to remove it from MQTT; then start the app again */
        async function switchedAwayFromMqtt() {
            const first = switchingStore("integration", { backend: "mqtt" }, "switch", "backends");
            delete (first.store as any).backends.mqtt;
            await register(first.store);
            await vi.advanceTimersByTimeAsync(10 * 60_000);
            return (option: string) => {
                const next = switchingStore(option, undefined);
                Object.assign(next.storage.kv, first.storage.kv);
                return next;
            };
        }

        it("removes the leftover at the next start", async () => {
            const restart = await switchedAwayFromMqtt();
            const { store, log, leftovers } = restart("integration");
            await register(store);
            await flush();
            expect(log).toEqual(["typedaemon/entity/register", `publish ${DISCOVERY} null`, expect.anything(), expect.anything(), expect.anything()]);
            expect(leftovers()).toEqual([]);
        });

        it("switching back before the leftover is removed moves it back, keeps it and removes the other copy", async () => {
            const restart = await switchedAwayFromMqtt();
            const { store, log, leftovers, recorded } = restart("mqtt");
            await register(store);
            await flush();
            // Hands over from the integration (where the entity is), registers on MQTT, never clears its discovery
            expect(log[0]).toBe("typedaemon/entity/release");
            expect(log.findIndex(l => l.startsWith(`publish ${DISCOVERY} {`))).toBeGreaterThan(0);
            expect(log).not.toContain(`publish ${DISCOVERY} null`);
            expect(log.at(-1)).toBe("typedaemon/entity/remove");
            expect(recorded()).toBe("mqtt");
            expect(leftovers()).toEqual([]);
        });

        it("autoclean removes the leftovers of entities the app no longer registers", async () => {
            const restart = await switchedAwayFromMqtt();
            const { store, log, leftovers } = restart("integration");
            expect(await autocleanEntities(store)).toEqual([]);
            expect(log).toContain(`publish ${DISCOVERY} null`);
            expect(leftovers()).toEqual([]);
        });

        it("stops retrying once the entity unlinks", async () => {
            const { store, log, leftovers } = switchingStore("integration", { backend: "mqtt" }, "switch", "backends");
            const backend = (store as any).backends.mqtt;
            delete (store as any).backends.mqtt;
            const entity = new TDSwitch(UUID, { name: "Pump" });
            await store.registerEntity(entity);
            await entity.unlink();
            (store as any).backends.mqtt = backend;
            await vi.advanceTimersByTimeAsync(10 * 60_000);
            expect(log).not.toContain(`publish ${DISCOVERY} null`);
            expect(leftovers()).toEqual(["mqtt"]);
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
