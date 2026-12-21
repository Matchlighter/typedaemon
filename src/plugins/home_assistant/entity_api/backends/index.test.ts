import { backendKindForOption } from ".";

describe("entity backend selection", () => {
    it("maps the HA plugin's entities option to a backend, whatever is set up", () => {
        const none = { mqtt: false, integration: false };
        expect(backendKindForOption("mqtt", none)).toBe("mqtt");
        expect(backendKindForOption("integration", none)).toBe("websocket");
        expect(() => backendKindForOption("pigeon" as any)).toThrow(/Unknown 'entities' option 'pigeon'/);
    });

    it("picks what is set up when the option is left out, MQTT first", () => {
        expect(backendKindForOption(undefined, { mqtt: true, integration: true })).toBe("mqtt");
        expect(backendKindForOption(undefined, { mqtt: true, integration: false })).toBe("mqtt");
        expect(backendKindForOption(undefined, { mqtt: false, integration: true })).toBe("websocket");
        expect(() => backendKindForOption(undefined, { mqtt: false, integration: false })).toThrow(/No entity backend is set up/);
    });
});
