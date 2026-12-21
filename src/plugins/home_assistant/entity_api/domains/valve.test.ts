import { BASE, ENTITY_ENCODINGS, EncodedCommand, discovered, flush, lastState, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { TDValve, ValveOptions } from "./valve";

const SERVICES = ["open", "close", "stop", "set_position"] as const;
const POS: ValveOptions = { reports_position: true };

interface CommandCase {
    title: string;
    options?: ValveOptions;
    stop?: boolean;
    cmd: EncodedCommand;
    invokes: [string, any[]][];
    optimistic: Partial<TDValve>;
    error?: RegExp;
}

const CASES: CommandCase[] = [
    { title: "open", cmd: { mqtt: [["command", "OPEN"]], ws: ["open"] }, invokes: [["open", []]], optimistic: { state: "open" } },
    { title: "close", cmd: { mqtt: [["command", "CLOSE"]], ws: ["close"] }, invokes: [["close", []]], optimistic: { state: "closed" } },
    {
        title: "stop", stop: true, cmd: { mqtt: [["command", "STOP"]], ws: ["stop"] },
        invokes: [["stop", []]], optimistic: {},
    },
    {
        // HA sends payload_stop to the command topic also when it sends positions there
        title: "stop with reports_position", options: POS, stop: true, cmd: { mqtt: [["command", "STOP"]], ws: ["stop"] },
        invokes: [["stop", []]], optimistic: {},
    },
    {
        // HA turns open/close into set_position(100/0) when the valve reports a position
        title: "open becomes set_position 100", options: POS,
        cmd: { mqtt: [["command", "100"]], ws: ["set_position", { position: 100 }] },
        invokes: [["set_position", [100]]], optimistic: { state: "open", position: 100 },
    },
    {
        title: "set position 0 closes", options: POS,
        cmd: { mqtt: [["command", "0"]], ws: ["set_position", { position: 0 }] },
        invokes: [["set_position", [0]]], optimistic: { state: "closed", position: 0 },
    },
    {
        title: "set position", options: POS,
        cmd: { mqtt: [["command", "42"]], ws: ["set_position", { position: 42 }] },
        invokes: [["set_position", [42]]], optimistic: { state: "open", position: 42 },
    },
    {
        title: "refuses a position outside 0..100", options: POS,
        cmd: { mqtt: [["command", "200"]], ws: ["set_position", { position: 200 }] },
        invokes: [], optimistic: { position: undefined }, error: /position must be in 0\.\.100/,
    },
    {
        title: "refuses set_position without reports_position",
        cmd: { mqtt: [], ws: ["set_position", { position: 30 }] },
        invokes: [], optimistic: {}, error: /not enabled/,
    },
];

describe.each(Object.entries(ENTITY_ENCODINGS))("TDValve commands over %s", (_name, connect) => {
    it.each(CASES)("$title", async ({ options, stop, cmd, invokes, optimistic, error }) => {
        const make = () => new TDValve("uuid:ent1", options);
        const handled = make();
        const calls = recordHandlers(handled, stop ? SERVICES : SERVICES.filter(s => s != "stop"));
        const errors = await (await connect(handled))(cmd);
        expect(calls).toEqual(invokes);
        // MQTT drops commands HA couldn't have sent for this config (no payload for them), so only websocket reports
        if (error && _name == "websocket") expect(errors).toEqual([expect.stringMatching(error)]);
        else if (!error) expect(errors).toEqual([]);

        const optimisticValve = make();
        await (await connect(optimisticValve))(cmd);
        expect(optimisticValve).toMatchObject(optimistic);
    });
});

describe("TDValve state validation", () => {
    it("refuses a state HA doesn't know", () => {
        const v = new TDValve("ent1");
        expect(() => { v.state = "ajar" as any }).toThrow(TypeError);
        v.state = "opening";
        expect(v.state).toBe("opening");
    });

    it("refuses a position outside 0..100 when sent", async () => {
        const v = new TDValve("ent1", POS);
        v.position = 150;
        await expect(wsRegistered(v)).rejects.toThrow(/position/);
    });
});

describe("TDValve websocket encoding", () => {
    it("sends reports_position and open/close for a basic valve", async () => {
        const { subs } = await wsRegistered(new TDValve("ent1", { device_class: "water" }));
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {}, device_class: "water", reports_position: false,
            is_opening: null, is_closing: null, is_closed: null,
            supported_features: ["open", "close"],
        });
    });

    it.each([
        ["open", { is_closed: false, is_opening: false, is_closing: false }],
        ["closed", { is_closed: true, is_opening: false, is_closing: false }],
        ["opening", { is_closed: false, is_opening: true, is_closing: false }],
        ["closing", { is_closed: false, is_opening: false, is_closing: true }],
    ] as const)("maps state %s", async (state, expected) => {
        const valve = new TDValve("ent1");
        valve.state = state;
        const { subs } = await wsRegistered(valve);
        expect(subs[0].msg.ha_properties).toMatchObject(expected);
    });

    it("advertises set_position/stop and sends the position", async () => {
        const valve = new TDValve("ent1", POS);
        valve.on_stop = () => { };
        valve.state = "open";
        valve.position = 60;
        const { subs, requests } = await wsRegistered(valve);
        expect(subs[0].msg.ha_properties).toMatchObject({
            reports_position: true, supported_features: ["open", "close", "stop", "set_position"],
            current_valve_position: 60, is_closed: false,
        });
        valve.position = 0;
        await flush();
        expect(requests.pop().ha_properties).toMatchObject({ current_valve_position: 0, is_closed: true });
    });

    it("reports an unset position as null", async () => {
        const { subs } = await wsRegistered(new TDValve("ent1", POS));
        expect(subs[0].msg.ha_properties).toMatchObject({ current_valve_position: null, is_closed: null });
    });

    it("sends the state of a decorated accessor, not this.state", async () => {
        const valve = new TDValve("ent1");
        (valve as any).getState = () => "closing";
        const { subs } = await wsRegistered(valve);
        expect(subs[0].msg.ha_properties).toMatchObject({ is_closing: true, is_closed: false });
    });
});

describe("TDValve MQTT encoding", () => {
    it("discovers a basic valve without value_template position fields", async () => {
        const { dd, subscriptions } = await discovered(new TDValve("uuid:ent1", { device_class: "gas" }));
        expect(dd).toMatchObject({ command_topic: `${BASE}/cmd`, state_topic: `${BASE}/stat`, device_class: "gas", reports_position: false });
        expect(dd.value_template).toBeUndefined();
        expect(dd.payload_stop).toBeUndefined();
        expect(dd.payload_open).toBeUndefined();
        expect(Object.keys(subscriptions)).toEqual([`${BASE}/cmd`]);
    });

    it("enables HA's stop only with an on_stop handler", async () => {
        const v = new TDValve("uuid:ent1");
        v.on_stop = () => { };
        expect((await discovered(v)).dd.payload_stop).toBe("STOP");
    });

    it("never sends payload_open/close/state_* when reporting a position (HA refuses them)", async () => {
        const { dd } = await discovered(new TDValve("uuid:ent1", POS));
        expect(dd.reports_position).toBe(true);
        for (const k of ["payload_open", "payload_close", "state_open", "state_closed", "value_template"]) expect(dd[k]).toBeUndefined();
    });

    it("publishes state as text, 'None' when unknown", async () => {
        const v = new TDValve("uuid:ent1");
        const { published } = await discovered(v);
        expect(lastState(published).state).toBe("None");
        v.state = "opening";
        expect(lastState(published).state).toBe("opening");
    });

    it("publishes the position field with the state, 'None' while unset", async () => {
        const v = new TDValve("uuid:ent1", POS);
        const { published } = await discovered(v);
        v.state = "open";
        expect(lastState(published)).toMatchObject({ state: "None", position: "None" });
        v.position = 40;
        expect(lastState(published)).toMatchObject({ state: "open", position: 40 });
        v.state = "closing";
        expect(lastState(published)).toMatchObject({ state: "closing", position: 40 });
    });

    it("publishes the state a position implies when state is unset or open/closed (HA's None would clear the position)", async () => {
        const v = new TDValve("uuid:ent1", POS);
        const { published } = await discovered(v);
        v.position = 0;
        expect(lastState(published)).toMatchObject({ state: "closed", position: 0 });
        v.state = "open";
        expect(lastState(published)).toMatchObject({ state: "closed", position: 0 });
        v.position = 30;
        expect(lastState(published)).toMatchObject({ state: "open", position: 30 });
    });

    it("publishes the state of a decorated accessor", async () => {
        const v = new TDValve("uuid:ent1");
        (v as any).getState = () => "closed";
        const { published } = await discovered(v);
        expect(lastState(published).state).toBe("closed");
    });

    it("ignores unknown payloads", async () => {
        const v = new TDValve("uuid:ent1");
        const { send, published } = await discovered(v);
        v.on_open = vi.fn();
        send("command", "bogus");
        expect(v.on_open).not.toHaveBeenCalled();
    });
});
