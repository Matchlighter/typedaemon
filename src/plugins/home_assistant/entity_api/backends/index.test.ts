import { backendKindForOption } from ".";

describe("entity backend selection", () => {
    it("maps the HA plugin's entities option to a backend, defaulting to MQTT", () => {
        expect(backendKindForOption(undefined)).toBe("mqtt");
        expect(backendKindForOption("mqtt")).toBe("mqtt");
        expect(backendKindForOption("integration")).toBe("websocket");
        expect(() => backendKindForOption("pigeon" as any)).toThrow(/Unknown 'entities' option 'pigeon'/);
    });
});
