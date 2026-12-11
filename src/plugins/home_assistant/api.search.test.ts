jest.mock('../../hypervisor/current', () => ({ current: {} }));
jest.mock('../../hypervisor/logging', () => ({ logMessage: jest.fn(), logPluginClientMessage: jest.fn() }));

import { EntityPattern } from "@matchlighter/ha-mobx-store/search";

import { homeAssistantApi } from './api';

const areas = {
    living_room: { area_id: "living_room", name: "Living Room", aliases: ["Lounge"] },
    kitchen: { area_id: "kitchen", name: "Kitchen", aliases: [] },
};
const labels = {
    climate: { label_id: "climate", name: "Climate Stuff" },
    night: { label_id: "night", name: "Night" },
};

const entity = (entity_id: string, area: keyof typeof areas, label_ids: (keyof typeof labels)[]) => ({
    entity_id,
    domain: entity_id.split(".")[0],
    name: null,
    area: areas[area],
    labels: label_ids.map(l => labels[l]),
});

/** A plugin over a fake store, searched by ha-mobx-store's real matcher */
function setup() {
    const entities = Object.fromEntries([
        entity("sensor.humidity", "living_room", ["climate"]),
        entity("light.lamp", "living_room", ["night"]),
        entity("light.ceiling", "kitchen", ["night", "climate"]),
    ].map(e => [e.entity_id, e]));
    const store = { get: () => entities, entityIndex: undefined } as any;
    const plugin: any = {
        areas,
        labels,
        _synced_store: { searchEntities: (criteria) => new EntityPattern(criteria).entitities(store) },
    };
    const api = homeAssistantApi(plugin);
    return (criteria: Parameters<typeof api.searchEntities>[0]) => [...api.searchEntities(criteria)].map(e => e.entity_id).sort();
}

describe("ha.searchEntities", () => {
    it("filters by area ref: ID, name or alias; `id:` / `name:` force one", () => {
        const search = setup();
        const living = ["light.lamp", "sensor.humidity"];
        expect(search({ area: "living_room" })).toEqual(living);
        expect(search({ area: "Living Room" })).toEqual(living);
        expect(search({ area: "Lounge" })).toEqual(living);
        expect(search({ area: "id:living_room" })).toEqual(living);
        expect(search({ area: "name:Lounge" })).toEqual(living);
        expect(search({ area: "id:Lounge" })).toEqual([]);
        expect(search({ area: ["kitchen", "Lounge"] })).toEqual(["light.ceiling", ...living]);
    });

    it("filters by label refs (AND across entries, OR within an array)", () => {
        const search = setup();
        expect(search({ labels: ["climate"] })).toEqual(["light.ceiling", "sensor.humidity"]);
        expect(search({ labels: ["id:climate", "Night"] })).toEqual(["light.ceiling"]);
        expect(search({ labels: [["night", "name:Climate Stuff"]] })).toEqual(["light.ceiling", "light.lamp", "sensor.humidity"]);
    });

    it("still takes regexes, functions and pattern strings", () => {
        const search = setup();
        expect(search({ area: /^Kit/ })).toEqual(["light.ceiling"]);
        expect(search({ labels: [(l: string) => l == "Night"], domain: "light" })).toEqual(["light.ceiling", "light.lamp"]);
        expect(search("light.*[area=Kitchen]")).toEqual(["light.ceiling"]);
    });
});
