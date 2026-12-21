import "../../../../../test/helpers/entity_api";
import { wsRegistered } from "../../../../../test/helpers/entity_api";
import { EntityClass, EnumEntityClass, discoveryPassOptions, liftLegacyMqttOptions, parseJsonOrRaw, parseNumberPayload, parseOnOff } from "./base";

describe("command payload helpers", () => {
    it("parseNumberPayload parses numbers/strings and enforces optional bounds", () => {
        expect(parseNumberPayload("42.5")).toBe(42.5);
        expect(parseNumberPayload(7)).toBe(7);
        expect(parseNumberPayload("abc")).toBeUndefined();
        expect(parseNumberPayload(5, 0, 10)).toBe(5);
        expect(parseNumberPayload(-1, 0, 10)).toBeUndefined();
        expect(parseNumberPayload(11, 0, 10)).toBeUndefined();
        expect(parseNumberPayload(11, undefined, undefined)).toBe(11);
    });

    it("parseOnOff accepts default and custom payloads", () => {
        expect(parseOnOff("ON")).toBe(true);
        expect(parseOnOff("OFF")).toBe(false);
        expect(parseOnOff("on")).toBeUndefined();
        expect(parseOnOff("1", "1", "0")).toBe(true);
        expect(parseOnOff("ON", undefined, undefined)).toBe(true);
    });

    it("parseJsonOrRaw returns objects, raw strings, or undefined for malformed JSON", () => {
        expect(parseJsonOrRaw({ a: 1 })).toEqual({ a: 1 });
        expect(parseJsonOrRaw('{"a":1}')).toEqual({ a: 1 });
        expect(parseJsonOrRaw("dock")).toBe("dock");
        expect(parseJsonOrRaw(Buffer.from("dock"))).toBe("dock");
        expect(parseJsonOrRaw('{"a":')).toBeUndefined();
        expect(parseJsonOrRaw(null)).toBeUndefined();
    });

    it("discoveryPassOptions skips undefined options", () => {
        expect(discoveryPassOptions<{ a?: number, b?: number }>({ a: 1, b: undefined }, ["a", "b"])).toEqual({ a: 1 });
        expect(Object.keys(discoveryPassOptions<{ a?: number }>(undefined, ["a"]))).toEqual([]);
    });
});

describe("EntityClass hooks", () => {
    type Services = { ping: [] };

    it("checkState() checks and normalizes every assignment to `state`", () => {
        class Upper extends EntityClass<string, Services> {
            static domain = "text";
            protected checkState(value: string) {
                if (value == "bad") throw new TypeError("bad state");
                return value?.toUpperCase();
            }
        }
        const ent = new Upper("e");
        ent.state = "a";
        expect(ent.state).toBe("A");
        ent.setState("b");
        expect(ent.state).toBe("B");
        expect(() => { ent.state = "bad" }).toThrow("bad state");
        expect(ent.state).toBe("B");
    });

    it("EnumEntityClass refuses states outside `states`, letting unknown through", () => {
        class Door extends EnumEntityClass<"open" | "closed", Services> {
            static domain = "valve";
            protected get states() { return ["open", "closed"] as const }
        }
        const ent = new Door("e");
        ent.state = "open";
        expect(() => { ent.state = "ajar" as any }).toThrow(TypeError);
        expect(() => ent.applyDecoratedValue("ajar")).toThrow(TypeError);
        expect(ent.state).toBe("open");
        ent.state = undefined as any;
        expect(ent.state).toBeUndefined();
    });

    it("validate_options() refuses the registration", async () => {
        class Needy extends EntityClass<string, Services> {
            static domain = "text";
            protected validate_options() { throw new Error("needs an option") }
        }
        await expect(wsRegistered(new Needy("e"))).rejects.toThrow("needs an option");
    });

    it("hasHandler() tells whether the app set `on_<service>`", () => {
        class Pinger extends EntityClass<string, Services> {
            static domain = "text";
            declare on_ping?: () => void;
            handled() { return this.hasHandler("ping") }
        }
        const ent = new Pinger("e");
        expect(ent.handled()).toBe(false);
        ent.on_ping = () => { };
        expect(ent.handled()).toBe(true);
    });
});

describe("liftLegacyMqttOptions", () => {
    it("moves top-level MQTT-only options under `mqtt`, where it doesn't set them", () => {
        expect(liftLegacyMqttOptions({ icon: "i", qos: 1, foo_template: "t", state_topic: "s", mqtt: { qos: 2 } }))
            .toEqual({ options: { icon: "i", mqtt: { qos: 2, foo_template: "t", state_topic: "s" } }, moved: ["qos", "foo_template", "state_topic"] });
    });

    it("leaves options without any (or undefined ones) as they are", () => {
        const options = { icon: "i", qos: undefined, mqtt: { qos: 1 } };
        expect(liftLegacyMqttOptions(options)).toEqual({ options, moved: [] });
        expect(liftLegacyMqttOptions(undefined)).toEqual({ options: undefined, moved: [] });
    });
});
