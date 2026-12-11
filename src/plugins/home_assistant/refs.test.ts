import { resolveRegistryRef, resolveRegistryRefs } from "./refs";

const areas = [
    { id: "living_room", name: "Living Room", aliases: ["Lounge"] },
    // Named like another area's ID / aliased like another's name
    { id: "den", name: "living_room", aliases: ["Living Room", "Snug"] },
];

describe("resolveRegistryRef", () => {
    it("resolves a bare ref by ID, else name, else alias", () => {
        expect(resolveRegistryRef("living_room", areas)).toEqual(["living_room"]);
        expect(resolveRegistryRef("Living Room", areas)).toEqual(["living_room"]);
        expect(resolveRegistryRef("Snug", areas)).toEqual(["den"]);
        expect(resolveRegistryRef("Kitchen", areas)).toEqual([]);
    });

    it("forces ID with `id:`, name or alias with `name:`", () => {
        expect(resolveRegistryRef("id:den", areas)).toEqual(["den"]);
        expect(resolveRegistryRef("id:Lounge", areas)).toEqual([]);
        expect(resolveRegistryRef("name:living_room", areas)).toEqual(["den"]);
        expect(resolveRegistryRef("name:Living Room", areas)).toEqual(["living_room", "den"]);
        expect(resolveRegistryRef("name:Lounge", areas)).toEqual(["living_room"]);
    });
});

describe("resolveRegistryRefs", () => {
    it("dedupes, keeping refs that name nothing verbatim", () => {
        expect(resolveRegistryRefs(["Lounge", "id:living_room", "Kitchen"], areas)).toEqual(["living_room", "Kitchen"]);
    });
});
