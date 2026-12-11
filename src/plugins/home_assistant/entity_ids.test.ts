// Load modules in the order the real app does (via the `@td` index), avoiding a pre-existing circular import
import "../../index";

import { observable, runInAction } from "mobx";

import { saveGeneratedTypes } from "../../common/generate_tsconfig";
import { HyperWrapper } from "../../hypervisor/managed_apps";
import { syncEntityTypes, type EntityTypesConfig } from "./entity_ids";

vi.mock("../../common/generate_tsconfig", () => ({ saveGeneratedTypes: vi.fn(async () => { }) }));

const writes = () => vi.mocked(saveGeneratedTypes).mock.calls;
const lastWrite = (): string => writes().at(-1)?.[2];

/** A fake plugin shaped like `HomeAssistantPlugin` over `ha-mobx-store` (registry entries as store models) */
function fakePlugin(state: Record<string, any> = {}, initialServices: Record<string, any> = defaultServices()) {
    const services = { current: initialServices, listeners: new Set<(s: any) => void>() };
    const setServices = (s: Record<string, any>) => { services.current = s; services.listeners.forEach(l => l(s)) };
    const instance = { id: "ha", hypervisor: {}, logMessage: vi.fn(), raiseIssue: vi.fn(), clearIssue: vi.fn() };
    const areas = { living_room: { area_id: "living_room", name: "Living Room", aliases: ["Lounge"], floor_id: "ground" } };
    const devices = { aqara: { id: "aqara", name: "Aqara", name_by_user: null, area_id: "living_room", label_ids: [] } };
    return {
        instance,
        setServices,
        services,
        plugin: {
            state: observable(state),
            entities: {
                "sensor.humidity": {
                    entity_id: "sensor.humidity", name: null, original_name: "Humidity", platform: "zha",
                    device_id: "aqara", area_id: null, label_ids: ["climate"],
                },
                "light.kitchen": { entity_id: "light.kitchen", name: "Kitchen */ Light", platform: "hue", device_id: null, area_id: null, label_ids: [] },
            },
            devices,
            areas,
            floors: { ground: { floor_id: "ground", name: "Ground", aliases: [], level: 0 } },
            labels: { climate: { label_id: "climate", name: "Climate Stuff" } },
            _synced_store: { isInitialized: true },
            _callService: vi.fn(async () => { }),
            subscribeServices: vi.fn((cb: (s: any) => void) => {
                services.listeners.add(cb);
                if (services.current) cb(services.current);
                return () => services.listeners.delete(cb);
            }),
            [HyperWrapper]: instance,
        } as any,
    };
}

const defaultServices = () => ({
    light: {
        turn_on: {
            name: "Turn on", description: "Turns on a light",
            fields: { brightness: { selector: { number: { min: 0, max: 255 } } } },
            target: { entity: [{ domain: ["light"] }] },
        },
    },
    notify: {
        persistent_notification: { fields: { message: { required: true, selector: { text: {} } } } },
    },
});

const defaultState = () => ({
    "sensor.humidity": { entity_id: "sensor.humidity", state: "40", attributes: { friendly_name: "LR Humidity", device_class: "humidity", unit_of_measurement: "%" } },
    "light.kitchen": { entity_id: "light.kitchen", state: "on", attributes: {} },
    "sensor.yaml_only": { entity_id: "sensor.yaml_only", state: "1", attributes: {} },
});

describe("syncEntityTypes", () => {
    beforeEach(() => vi.useFakeTimers({ now: 0 }));
    afterEach(() => vi.useRealTimers());

    async function generated(config: EntityTypesConfig = {}) {
        const { plugin } = fakePlugin(defaultState());
        const dispose = syncEntityTypes(plugin, config);
        await vi.advanceTimersByTimeAsync(0);
        dispose();
        return lastWrite();
    }

    it("writes ha_entities.<id>, augmenting ha-typegen with every entity and its docs", async () => {
        const out = await generated();
        expect(writes().at(-1)[1]).toBe("ha_entities.ha");
        expect(out).toContain(`declare module "ha-typegen" {`);
        expect(out).toContain([
            `        /**`,
            `         * **LR Humidity**`,
            `         *`,
            `         * - Area: Living Room (device)`,
            `         * - Device: Aqara`,
            `         * - Integration: zha`,
            `         * - Labels: Climate Stuff`,
            `         * - Device class: humidity`,
            `         * - Unit: %`,
            `         */`,
            `        "sensor.humidity": true;`,
        ].join("\n"));
        expect(out).toContain(`         * **Kitchen *\\/ Light**`);
        expect(out).toContain(`        "sensor.yaml_only": true;`);
    });

    it("filters entities by label ref: ID, name, `id:` / `name:`", async () => {
        const ids = async (labels: EntityTypesConfig["labels"]) => [...(await generated({ labels })).matchAll(/^ {8}"([\w.]+)": true;$/gm)].map(m => m[1]);
        expect(await ids(["climate"])).toEqual(["sensor.humidity"]);
        expect(await ids(["Climate Stuff"])).toEqual(["sensor.humidity"]);
        expect(await ids(["id:climate"])).toEqual(["sensor.humidity"]);
        expect(await ids(["name:Climate Stuff"])).toEqual(["sensor.humidity"]);
        expect(await ids(["name:climate"])).toEqual([]);
        expect(await ids(["nope"])).toEqual([]);
    });

    it("generates in loose mode, so unknown entity IDs stay accepted", async () => {
        expect(await generated()).toContain(`interface HassTypegenConfig {\n        loose: true;\n    }`);
    });

    it("includes area/floor/label refs", async () => {
        const out = await generated();
        expect(out).toContain(`interface HassAreaRegistry {`);
        expect(out).toMatch(/"living_room": \{ name: "Living Room"; aliases: \["Lounge"\] \}/);
        expect(out).toMatch(/"ground": \{ name: "Ground" \}/);
        expect(out).toMatch(/"climate": \{ name: "Climate Stuff" \}/);
    });

    it("includes service types", async () => {
        const out = await generated();
        expect(out).toContain(`interface HassServiceRegistry {`);
        expect(out).toMatch(/"light\.turn_on": \{/);
        expect(out).toMatch(/"notify\.persistent_notification": \{/);
    });

    it("limits service types to service_domains", async () => {
        const out = await generated({ service_domains: ["notify"] });
        expect(out).not.toMatch(/"light\.turn_on"/);
        expect(out).toMatch(/"notify\.persistent_notification"/);
    });

    it("omits service types when services is false", async () => {
        const { plugin } = fakePlugin(defaultState());
        const dispose = syncEntityTypes(plugin, { services: false });
        await vi.advanceTimersByTimeAsync(0);
        dispose();
        expect(lastWrite()).not.toContain(`HassServiceRegistry`);
        expect(plugin.subscribeServices).not.toHaveBeenCalled();
    });

    it("waits for services before the first write, and regenerates when they change", async () => {
        const { plugin, setServices } = fakePlugin(defaultState(), null);
        const dispose = syncEntityTypes(plugin, { min_interval: 1000 });
        await vi.advanceTimersByTimeAsync(0);
        expect(writes()).toHaveLength(0);

        setServices(defaultServices());
        await vi.advanceTimersByTimeAsync(1000);
        expect(writes()).toHaveLength(1);

        setServices({ ...defaultServices(), script: { hello: { fields: {} } } });
        await vi.advanceTimersByTimeAsync(1000);
        expect(writes()).toHaveLength(2);
        expect(lastWrite()).toMatch(/"script\.hello"/);

        dispose();
    });

    it("unsubscribes from services when disposed", async () => {
        const { plugin, services } = fakePlugin(defaultState());
        const dispose = syncEntityTypes(plugin, {});
        await vi.advanceTimersByTimeAsync(0);
        expect(services.listeners.size).toBe(1);
        dispose();
        expect(services.listeners.size).toBe(0);
    });

    it("regenerates when entities come and go, but not on state/attribute changes", async () => {
        const { plugin } = fakePlugin(defaultState());
        const dispose = syncEntityTypes(plugin, { min_interval: 1000 });
        await vi.advanceTimersByTimeAsync(0);
        expect(writes()).toHaveLength(1);

        runInAction(() => { plugin.state["sensor.humidity"].attributes.friendly_name = "Renamed"; plugin.state["light.kitchen"].state = "off" });
        await vi.advanceTimersByTimeAsync(5000);
        expect(writes()).toHaveLength(1);

        runInAction(() => { plugin.state["sensor.new"] = { entity_id: "sensor.new", state: "1", attributes: {} } });
        await vi.advanceTimersByTimeAsync(1000);
        expect(writes()).toHaveLength(2);
        expect(lastWrite()).toContain(`"sensor.new": true;`);
        // Picked up with the next regeneration
        expect(lastWrite()).toContain(`* **Renamed**`);

        dispose();
    });

    it("throttles, pauses while churning, and resumes once the rate drops", async () => {
        const { plugin, instance } = fakePlugin();
        const services = () => plugin._callService.mock.calls.map(c => c[0]);
        const churn = (id: string) => runInAction(() => { plugin.state[id] = { entity_id: id, attributes: {} } });

        const dispose = syncEntityTypes(plugin, { min_interval: 1000, rate_limit: { count: 2, window: 10_000 } });
        await vi.advanceTimersByTimeAsync(0);
        expect(writes()).toHaveLength(1);

        // Changes within min_interval coalesce into one write
        churn("sensor.a"); churn("sensor.b");
        await vi.advanceTimersByTimeAsync(1000);
        expect(writes()).toHaveLength(2);

        // Third regeneration within the window: paused, flagged and notified
        churn("sensor.c");
        await vi.advanceTimersByTimeAsync(1000);
        expect(writes()).toHaveLength(2);
        expect(instance.raiseIssue).toHaveBeenCalledWith("entity_types", "warn", expect.any(String));
        expect(services()).toContain("persistent_notification.create");

        // Once the rate drops, the latest entities are written and the warning cleared
        await vi.advanceTimersByTimeAsync(10_000);
        expect(writes()).toHaveLength(3);
        expect(lastWrite()).toContain(`"sensor.c": true;`);
        expect(instance.clearIssue).toHaveBeenCalledTimes(2);
        expect(services().at(-1)).toBe("persistent_notification.dismiss");

        dispose();
    });
});
