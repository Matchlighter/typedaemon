import { fakeStore, fakeWsStore } from "../../../../../test/helpers/entity_api";
import { TDTag } from "../domains/tag";
import { TDSwitch } from "../domains/switch";
import { assertEntityBackend, backendKindForOption } from ".";

describe("entity backend selection", () => {
    it("maps the HA plugin's entities option to a backend, defaulting to MQTT", () => {
        expect(backendKindForOption(undefined)).toBe("mqtt");
        expect(backendKindForOption("mqtt")).toBe("mqtt");
        expect(backendKindForOption("integration")).toBe("websocket");
        expect(() => backendKindForOption("pigeon" as any)).toThrow(/Unknown 'entities' option 'pigeon'/);
    });

    it("refuses entities whose class requires the other backend", () => {
        const ent = new TDTag("uuid:raw");
        expect(() => assertEntityBackend(ent, fakeWsStore().store.backend))
            .toThrow(/TDTag 'raw' requires the 'mqtt' entity backend, but this Home Assistant plugin uses 'integration'/);
        expect(() => assertEntityBackend(ent, fakeStore().store.backend)).not.toThrow();
    });

    it("accepts entities with an encoding for either backend", () => {
        const sw = new TDSwitch("uuid:sw");
        expect(() => assertEntityBackend(sw, fakeWsStore().store.backend)).not.toThrow();
        expect(() => assertEntityBackend(sw, fakeStore().store.backend)).not.toThrow();
    });
});
