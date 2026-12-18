import { BASE, ENTITY_ENCODINGS, EncodedCommand, discovered, flush, lastState, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { CoverOptions, TDCover } from "./cover";

const SERVICES = ["open", "close", "stop", "set_position", "set_tilt", "stop_tilt"] as const;
const ALL: CoverOptions = { position: true, tilt: true };
// HA's 0-100 % maps onto 10 (closed) .. 110 (open) and -90 .. 90 for tilt (HA's MQTT cover: ranges start one above closed/min)
const RANGES: CoverOptions = { position: true, position_closed: 10, position_open: 110, tilt: true, tilt_min: -90, tilt_max: 90, tilt_closed_value: -90, tilt_opened_value: 0 };

interface CommandCase {
    title: string;
    options?: CoverOptions;
    cmd: EncodedCommand;
    invokes: [string, any[]][];
    optimistic: Partial<TDCover>;
    error?: RegExp;
}

const CASES: CommandCase[] = [
    { title: "open", cmd: { mqtt: [["command", "OPEN"]], ws: ["open"] }, invokes: [["open", []]], optimistic: { state: "open", position: 100 } },
    { title: "close", cmd: { mqtt: [["command", "CLOSE"]], ws: ["close"] }, invokes: [["close", []]], optimistic: { state: "closed", position: 0 } },
    { title: "stop", cmd: { mqtt: [["command", "STOP"]], ws: ["stop"] }, invokes: [["stop", []]], optimistic: { state: "stopped" } },
    {
        title: "set position", cmd: { mqtt: [["set_position", "42"]], ws: ["set_position", { position: 42 }] },
        invokes: [["set_position", [42]]], optimistic: { state: "open", position: 42 },
    },
    {
        title: "set position 0 closes", cmd: { mqtt: [["set_position", "0"]], ws: ["set_position", { position: 0 }] },
        invokes: [["set_position", [0]]], optimistic: { state: "closed", position: 0 },
    },
    {
        title: "set position is scaled to position_closed..position_open", options: RANGES,
        cmd: { mqtt: [["set_position", "60"]], ws: ["set_position", { position: 50 }] },
        invokes: [["set_position", [60]]], optimistic: { state: "open", position: 60 },
    },
    {
        title: "refuses a position outside the range", options: RANGES,
        cmd: { mqtt: [["set_position", "200"]], ws: ["set_position", { position: 200 }] },
        invokes: [], optimistic: { position: undefined }, error: /position must be in 10\.\.110/,
    },
    {
        title: "set tilt", cmd: { mqtt: [["tilt_command", "30"]], ws: ["set_tilt", { tilt_position: 30 }] },
        invokes: [["set_tilt", [30]]], optimistic: { tilt: 30 },
    },
    {
        title: "set tilt is scaled to tilt_min..tilt_max", options: RANGES,
        cmd: { mqtt: [["tilt_command", "0"]], ws: ["set_tilt", { tilt_position: 50 }] },
        invokes: [["set_tilt", [0]]], optimistic: { tilt: 0 },
    },
    {
        // HA's MQTT cover sends the configured tilt values for open/close tilt
        title: "open tilt sends tilt_opened_value", options: RANGES,
        cmd: { mqtt: [["tilt_command", "0"]], ws: ["open_tilt"] },
        invokes: [["set_tilt", [0]]], optimistic: { tilt: 0 },
    },
    {
        title: "close tilt sends tilt_closed_value", options: RANGES,
        cmd: { mqtt: [["tilt_command", "-90"]], ws: ["close_tilt"] },
        invokes: [["set_tilt", [-90]]], optimistic: { tilt: -90 },
    },
    {
        title: "stop tilt", cmd: { mqtt: [["tilt_command", "stop"]], ws: ["stop_tilt"] },
        invokes: [["stop_tilt", []]], optimistic: {},
    },
];

describe.each(Object.entries(ENTITY_ENCODINGS))("TDCover commands over %s", (_name, connect) => {
    it.each(CASES)("$title", async ({ options, cmd, invokes, optimistic, error }) => {
        const handled = new TDCover("uuid:ent1", options ?? ALL);
        const calls = recordHandlers(handled, SERVICES);
        const errors = await (await connect(handled))(cmd);
        expect(calls).toEqual(invokes);
        expect(errors).toEqual(error ? [expect.stringMatching(error)] : []);

        const optimisticCover = new TDCover("uuid:ent1", options ?? ALL);
        await (await connect(optimisticCover))(cmd);
        expect(optimisticCover).toMatchObject(optimistic);
    });
});

describe("TDCover service validation", () => {
    it.each([
        ["set_position", [50]],
        ["set_tilt", [50]],
        ["stop_tilt", []],
    ] as const)("refuses %s when its option is off", async (service, args) => {
        const cover = new TDCover("uuid:ent1");
        cover[`on_${service}`] = vi.fn();
        await expect(cover.invoke(service, args as any)).rejects.toThrow(/not enabled/);
        expect(cover[`on_${service}`]).not.toHaveBeenCalled();
    });
});

describe("TDCover websocket encoding", () => {
    it("sends open/close/stop for a basic cover", async () => {
        const { subs } = await wsRegistered(new TDCover("ent1"));
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {},
            is_opening: null, is_closing: null, is_closed: null,
            supported_features: ["open", "close", "stop"],
        });
    });

    it.each([
        ["open", { is_closed: false, is_opening: false, is_closing: false }],
        ["closed", { is_closed: true, is_opening: false, is_closing: false }],
        ["opening", { is_closed: false, is_opening: true, is_closing: false }],
        ["closing", { is_closed: false, is_opening: false, is_closing: true }],
        ["stopped", { is_closed: false, is_opening: false, is_closing: false }],
    ] as const)("maps state %s", async (state, expected) => {
        const cover = new TDCover("ent1", { device_class: "garage" });
        cover.state = state;
        const { subs } = await wsRegistered(cover);
        expect(subs[0].msg.ha_properties).toMatchObject({ ...expected, device_class: "garage" });
    });

    it("derives features and scales position/tilt to percentages", async () => {
        const cover = new TDCover("ent1", RANGES);
        cover.state = "open";
        cover.position = 60;
        cover.tilt = 0;
        const { subs, requests } = await wsRegistered(cover);
        expect(subs[0].msg.ha_properties).toMatchObject({
            supported_features: ["open", "close", "stop", "set_position", "open_tilt", "close_tilt", "stop_tilt", "set_tilt_position"],
            current_cover_position: 50, current_cover_tilt_position: 50,
        });
        cover.position = 10;
        cover.state = "stopped";
        await flush();
        expect(requests.pop().ha_properties).toMatchObject({ current_cover_position: 0, is_closed: true });
    });

    it("reports unset position and tilt as null", async () => {
        const { subs } = await wsRegistered(new TDCover("ent1", ALL));
        expect(subs[0].msg.ha_properties).toMatchObject({ current_cover_position: null, current_cover_tilt_position: null });
    });
});

describe("TDCover MQTT encoding", () => {
    it("discovers a basic open/close/stop cover", async () => {
        const { dd, subscriptions } = await discovered(new TDCover("uuid:ent1", { device_class: "garage" }));
        expect(dd).toMatchObject({
            command_topic: `${BASE}/cmd`,
            state_topic: `${BASE}/stat`,
            value_template: "{{ value_json.state }}",
            device_class: "garage",
        });
        expect(dd.position_topic).toBeUndefined();
        expect(dd.set_position_topic).toBeUndefined();
        expect(dd.tilt_command_topic).toBeUndefined();
        expect(Object.keys(subscriptions)).toEqual([`${BASE}/cmd`]);
    });

    it("routes OPEN/CLOSE/STOP to handlers", async () => {
        const e = new TDCover("uuid:ent1");
        const { send } = await discovered(e);
        e.on_open = vi.fn(); e.on_close = vi.fn(); e.on_stop = vi.fn();
        send("command", "OPEN");
        send("command", "CLOSE");
        send("command", "STOP");
        send("command", "bogus");
        expect(e.on_open).toHaveBeenCalledTimes(1);
        expect(e.on_close).toHaveBeenCalledTimes(1);
        expect(e.on_stop).toHaveBeenCalledTimes(1);
        expect(e.state).toBeUndefined();
    });

    it("applies commands optimistically when no handler is set", async () => {
        const e = new TDCover("uuid:ent1");
        const { send, published } = await discovered(e);
        send("command", "OPEN");
        expect(lastState(published).state).toBe("open");
        send("command", "CLOSE");
        expect(lastState(published).state).toBe("closed");
        send("command", "STOP");
        expect(lastState(published).state).toBe("stopped");
    });

    describe("with position", () => {
        it("discovers position + set_position topics and range", async () => {
            const { dd, subscriptions } = await discovered(new TDCover("uuid:ent1", { position: true, position_open: 255, position_closed: 5 }));
            expect(dd).toMatchObject({
                position_topic: `${BASE}/stat`,
                position_template: "{{ value_json.position }}",
                set_position_topic: `${BASE}/cmd/set_position`,
                position_open: 255,
                position_closed: 5,
            });
            expect(dd.position).toBeUndefined();
            expect(Object.keys(subscriptions).sort()).toEqual([`${BASE}/cmd`, `${BASE}/cmd/set_position`]);
        });

        it("publishes position as a state field", async () => {
            const e = new TDCover("uuid:ent1", { position: true });
            const { published } = await discovered(e);
            e.setState("open");
            e.position = 40;
            expect(lastState(published)).toMatchObject({ state: "open", position: 40 });
        });

        it("routes set_position to its handler as a number", async () => {
            const e = new TDCover("uuid:ent1", { position: true });
            const { send } = await discovered(e);
            e.on_set_position = vi.fn();
            send("set_position", "42");
            expect(e.on_set_position).toHaveBeenCalledWith(42);
            expect(e.position).toBeUndefined();
        });

        it("applies position commands optimistically", async () => {
            const e = new TDCover("uuid:ent1", { position: true, position_closed: 10 });
            const { send, published } = await discovered(e);
            send("set_position", "42");
            expect(lastState(published)).toMatchObject({ state: "open", position: 42 });
            send("set_position", "10");
            expect(lastState(published)).toMatchObject({ state: "closed", position: 10 });
            send("command", "OPEN");
            expect(lastState(published)).toMatchObject({ state: "open", position: 100 });
        });
    });

    describe("with tilt", () => {
        it("discovers tilt status + command topics and range", async () => {
            const { dd, subscriptions } = await discovered(new TDCover("uuid:ent1", {
                tilt: true, tilt_min: -90, tilt_max: 90, tilt_closed_value: -90, tilt_opened_value: 0,
            }));
            expect(dd).toMatchObject({
                tilt_status_topic: `${BASE}/stat`,
                tilt_status_template: "{{ value_json.tilt }}",
                tilt_command_topic: `${BASE}/cmd/tilt_command`,
                tilt_min: -90, tilt_max: 90, tilt_closed_value: -90, tilt_opened_value: 0,
            });
            expect(dd.position_topic).toBeUndefined();
            expect(Object.keys(subscriptions).sort()).toEqual([`${BASE}/cmd`, `${BASE}/cmd/tilt_command`]);
        });

        it("routes tilt commands to handlers, else applies optimistically", async () => {
            const e = new TDCover("uuid:ent1", { tilt: true });
            const { send, published } = await discovered(e);
            send("tilt_command", "30");
            expect(lastState(published)).toMatchObject({ tilt: 30 });

            e.on_set_tilt = vi.fn();
            e.on_stop_tilt = vi.fn();
            send("tilt_command", "60");
            send("tilt_command", "stop");
            expect(e.on_set_tilt).toHaveBeenCalledWith(60);
            expect(e.on_stop_tilt).toHaveBeenCalledTimes(1);
            expect(e.tilt).toBe(30);
        });
    });
});
