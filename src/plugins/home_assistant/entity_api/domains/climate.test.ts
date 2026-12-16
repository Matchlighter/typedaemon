import { BASE, ENTITY_ENCODINGS, EncodedCommand, discovered, flush, lastState, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { ClimateOptions, TDClimate } from "./climate";

const SERVICES = ["turn_on", "turn_off", "set_mode", "set_target_temperature", "set_target_temperature_range", "set_target_humidity", "set_fan_mode", "set_swing_mode", "set_preset_mode"] as const;
const ALL: ClimateOptions = {
    modes: ["off", "heat", "heat_cool"], min_temp: 10, max_temp: 30, high_low: true, target_humidity: true, min_humidity: 20, max_humidity: 80,
    fan_modes: ["auto", "low"], swing_modes: ["on", "off"], preset_modes: ["eco"],
};

interface CommandCase {
    title: string;
    options?: ClimateOptions;
    cmd: EncodedCommand;
    invokes: [string, any[]][];
    optimistic: Partial<TDClimate>;
    error?: RegExp;
}

const CASES: CommandCase[] = [
    { title: "turn on", cmd: { mqtt: [["power_command", "ON"]], ws: ["turn_on"] }, invokes: [["turn_on", []]], optimistic: { state: undefined } },
    { title: "turn off", cmd: { mqtt: [["power_command", "OFF"]], ws: ["turn_off"] }, invokes: [["turn_off", []]], optimistic: { state: undefined } },
    { title: "set mode", cmd: { mqtt: [["mode_command", "heat"]], ws: ["set_mode", { hvac_mode: "heat" }] }, invokes: [["set_mode", ["heat"]]], optimistic: { state: "heat" } },
    {
        title: "refuses a mode that isn't in modes", cmd: { mqtt: [["mode_command", "cool"]], ws: ["set_mode", { hvac_mode: "cool" }] },
        invokes: [], optimistic: { state: undefined }, error: /'cool' is not one of the HVAC modes/,
    },
    {
        title: "default modes", options: {}, cmd: { mqtt: [["mode_command", "dry"]], ws: ["set_mode", { hvac_mode: "dry" }] },
        invokes: [["set_mode", ["dry"]]], optimistic: { state: "dry" },
    },
    {
        title: "set temperature", cmd: { mqtt: [["temperature_command", "21.5"]], ws: ["set_temperature", { temperature: 21.5 }] },
        invokes: [["set_target_temperature", [21.5]]], optimistic: { target_temperature: 21.5 },
    },
    {
        title: "refuses a temperature outside min/max", cmd: { mqtt: [["temperature_command", "31"]], ws: ["set_temperature", { temperature: 31 }] },
        invokes: [], optimistic: { target_temperature: undefined }, error: /temperature must be in 10\.\.30/,
    },
    {
        title: "set range bounds one at a time",
        cmd: { mqtt: [["temperature_low_command", "18"], ["temperature_high_command", "25"]], ws: ["set_temperature", { target_temp_low: 18, target_temp_high: 25 }] },
        invokes: [["set_target_temperature_range", [{ low: 18 }]], ["set_target_temperature_range", [{ high: 25 }]]],
        optimistic: { target_temperature_low: 18, target_temperature_high: 25 },
    },
    {
        title: "set_temperature with a mode sets the mode first",
        cmd: { mqtt: [["mode_command", "heat"], ["temperature_command", "22"]], ws: ["set_temperature", { temperature: 22, hvac_mode: "heat" }] },
        invokes: [["set_mode", ["heat"]], ["set_target_temperature", [22]]], optimistic: { state: "heat", target_temperature: 22 },
    },
    {
        title: "set_temperature sends temperature, low, high in order",
        cmd: {
            mqtt: [["temperature_command", "22"], ["temperature_low_command", "18"], ["temperature_high_command", "25"]],
            ws: ["set_temperature", { target_temp_high: 25, target_temp_low: 18, temperature: 22 }],
        },
        invokes: [["set_target_temperature", [22]], ["set_target_temperature_range", [{ low: 18 }]], ["set_target_temperature_range", [{ high: 25 }]]],
        optimistic: { target_temperature: 22 },
    },
    {
        title: "set target humidity", cmd: { mqtt: [["target_humidity_command", "45"]], ws: ["set_target_humidity", { humidity: 45 }] },
        invokes: [["set_target_humidity", [45]]], optimistic: { target_humidity: 45 },
    },
    {
        title: "refuses a humidity outside min/max", cmd: { mqtt: [["target_humidity_command", "90"]], ws: ["set_target_humidity", { humidity: 90 }] },
        invokes: [], optimistic: { target_humidity: undefined }, error: /humidity must be in 20\.\.80/,
    },
    { title: "set fan mode", cmd: { mqtt: [["fan_mode_command", "low"]], ws: ["set_fan_mode", { fan_mode: "low" }] }, invokes: [["set_fan_mode", ["low"]]], optimistic: { fan_mode: "low" } },
    {
        title: "refuses an unknown fan mode", cmd: { mqtt: [["fan_mode_command", "turbo"]], ws: ["set_fan_mode", { fan_mode: "turbo" }] },
        invokes: [], optimistic: { fan_mode: undefined }, error: /'turbo' is not one of the fan modes/,
    },
    { title: "set swing mode", cmd: { mqtt: [["swing_mode_command", "on"]], ws: ["set_swing_mode", { swing_mode: "on" }] }, invokes: [["set_swing_mode", ["on"]]], optimistic: { swing_mode: "on" } },
    { title: "set preset mode", cmd: { mqtt: [["preset_mode_command", "eco"]], ws: ["set_preset_mode", { preset_mode: "eco" }] }, invokes: [["set_preset_mode", ["eco"]]], optimistic: { preset_mode: "eco" } },
    {
        title: "refuses an unknown preset mode", cmd: { mqtt: [["preset_mode_command", "away"]], ws: ["set_preset_mode", { preset_mode: "away" }] },
        invokes: [], optimistic: { preset_mode: undefined }, error: /'away' is not one of the preset modes/,
    },
];

describe.each(Object.entries(ENTITY_ENCODINGS))("TDClimate commands over %s", (_name, connect) => {
    it.each(CASES)("$title", async ({ options, cmd, invokes, optimistic, error }) => {
        const handled = new TDClimate("uuid:ent1", options ?? ALL);
        const calls = recordHandlers(handled, SERVICES);
        const errors = await (await connect(handled))(cmd);
        expect(calls).toEqual(invokes);
        expect(errors).toEqual(error ? [expect.stringMatching(error)] : []);

        const optimisticClimate = new TDClimate("uuid:ent1", options ?? ALL);
        await (await connect(optimisticClimate))(cmd);
        expect(optimisticClimate).toMatchObject(optimistic);
    });
});

describe("TDClimate service validation", () => {
    it.each([
        ["set_target_temperature_range", [{ high: 20 }]],
        ["set_target_humidity", [50]],
        ["set_fan_mode", ["auto"]],
        ["set_swing_mode", ["on"]],
        ["set_preset_mode", ["eco"]],
    ] as const)("refuses %s when its option is off", async (service, args) => {
        const climate = new TDClimate("uuid:ent1");
        climate[`on_${service}`] = vi.fn();
        await expect(climate.invoke(service, args as any)).rejects.toThrow();
        expect(climate[`on_${service}`]).not.toHaveBeenCalled();
    });
});

describe("TDClimate websocket encoding", () => {
    it("sends a minimal climate", async () => {
        const { subs } = await wsRegistered(new TDClimate("ent1"));
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {},
            hvac_mode: null, hvac_modes: ["auto", "off", "cool", "heat", "dry", "fan_only"],
            target_temperature: null, target_temperature_step: 1,
            supported_features: ["target_temperature", "turn_on", "turn_off"],
        });
    });

    it("derives features and properties from options and state", async () => {
        const climate = new TDClimate("ent1", {
            ...ALL, temperature_unit: "F", precision: 0.5, temp_step: 0.5, current_temperature: true, current_humidity: true, action: true,
        });
        climate.state = "heat";
        climate.target_temperature = 21;
        climate.action = "heating";
        const { subs, requests } = await wsRegistered(climate);
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {},
            temperature_unit: "F", min_temp: 10, max_temp: 30, precision: 0.5, target_temperature_step: 0.5,
            hvac_mode: "heat", hvac_modes: ["off", "heat", "heat_cool"], hvac_action: "heating",
            target_temperature: 21, target_temperature_high: null, target_temperature_low: null,
            current_temperature: null, current_humidity: null,
            target_humidity: null, min_humidity: 20, max_humidity: 80,
            fan_modes: ["auto", "low"], fan_mode: null, swing_modes: ["on", "off"], swing_mode: null, preset_modes: ["eco"], preset_mode: null,
            supported_features: ["target_temperature", "turn_on", "turn_off", "target_temperature_range", "target_humidity", "fan_mode", "swing_mode", "preset_mode"],
        });
        climate.state = "off";
        climate.current_temperature = 19.5;
        await flush();
        expect(requests.pop().ha_properties).toMatchObject({ hvac_mode: "off", current_temperature: 19.5 });
    });

    it("refuses services HA has but TypeDaemon doesn't", async () => {
        const climate = new TDClimate("ent1");
        const errors = await (await ENTITY_ENCODINGS.websocket(climate))({ mqtt: [], ws: ["set_swing_horizontal_mode", { swing_horizontal_mode: "on" }] });
        expect(errors).toEqual([expect.stringMatching(/does not support service/)]);
    });
});

describe("TDClimate MQTT encoding", () => {
    it("discovers minimal: mode, power and temperature topics only", async () => {
        const { dd, subscriptions } = await discovered(new TDClimate("uuid:ent1"));
        expect(dd).toMatchObject({
            mode_command_topic: `${BASE}/cmd/mode_command`,
            mode_state_topic: `${BASE}/stat`,
            mode_state_template: "{{ value_json.state }}",
            power_command_topic: `${BASE}/cmd/power_command`,
            temperature_command_topic: `${BASE}/cmd/temperature_command`,
            temperature_state_topic: `${BASE}/stat`,
            temperature_state_template: "{{ value_json.temperature }}",
        });
        for (const k of ["command_topic", "state_topic", "value_template", "temperature_high_command_topic", "fan_mode_command_topic", "swing_mode_command_topic", "preset_mode_command_topic", "action_topic", "current_temperature_topic", "current_humidity_topic", "target_humidity_command_topic"]) {
            expect(dd[k]).toBeUndefined();
        }
        expect(Object.keys(subscriptions).sort()).toEqual(["mode_command", "power_command", "temperature_command"].map(k => `${BASE}/cmd/${k}`));
    });

    it("passes through scalar options", async () => {
        const { dd } = await discovered(new TDClimate("uuid:ent1", { modes: ["off", "heat"], min_temp: 10, max_temp: 30, precision: 0.5, temp_step: 0.5, temperature_unit: "C", payload_on: "1", payload_off: "0" }));
        expect(dd).toMatchObject({ modes: ["off", "heat"], min_temp: 10, max_temp: 30, precision: 0.5, temp_step: 0.5, temperature_unit: "C", payload_on: "1", payload_off: "0" });
    });

    it("optional features add topics, templates, lists and subscriptions", async () => {
        const { dd, subscriptions } = await discovered(new TDClimate("uuid:ent1", {
            high_low: true, current_temperature: true, current_humidity: true, target_humidity: true, min_humidity: 20, max_humidity: 80,
            fan_modes: ["auto", "low"], swing_modes: ["on", "off"], preset_modes: ["eco"], action: true,
        }));
        expect(dd).toMatchObject({
            temperature_high_command_topic: `${BASE}/cmd/temperature_high_command`,
            temperature_high_state_topic: `${BASE}/stat`,
            temperature_high_state_template: "{{ value_json.temperature_high }}",
            temperature_low_command_topic: `${BASE}/cmd/temperature_low_command`,
            temperature_low_state_template: "{{ value_json.temperature_low }}",
            current_temperature_topic: `${BASE}/stat`,
            current_temperature_template: "{{ value_json.current_temperature }}",
            current_humidity_topic: `${BASE}/stat`,
            current_humidity_template: "{{ value_json.current_humidity }}",
            target_humidity_command_topic: `${BASE}/cmd/target_humidity_command`,
            target_humidity_state_template: "{{ value_json.target_humidity }}",
            min_humidity: 20, max_humidity: 80,
            fan_modes: ["auto", "low"],
            fan_mode_command_topic: `${BASE}/cmd/fan_mode_command`,
            fan_mode_state_template: "{{ value_json.fan_mode }}",
            swing_modes: ["on", "off"],
            swing_mode_command_topic: `${BASE}/cmd/swing_mode_command`,
            swing_mode_state_template: "{{ value_json.swing_mode }}",
            preset_modes: ["eco"],
            preset_mode_command_topic: `${BASE}/cmd/preset_mode_command`,
            preset_mode_state_topic: `${BASE}/stat`,
            preset_mode_value_template: "{{ value_json.preset_mode }}",
            action_topic: `${BASE}/stat`,
            action_template: "{{ value_json.action }}",
        });
        expect(Object.keys(subscriptions).length).toBe(9);
    });

    it("min/max_humidity only emitted with target_humidity", async () => {
        const { dd } = await discovered(new TDClimate("uuid:ent1", { min_humidity: 20 }));
        expect(dd.min_humidity).toBeUndefined();
    });

    it("mode: validates against modes, handler else optimistic", async () => {
        const e = new TDClimate("uuid:ent1", { modes: ["off", "heat"] });
        const { send, published } = await discovered(e);
        send("mode_command", "cool");
        expect(e.state).toBeUndefined();
        send("mode_command", "heat");
        expect(lastState(published)).toMatchObject({ state: "heat" });
        e.on_set_mode = vi.fn();
        send("mode_command", "off");
        expect(e.on_set_mode).toHaveBeenCalledWith("off");
        expect(e.state).toBe("heat");
    });

    it("power: payloads route to handlers, never optimistic", async () => {
        const e = new TDClimate("uuid:ent1", { payload_on: "1" });
        const { send } = await discovered(e);
        e.on_turn_on = vi.fn(); e.on_turn_off = vi.fn();
        send("power_command", "ON");
        expect(e.on_turn_on).not.toHaveBeenCalled();
        send("power_command", "1");
        send("power_command", "OFF");
        expect(e.on_turn_on).toHaveBeenCalledTimes(1);
        expect(e.on_turn_off).toHaveBeenCalledTimes(1);
        expect(e.state).toBeUndefined();
    });

    it("temperatures: parse, range-check, handler else optimistic", async () => {
        const e = new TDClimate("uuid:ent1", { high_low: true, min_temp: 10, max_temp: 30 });
        const { send, published } = await discovered(e);
        send("temperature_command", "abc");
        send("temperature_command", "31");
        expect(e.target_temperature).toBeUndefined();
        send("temperature_command", "21.5");
        send("temperature_high_command", "25");
        send("temperature_low_command", "18");
        expect(lastState(published)).toMatchObject({ temperature: 21.5, temperature_high: 25, temperature_low: 18 });
        e.on_set_target_temperature = vi.fn(); e.on_set_target_temperature_range = vi.fn();
        send("temperature_command", "22");
        expect(e.on_set_target_temperature).toHaveBeenCalledWith(22);
        send("temperature_high_command", "26");
        expect(e.on_set_target_temperature_range).toHaveBeenCalledWith({ high: 26 });
        send("temperature_low_command", "19");
        expect(e.on_set_target_temperature_range).toHaveBeenCalledWith({ low: 19 });
        expect(e.target_temperature).toBe(21.5);
        expect(e.target_temperature_high).toBe(25);
    });

    it("target humidity: range-checked, handler else optimistic", async () => {
        const e = new TDClimate("uuid:ent1", { target_humidity: true });
        const { send, published } = await discovered(e);
        send("target_humidity_command", "20");
        expect(e.target_humidity).toBeUndefined();
        send("target_humidity_command", "100");
        expect(e.target_humidity).toBeUndefined();
        send("target_humidity_command", "45");
        expect(lastState(published)).toMatchObject({ target_humidity: 45 });
        e.on_set_target_humidity = vi.fn();
        send("target_humidity_command", "50");
        expect(e.on_set_target_humidity).toHaveBeenCalledWith(50);
    });

    it("fan/swing/preset: validated, handler else optimistic", async () => {
        const e = new TDClimate("uuid:ent1", { fan_modes: ["auto", "low"], swing_modes: ["on"], preset_modes: ["eco"] });
        const { send, published } = await discovered(e);
        send("fan_mode_command", "high"); send("swing_mode_command", "off"); send("preset_mode_command", "away");
        expect([e.fan_mode, e.swing_mode, e.preset_mode]).toEqual([undefined, undefined, undefined]);
        send("fan_mode_command", "low"); send("swing_mode_command", "on"); send("preset_mode_command", "eco");
        expect(lastState(published)).toMatchObject({ fan_mode: "low", swing_mode: "on", preset_mode: "eco" });
        e.on_set_fan_mode = vi.fn(); e.on_set_swing_mode = vi.fn(); e.on_set_preset_mode = vi.fn();
        send("fan_mode_command", "auto"); send("swing_mode_command", "on"); send("preset_mode_command", "eco");
        expect(e.on_set_fan_mode).toHaveBeenCalledWith("auto");
        expect(e.on_set_swing_mode).toHaveBeenCalledWith("on");
        expect(e.on_set_preset_mode).toHaveBeenCalledWith("eco");
        expect(e.fan_mode).toBe("low");
    });

    it("publishes current temp/humidity/action only when enabled", async () => {
        const e = new TDClimate("uuid:ent1", { current_temperature: true, action: true });
        const { published } = await discovered(e);
        e.current_temperature = 20; e.action = "heating"; e.current_humidity = 40;
        const s = lastState(published);
        expect(s).toMatchObject({ current_temperature: 20, action: "heating" });
        expect(s.current_humidity).toBeUndefined();
    });
});
