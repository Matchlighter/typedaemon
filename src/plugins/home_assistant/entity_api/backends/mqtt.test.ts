import { BASE, discovered, fakeStore } from "../../../../../test/helpers/entity_api";
import { Autocleaner, SymbolAutocleaner } from "../auto_cleaning";
import { TDSwitch } from "../domains/switch";

const cleaner = (): Autocleaner => (TDSwitch as any)[SymbolAutocleaner];
const cleared = (published: { topic: string, payload: any, opts?: any }[]) =>
    published.filter(p => p.payload === null && p.opts?.retain).map(p => p.topic);

describe("MQTT entity backend", () => {
    it("autoclean entries record the backend that created the entity", async () => {
        const sw = new TDSwitch("uuid:ent1");
        await discovered(sw);
        expect(cleaner().make_entry(sw)).toEqual({ id: "uuid:ent1", domain: "switch", backend: "mqtt", command_keys: ["command"] });
    });

    it("cleans up entries persisted before backends were recorded through MQTT", async () => {
        const { store, published } = fakeStore();
        await cleaner().destroy_entity({ id: "uuid:ent1", domain: "switch", command_keys: ["command"] }, store as any);
        expect(cleared(published)).toEqual(["homeassistant/switch/ent1/config", `${BASE}/status`, `${BASE}/stat`, `${BASE}/cmd`]);
    });

    it("refuses entries naming a backend the store doesn't have", async () => {
        const { store, published } = fakeStore();
        await expect(cleaner().destroy_entity({ id: "uuid:ent1", domain: "switch", backend: "carrier_pigeon" }, store as any))
            .rejects.toThrow(/Unknown entity backend 'carrier_pigeon'/);
        expect(published).toEqual([]);
    });

    it("marks the entity available on its status topic and unavailable on unlink", async () => {
        const sw = new TDSwitch("uuid:ent1");
        const { published } = await discovered(sw);
        expect(published).toContainEqual({ topic: `${BASE}/status`, payload: "online", opts: { retain: true } });
        await (sw as any)._unlink();
        expect(published[published.length - 1]).toEqual({ topic: `${BASE}/status`, payload: "offline", opts: { retain: true } });
    });
});

describe("`mqtt` entity options", () => {
    it("pass into discovery, without warnings", async () => {
        const { dd, logs } = await discovered(new TDSwitch("uuid:ent1", { icon: "mdi:x", mqtt: { qos: 1, retain: true, optimistic: true, encoding: "" } }));
        expect(dd).toMatchObject({ icon: "mdi:x", qos: 1, retain: true, optimistic: true, encoding: "" });
        expect(logs).toEqual([]);
    });

    it("still work at the top level (deprecated, for one release), with a warning; `mqtt` wins", async () => {
        const sw = new TDSwitch("uuid:ent1", { qos: 1, retain: true, mqtt: { retain: false } } as any);
        expect((sw as any).options).toEqual({ mqtt: { qos: 1, retain: false } });
        const { dd, logs } = await discovered(sw);
        expect(dd).toMatchObject({ qos: 1, retain: false });
        expect(logs).toEqual([{ level: "warn", message: expect.stringMatching(/'ent1': MQTT options at the top level are deprecated.*under `mqtt`: qos, retain$/) }]);
    });
});
