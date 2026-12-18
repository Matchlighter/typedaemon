import { areaRefIndex, labelRefIndex } from "./refs";

describe("areaRefIndex / labelRefIndex", () => {
    it("index the store's area and label models", () => {
        const fromAreas = areaRefIndex({ a: { area_id: "living_room", name: "Living Room", aliases: ["Lounge"] } });
        expect(fromAreas.resolve("Lounge")).toEqual(["living_room"]);
        const fromLabels = labelRefIndex({ l: { label_id: "climate", name: "Climate Stuff" } });
        expect(fromLabels.resolve("Climate Stuff")).toEqual(["climate"]);
    });
});
