import { fakeStore, fakeWsStore, flush, wsRegistered } from "../../../../../test/helpers/entity_api";
import { Autocleaner, SymbolAutocleaner } from "../auto_cleaning";
import { TDGeoLocation } from "./geo_location";

const UID = "td-app1-geo_location-ent1";

describe("TDGeoLocation", () => {
    it("registers on the websocket backend, whatever the `entities` option", () => {
        const ent = new TDGeoLocation("ent1", { source: "quakes" });
        const ws = fakeWsStore();
        (ent as any)._bound_store = { ...ws.store, backend: fakeStore().store.backend };
        expect((ent as any).backend).toBe(ws.store.backend);
    });

    it("sends source, unit, distance as state and coordinates from attrs", async () => {
        const ent = new TDGeoLocation("ent1", { source: "quakes", unit_of_measurement: "km" });
        ent.setState(12.5, { latitude: 1.5, longitude: 2.5 });
        const { subs } = await wsRegistered(ent);
        expect(subs[0].msg).toMatchObject({ unique_id: UID, domain: "geo_location" });
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1",
            extra_state_attributes: { latitude: 1.5, longitude: 2.5 },
            source: "quakes",
            unit_of_measurement: "km",
            distance: 12.5,
            latitude: 1.5,
            longitude: 2.5,
        });
    });

    it("sends a minimal entity and follows state changes", async () => {
        const ent = new TDGeoLocation("ent1", { source: "quakes" });
        const { subs, requests } = await wsRegistered(ent);
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {}, source: "quakes", distance: null, latitude: null, longitude: null,
        });
        ent.state = 3;
        await flush();
        expect(requests.pop().ha_properties).toMatchObject({ distance: 3 });
    });

    it.each([["missing", undefined], ["empty", ""]])("refuses a %s source", async (_what, source) => {
        await expect(wsRegistered(new TDGeoLocation("ent1", { source } as any))).rejects.toThrow(/source/);
    });

    it("autoclean builds the entity without options and removes it through the websocket backend", async () => {
        const cleaner: Autocleaner = (TDGeoLocation as any)[SymbolAutocleaner];
        const { store, requests } = await wsRegistered(new TDGeoLocation("ent1", { source: "quakes" }));
        const entry = JSON.parse(JSON.stringify(cleaner.make_entry(Object.assign(new TDGeoLocation("ent1"), { _bound_store: store }))));
        expect(entry.backend).toBe("websocket");

        await cleaner.destroy_entity(entry, store as any);
        expect(requests).toEqual([{ type: "typedaemon/entity/remove", unique_id: UID, domain: "geo_location" }]);
    });
});
