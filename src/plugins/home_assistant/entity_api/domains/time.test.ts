import { BASE, ENTITY_ENCODINGS, discovered, flush, lastState, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { TDTime, isISOTime, normalizeTime } from "./time";

describe("TDTime websocket encoding", () => {
    it("sends the time as native_value, seconds filled in", async () => {
        const e = new TDTime("ent1");
        e.state = "07:30";
        const { subs, requests } = await wsRegistered(e);
        expect(subs[0].msg.ha_properties).toEqual({ name: "ent1", extra_state_attributes: {}, native_value: "07:30:00" });
        e.state = null;
        await flush();
        expect(requests.pop().ha_properties).toMatchObject({ native_value: null });
    });
});

const SET = { mqtt: [["command", "07:30:15"]], ws: ["set_value", { value: "07:30:15" }] } as const;

describe.each(Object.entries(ENTITY_ENCODINGS))("TDTime commands over %s", (_encoding, connect) => {
    it("calls on_set_value with the HH:MM:SS time", async () => {
        const e = new TDTime("uuid:ent1");
        const calls = recordHandlers(e, ["set_value"]);
        expect(await (await connect(e))(SET as any)).toEqual([]);
        expect(calls).toEqual([["set_value", ["07:30:15"]]]);
        expect(e.state).toBeUndefined();
    });

    it("normalizes HH:MM to HH:MM:SS", async () => {
        const e = new TDTime("uuid:ent1");
        const calls = recordHandlers(e, ["set_value"]);
        await (await connect(e))({ mqtt: [["command", "07:30"]], ws: ["set_value", { value: "07:30" }] } as any);
        expect(calls).toEqual([["set_value", ["07:30:00"]]]);
    });

    it("applies the time to the state when no handler is set", async () => {
        const e = new TDTime("uuid:ent1");
        await (await connect(e))(SET as any);
        expect(e.state).toBe("07:30:15");
    });
});

describe("TDTime MQTT encoding", () => {
    it("discovers a command and state topic, passing command_template", async () => {
        const { dd } = await discovered(new TDTime("uuid:ent1", { mqtt: { command_template: "{{ value }}" } }));
        expect(dd).toMatchObject({
            command_topic: `${BASE}/cmd`, command_template: "{{ value }}",
            state_topic: `${BASE}/stat`, value_template: "{{ value_json.state }}",
        });
    });

    it("publishes the time as HH:MM:SS", async () => {
        const e = new TDTime("uuid:ent1");
        const { published } = await discovered(e);
        expect(lastState(published).state).toBeNull();
        e.state = "07:30";
        expect(lastState(published).state).toBe("07:30:00");
    });

    it("ignores payloads that aren't a time", async () => {
        const e = new TDTime("uuid:ent1");
        const calls = recordHandlers(e, ["set_value"]);
        const { send } = await discovered(e);
        for (const p of ["noon", "24:00", "07:60", "7:30", "07:30:61", "2026-12-18T07:30:00"]) send("command", p);
        expect(calls).toEqual([]);
    });
});

describe("TDTime websocket encoding: set_value", () => {
    it("refuses a value that isn't a time", async () => {
        const e = new TDTime("ent1");
        const errors = await (await ENTITY_ENCODINGS.websocket(e))({ mqtt: [], ws: ["set_value", { value: "25:00:00" }] });
        expect(errors.join()).toMatch(/'25:00:00' is not a valid time/);
        expect(e.state).toBeUndefined();
    });
});

describe("time helpers", () => {
    it("isISOTime accepts only real HH:MM[:SS] times", () => {
        for (const v of ["00:00", "23:59:59", "07:30:00"]) expect(isISOTime(v)).toBe(true);
        for (const v of ["24:00", "7:30", "12:60", "12:00:60", "12:00:00.5", ""]) expect(isISOTime(v)).toBe(false);
    });

    it("normalizeTime fills in seconds", () => {
        expect(normalizeTime("07:30")).toBe("07:30:00");
        expect(normalizeTime("07:30:15")).toBe("07:30:15");
    });
});

describe("TDTime state", () => {
    it("normalizes HH:MM when assigned", () => {
        const e = new TDTime("ent1");
        e.state = "07:30";
        expect(e.state).toBe("07:30:00");
    });

    it("throws when assigned text that isn't a time, keeping the old state", () => {
        const e = new TDTime("ent1");
        e.state = "07:30:00";
        for (const v of ["noon", "7:30", "24:00:00", "07:30:00.5"]) {
            expect(() => { e.state = v }).toThrow(TypeError);
        }
        expect(e.state).toBe("07:30:00");
    });
});
