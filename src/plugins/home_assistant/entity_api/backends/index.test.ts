import { backendKindForOption } from ".";

it("maps the HA plugin's entities option to a backend", () => {
    expect(backendKindForOption("mqtt")).toBe("mqtt");
    expect(backendKindForOption("integration")).toBe("websocket");
    expect(() => backendKindForOption("pigeon" as any)).toThrow(/Unknown 'entities' option 'pigeon'/);
});
