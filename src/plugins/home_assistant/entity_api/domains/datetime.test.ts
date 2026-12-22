import { BASE, ENTITY_ENCODINGS, discovered, flush, lastState, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { TDDateTime } from "./datetime";

const INSTANT = new Date("2026-12-16T07:30:00Z");
// The same instant, written with an offset
const SET = {
    mqtt: [["command", "2026-12-16T02:30:00-05:00"]],
    ws: ["set_value", { value: "2026-12-16T02:30:00-05:00" }],
} as const;

describe("TDDateTime websocket encoding", () => {
    it("sends the instant as ISO 8601 in UTC as native_value", async () => {
        const e = new TDDateTime("ent1");
        e.state = INSTANT;
        const { subs, requests } = await wsRegistered(e);
        expect(subs[0].msg.ha_properties).toEqual({ name: "ent1", extra_state_attributes: {}, native_value: "2026-12-16T07:30:00.000Z" });
        e.state = null;
        await flush();
        expect(requests.pop().ha_properties).toMatchObject({ native_value: null });
    });
});

describe.each(Object.entries(ENTITY_ENCODINGS))("TDDateTime commands over %s", (_encoding, connect) => {
    it("calls on_set_value with a Date for the instant", async () => {
        const e = new TDDateTime("uuid:ent1");
        const calls = recordHandlers(e, ["set_value"]);
        expect(await (await connect(e))(SET as any)).toEqual([]);
        expect(calls).toHaveLength(1);
        const [service, [value]] = calls[0] as [string, [Date]];
        expect(service).toBe("set_value");
        expect(value).toBeInstanceOf(Date);
        expect(value.toISOString()).toBe("2026-12-16T07:30:00.000Z");
        expect(e.state).toBeUndefined();
    });

    it("applies the instant to the state when no handler is set", async () => {
        const e = new TDDateTime("uuid:ent1");
        await (await connect(e))(SET as any);
        expect(e.state).toEqual(INSTANT);
    });
});

describe("TDDateTime MQTT encoding", () => {
    it("discovers a command and state topic, passing command_template", async () => {
        const { dd } = await discovered(new TDDateTime("uuid:ent1", { mqtt: { command_template: "{{ value }}" } }));
        expect(dd).toMatchObject({
            command_topic: `${BASE}/cmd`, command_template: "{{ value }}",
            state_topic: `${BASE}/stat`, value_template: "{{ value_json.state }}",
        });
    });

    it("publishes the instant as ISO 8601 with an offset", async () => {
        const e = new TDDateTime("uuid:ent1");
        const { published } = await discovered(e);
        expect(lastState(published).state).toBeNull();
        e.state = INSTANT;
        expect(lastState(published).state).toBe("2026-12-16T07:30:00.000Z");
    });

    it("ignores payloads that aren't an aware ISO 8601 datetime", async () => {
        const e = new TDDateTime("uuid:ent1");
        const calls = recordHandlers(e, ["set_value"]);
        const { send } = await discovered(e);
        for (const p of ["noon", "2026-12-16", "07:30:00", "2026-12-16T07:30:00", "2026-13-16T07:30:00Z", "2026-12-16T25:30:00Z"]) send("command", p);
        expect(calls).toEqual([]);
    });
});

describe("TDDateTime websocket encoding: set_value", () => {
    it("refuses a naive datetime", async () => {
        const e = new TDDateTime("ent1");
        const errors = await (await ENTITY_ENCODINGS.websocket(e))({ mqtt: [], ws: ["set_value", { value: "2026-12-16T07:30:00" }] });
        expect(errors.join()).toMatch(/'2026-12-16T07:30:00' is not a valid datetime/);
        expect(e.state).toBeUndefined();
    });
});

describe("TDDateTime state", () => {
    it("throws when assigned an invalid Date or text that isn't an aware datetime", () => {
        const e = new TDDateTime("ent1");
        e.state = INSTANT;
        for (const v of [new Date("nope"), "2026-12-16T07:30:00", "noon"]) {
            expect(() => { e.state = v as any }).toThrow(TypeError);
        }
        expect(e.state).toBe(INSTANT);
    });

    it("converts aware ISO 8601 text to a Date, as persist_state restores it", () => {
        const e = new TDDateTime("ent1");
        e.state = JSON.parse(JSON.stringify(INSTANT));
        expect(e.state).toBeInstanceOf(Date);
        expect(e.state).toEqual(INSTANT);
    });
});
