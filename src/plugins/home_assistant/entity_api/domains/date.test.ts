import { BASE, ENTITY_ENCODINGS, discovered, flush, lastState, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { TDDate } from "./date";

describe("TDDate websocket encoding", () => {
    it("sends the date as native_value", async () => {
        const e = new TDDate("ent1");
        e.state = "2026-12-18";
        const { subs, requests } = await wsRegistered(e);
        expect(subs[0].msg.ha_properties).toEqual({ name: "ent1", extra_state_attributes: {}, native_value: "2026-12-18" });
        e.state = null;
        await flush();
        expect(requests.pop().ha_properties).toMatchObject({ native_value: null });
    });
});

const SET = { mqtt: [["command", "2026-02-28"]], ws: ["set_value", { value: "2026-02-28" }] } as const;

describe.each(Object.entries(ENTITY_ENCODINGS))("TDDate commands over %s", (_encoding, connect) => {
    it("calls on_set_value with the YYYY-MM-DD date", async () => {
        const e = new TDDate("uuid:ent1");
        const calls = recordHandlers(e, ["set_value"]);
        expect(await (await connect(e))(SET as any)).toEqual([]);
        expect(calls).toEqual([["set_value", ["2026-02-28"]]]);
        expect(e.state).toBeUndefined();
    });

    it("applies the date to the state when no handler is set", async () => {
        const e = new TDDate("uuid:ent1");
        await (await connect(e))(SET as any);
        expect(e.state).toBe("2026-02-28");
    });
});

describe("TDDate MQTT encoding", () => {
    it("discovers a command and state topic, passing command_template", async () => {
        const { dd } = await discovered(new TDDate("uuid:ent1", { mqtt: { command_template: "{{ value }}" } }));
        expect(dd).toMatchObject({
            command_topic: `${BASE}/cmd`, command_template: "{{ value }}",
            state_topic: `${BASE}/stat`, value_template: "{{ value_json.state }}",
        });
    });

    it("publishes the date as the state", async () => {
        const e = new TDDate("uuid:ent1");
        const { published } = await discovered(e);
        expect(lastState(published).state).toBeNull();
        e.state = "2026-12-18";
        expect(lastState(published).state).toBe("2026-12-18");
    });

    it("ignores payloads that aren't a date", async () => {
        const e = new TDDate("uuid:ent1");
        const calls = recordHandlers(e, ["set_value"]);
        const { send } = await discovered(e);
        for (const p of ["tomorrow", "2026-02-30", "2026-12-18T10:00:00"]) send("command", p);
        expect(calls).toEqual([]);
    });
});

describe("TDDate websocket encoding: set_value", () => {
    it("refuses a value that isn't a date", async () => {
        const e = new TDDate("ent1");
        const errors = await (await ENTITY_ENCODINGS.websocket(e))({ mqtt: [], ws: ["set_value", { value: "2026-13-01" }] });
        expect(errors.join()).toMatch(/'2026-13-01' is not a valid date/);
        expect(e.state).toBeUndefined();
    });
});

describe("date helpers", () => {
    it("TDDate.localDate reads the date in the local time zone", () => {
        // Late evening local time: the UTC date may already be the next day
        expect(TDDate.localDate(new Date(2026, 11, 31, 23, 59))).toBe("2026-12-31");
        expect(TDDate.localDate(new Date(2026, 0, 1, 0, 0))).toBe("2026-01-01");
    });
});

describe("TDDate state", () => {
    it("throws when assigned text that isn't a date, keeping the old state", () => {
        const e = new TDDate("ent1");
        e.state = "2026-12-18";
        for (const v of ["tomorrow", "2026-02-30", "2026-12-18T00:00:00Z"]) {
            expect(() => { e.state = v }).toThrow(TypeError);
        }
        expect(e.state).toBe("2026-12-18");
        e.state = null;
        expect(e.state).toBeNull();
    });
});
