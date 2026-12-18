import { BASE, ENTITY_ENCODINGS, EncodedCommand, discovered, flush, lastState, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { FanOptions, TDFan } from "./fan";

const SERVICES = ["turn_on", "turn_off", "set_percentage", "set_preset_mode", "set_oscillating", "set_direction"] as const;
const ALL: FanOptions = { percentage: true, preset_modes: ["auto", "eco"], oscillation: true, direction: true };

interface CommandCase {
    title: string;
    options?: FanOptions;
    cmd: EncodedCommand;
    /** The handler calls the command must become, in order */
    invokes: [string, any[]][];
    /** Fields after the command without handlers (optimistic updates) */
    optimistic: Partial<TDFan>;
    error?: RegExp;
}

const CASES: CommandCase[] = [
    {
        title: "turn on", cmd: { mqtt: [["command", "ON"]], ws: ["turn_on"] },
        invokes: [["turn_on", []]], optimistic: { state: true },
    },
    {
        title: "turn off", cmd: { mqtt: [["command", "OFF"]], ws: ["turn_off"] },
        invokes: [["turn_off", []]], optimistic: { state: false },
    },
    {
        // HA's MQTT fan sends ON, then the speed, then the preset
        title: "turn on with speed and preset",
        cmd: { mqtt: [["command", "ON"], ["percentage_command", "50"], ["preset_mode_command", "eco"]], ws: ["turn_on", { percentage: 50, preset_mode: "eco" }] },
        invokes: [["turn_on", []], ["set_percentage", [50]], ["set_preset_mode", ["eco"]]],
        optimistic: { state: true, percentage: 50, preset_mode: "eco" },
    },
    {
        title: "set percentage", cmd: { mqtt: [["percentage_command", "40"]], ws: ["set_percentage", { percentage: 40 }] },
        invokes: [["set_percentage", [40]]], optimistic: { state: true, percentage: 40 },
    },
    {
        title: "set percentage 0 turns off", cmd: { mqtt: [["percentage_command", "0"]], ws: ["set_percentage", { percentage: 0 }] },
        invokes: [["set_percentage", [0]]], optimistic: { state: false, percentage: 0 },
    },
    {
        // `percentage` counts speed steps when a speed range is set; HA scales 50 % to step 3 of 1..6
        title: "set percentage within a speed range",
        options: { percentage: true, speed_range_min: 1, speed_range_max: 6 },
        cmd: { mqtt: [["percentage_command", "3"]], ws: ["set_percentage", { percentage: 50 }] },
        invokes: [["set_percentage", [3]]], optimistic: { state: true, percentage: 3 },
    },
    {
        title: "set preset mode", cmd: { mqtt: [["preset_mode_command", "eco"]], ws: ["set_preset_mode", { preset_mode: "eco" }] },
        invokes: [["set_preset_mode", ["eco"]]], optimistic: { preset_mode: "eco" },
    },
    {
        title: "refuses a preset mode not in preset_modes",
        cmd: { mqtt: [["preset_mode_command", "turbo"]], ws: ["set_preset_mode", { preset_mode: "turbo" }] },
        invokes: [], optimistic: { preset_mode: undefined }, error: /'turbo' is not one of the fan's preset modes/,
    },
    {
        title: "oscillate", cmd: { mqtt: [["oscillation_command", "oscillate_on"]], ws: ["set_oscillating", { oscillating: true }] },
        invokes: [["set_oscillating", [true]]], optimistic: { oscillating: true },
    },
    {
        title: "set direction", cmd: { mqtt: [["direction_command", "reverse"]], ws: ["set_direction", { direction: "reverse" }] },
        invokes: [["set_direction", ["reverse"]]], optimistic: { direction: "reverse" },
    },
];

describe.each(Object.entries(ENTITY_ENCODINGS))("TDFan commands over %s", (_name, connect) => {
    it.each(CASES)("$title", async ({ options, cmd, invokes, optimistic, error }) => {
        const handled = new TDFan("uuid:ent1", options ?? ALL);
        const calls = recordHandlers(handled, SERVICES);
        const errors = await (await connect(handled))(cmd);
        expect(calls).toEqual(invokes);
        expect(errors).toEqual(error ? [expect.stringMatching(error)] : []);

        const optimisticFan = new TDFan("uuid:ent1", options ?? ALL);
        await (await connect(optimisticFan))(cmd);
        expect(optimisticFan).toMatchObject(optimistic);
    });
});

describe("TDFan service validation", () => {
    it.each([
        ["set_percentage", [40], /percentage/],
        ["set_preset_mode", ["eco"], /preset modes/],
        ["set_oscillating", [true], /oscillation/],
        ["set_direction", ["forward"], /direction/],
    ] as const)("refuses %s when its option is off", async (service, args, msg) => {
        const fan = new TDFan("uuid:ent1");
        fan[`on_${service}`] = vi.fn();
        await expect(fan.invoke(service, args as any)).rejects.toThrow(msg);
        expect(fan[`on_${service}`]).not.toHaveBeenCalled();
    });

    it("refuses percentages outside the speed range and bad directions", async () => {
        const fan = new TDFan("uuid:ent1", { ...ALL, speed_range_min: 1, speed_range_max: 6 });
        await expect(fan.invoke("set_percentage", [7])).rejects.toThrow(/0\.\.6/);
        await expect(fan.invoke("set_percentage", [2.5])).rejects.toThrow(/0\.\.6/);
        await expect(fan.invoke("set_direction", ["sideways" as any])).rejects.toThrow(/sideways/);
        await fan.invoke("set_percentage", [0]);
        expect(fan.state).toBe(false);
    });
});

describe("TDFan websocket encoding", () => {
    it("sends only on/off for a basic fan", async () => {
        const { subs } = await wsRegistered(new TDFan("ent1"));
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {},
            is_on: null,
            supported_features: ["turn_on", "turn_off"],
        });
    });

    it("derives supported_features and properties from options", async () => {
        const fan = new TDFan("ent1", ALL);
        fan.state = true;
        fan.percentage = 40;
        fan.preset_mode = "eco";
        fan.oscillating = false;
        fan.direction = "forward";
        const { subs } = await wsRegistered(fan);
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {},
            is_on: true,
            supported_features: ["turn_on", "turn_off", "set_speed", "preset_mode", "oscillate", "direction"],
            percentage: 40, speed_count: 100,
            preset_mode: "eco", preset_modes: ["auto", "eco"],
            oscillating: false,
            current_direction: "forward",
        });
    });

    it("reports unset fields as null", async () => {
        const { subs } = await wsRegistered(new TDFan("ent1", ALL));
        expect(subs[0].msg.ha_properties).toMatchObject({ percentage: null, preset_mode: null, oscillating: null, current_direction: null });
    });

    it("scales speed steps to HA's percentage", async () => {
        const fan = new TDFan("ent1", { percentage: true, speed_range_min: 1, speed_range_max: 6 });
        fan.percentage = 3;
        const { requests, subs } = await wsRegistered(fan);
        expect(subs[0].msg.ha_properties).toMatchObject({ percentage: 50, speed_count: 6 });
        fan.percentage = 0;
        await flush();
        expect(requests.pop().ha_properties).toMatchObject({ percentage: 0 });
    });
});

describe("TDFan MQTT encoding", () => {
    it("discovers a basic on/off fan", async () => {
        const { dd, subscriptions } = await discovered(new TDFan("uuid:ent1"));
        expect(dd).toMatchObject({
            command_topic: `${BASE}/cmd`,
            state_topic: `${BASE}/stat`,
            state_value_template: "{{ value_json.state }}",
        });
        for (const k of ["percentage", "preset_mode", "oscillation", "direction"]) {
            expect(Object.keys(dd).filter(d => d.startsWith(k))).toEqual([]);
        }
        expect(Object.keys(subscriptions)).toEqual([`${BASE}/cmd`]);
    });

    it("routes ON/OFF to handlers, else applies optimistically", async () => {
        const e = new TDFan("uuid:ent1");
        const { send, published } = await discovered(e);
        send("command", "ON");
        expect(lastState(published)).toMatchObject({ state: "ON" });
        send("command", "OFF");
        expect(lastState(published)).toMatchObject({ state: "OFF" });
        e.on_turn_on = vi.fn(); e.on_turn_off = vi.fn();
        send("command", "ON");
        send("command", "OFF");
        send("command", "bogus");
        expect(e.on_turn_on).toHaveBeenCalledTimes(1);
        expect(e.on_turn_off).toHaveBeenCalledTimes(1);
        expect(e.state).toBe(false);
    });

    describe("percentage", () => {
        it("discovers topics and range", async () => {
            const { dd, subscriptions } = await discovered(new TDFan("uuid:ent1", { percentage: true, speed_range_min: 1, speed_range_max: 6 }));
            expect(dd).toMatchObject({
                percentage_command_topic: `${BASE}/cmd/percentage_command`,
                percentage_state_topic: `${BASE}/stat`,
                percentage_value_template: "{{ value_json.percentage }}",
                speed_range_min: 1, speed_range_max: 6,
            });
            expect(Object.keys(subscriptions).sort()).toEqual([`${BASE}/cmd`, `${BASE}/cmd/percentage_command`]);
        });

        it("routes to handler as number, else optimistic (0 turns off, >0 turns on)", async () => {
            const e = new TDFan("uuid:ent1", { percentage: true });
            const { send, published } = await discovered(e);
            send("percentage_command", "40");
            expect(lastState(published)).toMatchObject({ state: "ON", percentage: 40 });
            send("percentage_command", "0");
            expect(lastState(published)).toMatchObject({ state: "OFF", percentage: 0 });
            e.on_set_percentage = vi.fn();
            send("percentage_command", "75");
            send("percentage_command", "x");
            expect(e.on_set_percentage).toHaveBeenCalledTimes(1);
            expect(e.on_set_percentage).toHaveBeenCalledWith(75);
            expect(e.percentage).toBe(0);
        });
    });

    describe("preset modes", () => {
        it("discovers topics and modes", async () => {
            const { dd } = await discovered(new TDFan("uuid:ent1", { preset_modes: ["auto", "eco"] }));
            expect(dd).toMatchObject({
                preset_modes: ["auto", "eco"],
                preset_mode_command_topic: `${BASE}/cmd/preset_mode_command`,
                preset_mode_state_topic: `${BASE}/stat`,
                preset_mode_value_template: "{{ value_json.preset_mode }}",
            });
        });

        it("publishes the mode and routes commands to the handler", async () => {
            const e = new TDFan("uuid:ent1", { preset_modes: ["auto", "eco"] });
            const { send, published } = await discovered(e);
            send("preset_mode_command", "eco");
            expect(lastState(published)).toMatchObject({ preset_mode: "eco" });
            e.on_set_preset_mode = vi.fn();
            send("preset_mode_command", "auto");
            expect(e.on_set_preset_mode).toHaveBeenCalledWith("auto");
            expect(e.preset_mode).toBe("eco");
        });
    });

    describe("oscillation", () => {
        it("discovers topics with state mapped to payloads", async () => {
            const { dd } = await discovered(new TDFan("uuid:ent1", { oscillation: true }));
            expect(dd).toMatchObject({
                oscillation_command_topic: `${BASE}/cmd/oscillation_command`,
                oscillation_state_topic: `${BASE}/stat`,
                oscillation_value_template: "{{ 'oscillate_on' if value_json.oscillating else 'oscillate_off' }}",
            });
        });

        it("handles oscillate_on/off", async () => {
            const e = new TDFan("uuid:ent1", { oscillation: true });
            const { send, published } = await discovered(e);
            send("oscillation_command", "oscillate_on");
            expect(lastState(published)).toMatchObject({ oscillating: true });
            send("oscillation_command", "oscillate_off");
            expect(lastState(published)).toMatchObject({ oscillating: false });
            e.on_set_oscillating = vi.fn();
            send("oscillation_command", "oscillate_on");
            send("oscillation_command", "bogus");
            expect(e.on_set_oscillating).toHaveBeenCalledTimes(1);
            expect(e.on_set_oscillating).toHaveBeenCalledWith(true);
        });
    });

    describe("direction", () => {
        it("discovers topics", async () => {
            const { dd } = await discovered(new TDFan("uuid:ent1", { direction: true }));
            expect(dd).toMatchObject({
                direction_command_topic: `${BASE}/cmd/direction_command`,
                direction_state_topic: `${BASE}/stat`,
                direction_value_template: "{{ value_json.direction }}",
            });
        });

        it("publishes the direction and routes commands to the handler", async () => {
            const e = new TDFan("uuid:ent1", { direction: true });
            const { send, published } = await discovered(e);
            send("direction_command", "reverse");
            expect(lastState(published)).toMatchObject({ direction: "reverse" });
            e.on_set_direction = vi.fn();
            send("direction_command", "forward");
            expect(e.on_set_direction).toHaveBeenCalledWith("forward");
        });
    });
});
