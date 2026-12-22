import { BASE, ENTITY_ENCODINGS, EncodedCommand, discovered, flush, lastState, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { TDWaterHeater, WaterHeaterOptions } from "./water_heater";

const SERVICES = ["turn_on", "turn_off", "set_mode", "set_target_temperature"] as const;
const ALL: WaterHeaterOptions = { modes: ["off", "eco"], min_temp: 40, max_temp: 70 };

interface CommandCase {
    title: string;
    options?: WaterHeaterOptions;
    cmd: EncodedCommand;
    invokes: [string, any[]][];
    optimistic: Partial<TDWaterHeater>;
    error?: RegExp;
}

const CASES: CommandCase[] = [
    // Power is never optimistic: HA has no power state
    { title: "turn on", cmd: { mqtt: [["power_command", "ON"]], ws: ["turn_on"] }, invokes: [["turn_on", []]], optimistic: { state: undefined } },
    { title: "turn off", cmd: { mqtt: [["power_command", "OFF"]], ws: ["turn_off"] }, invokes: [["turn_off", []]], optimistic: { state: undefined } },
    { title: "set mode", cmd: { mqtt: [["mode_command", "eco"]], ws: ["set_mode", { operation_mode: "eco" }] }, invokes: [["set_mode", ["eco"]]], optimistic: { state: "eco" } },
    {
        title: "default modes", options: {}, cmd: { mqtt: [["mode_command", "heat_pump"]], ws: ["set_mode", { operation_mode: "heat_pump" }] },
        invokes: [["set_mode", ["heat_pump"]]], optimistic: { state: "heat_pump" },
    },
    {
        title: "refuses an unknown mode", cmd: { mqtt: [["mode_command", "gas"]], ws: ["set_mode", { operation_mode: "gas" }] },
        invokes: [], optimistic: { state: undefined }, error: /'gas' is not one of the modes/,
    },
    {
        title: "set temperature", cmd: { mqtt: [["temperature_command", "55.5"]], ws: ["set_temperature", { temperature: 55.5 }] },
        invokes: [["set_target_temperature", [55.5]]], optimistic: { target_temperature: 55.5 },
    },
    {
        title: "refuses a temperature outside min/max", cmd: { mqtt: [["temperature_command", "80"]], ws: ["set_temperature", { temperature: 80 }] },
        invokes: [], optimistic: { target_temperature: undefined }, error: /temperature must be in 40\.\.70/,
    },
    {
        title: "set_temperature with a mode sets the mode first",
        cmd: { mqtt: [["mode_command", "eco"], ["temperature_command", "50"]], ws: ["set_temperature", { temperature: 50, operation_mode: "eco" }] },
        invokes: [["set_mode", ["eco"]], ["set_target_temperature", [50]]], optimistic: { state: "eco", target_temperature: 50 },
    },
    {
        title: "set_temperature with only a mode leaves the temperature alone",
        cmd: { mqtt: [["mode_command", "eco"]], ws: ["set_temperature", { operation_mode: "eco" }] },
        invokes: [["set_mode", ["eco"]]], optimistic: { state: "eco", target_temperature: undefined },
    },
];

describe.each(Object.entries(ENTITY_ENCODINGS))("TDWaterHeater commands over %s", (_name, connect) => {
    it.each(CASES)("$title", async ({ options, cmd, invokes, optimistic, error }) => {
        const handled = new TDWaterHeater("uuid:ent1", options ?? ALL);
        const calls = recordHandlers(handled, SERVICES);
        const errors = await (await connect(handled))(cmd);
        expect(calls).toEqual(invokes);
        expect(errors).toEqual(error ? [expect.stringMatching(error)] : []);

        const optimisticEntity = new TDWaterHeater("uuid:ent1", options ?? ALL);
        await (await connect(optimisticEntity))(cmd);
        expect(optimisticEntity).toMatchObject(optimistic);
    });
});

describe("TDWaterHeater websocket encoding", () => {
    it("sends a minimal water heater", async () => {
        const { subs } = await wsRegistered(new TDWaterHeater("ent1"));
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {},
            current_operation: null, target_temperature: null,
            operation_list: ["off", "eco", "electric", "gas", "heat_pump", "high_demand", "performance"],
            supported_features: ["target_temperature", "operation_mode", "on_off"],
        });
    });

    it("sends options and state", async () => {
        const e = new TDWaterHeater("ent1", { ...ALL, temperature_unit: "F", precision: 0.5, current_temperature: true });
        e.state = "eco";
        e.target_temperature = 55;
        const { subs, requests } = await wsRegistered(e);
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {}, temperature_unit: "F", min_temp: 40, max_temp: 70, precision: 0.5,
            current_operation: "eco", operation_list: ["off", "eco"], target_temperature: 55, current_temperature: null,
            supported_features: ["target_temperature", "operation_mode", "on_off"],
        });
        e.current_temperature = 48;
        await flush();
        expect(requests.pop().ha_properties).toMatchObject({ current_temperature: 48 });
    });
});

describe("TDWaterHeater MQTT encoding", () => {
    it("discovers power, mode and temperature topics (no primary command/state topic)", async () => {
        const { dd, subscriptions } = await discovered(new TDWaterHeater("uuid:ent1"));
        expect(dd).toMatchObject({
            power_command_topic: `${BASE}/cmd/power_command`,
            mode_command_topic: `${BASE}/cmd/mode_command`,
            mode_state_topic: `${BASE}/stat`,
            mode_state_template: "{{ value_json.state }}",
            temperature_command_topic: `${BASE}/cmd/temperature_command`,
            temperature_state_topic: `${BASE}/stat`,
            temperature_state_template: "{{ value_json.temperature }}",
        });
        for (const k of ["command_topic", "state_topic", "value_template", "current_temperature_topic", "modes", "min_temp", "max_temp", "precision", "temperature_unit"]) {
            expect(dd[k]).toBeUndefined();
        }
        expect(Object.keys(subscriptions).sort()).toEqual([
            `${BASE}/cmd/mode_command`, `${BASE}/cmd/power_command`, `${BASE}/cmd/temperature_command`,
        ]);
    });

    it("passes options through", async () => {
        const { dd } = await discovered(new TDWaterHeater("uuid:ent1", {
            modes: ["off", "eco"], min_temp: 40, max_temp: 70, precision: 0.5, temperature_unit: "C", payload_on: "1", payload_off: "0",
        }));
        expect(dd).toMatchObject({ modes: ["off", "eco"], min_temp: 40, max_temp: 70, precision: 0.5, temperature_unit: "C", payload_on: "1", payload_off: "0" });
    });

    it("mode: validates against modes (HA defaults if unset); handler else optimistic", async () => {
        const e = new TDWaterHeater("uuid:ent1", { modes: ["off", "eco"] });
        const { send, published } = await discovered(e);
        send("mode_command", "eco");
        expect(lastState(published)).toMatchObject({ state: "eco" });
        send("mode_command", "gas");
        expect(e.state).toBe("eco");
        e.on_set_mode = vi.fn();
        send("mode_command", "off");
        expect(e.on_set_mode).toHaveBeenCalledWith("off");
        expect(e.state).toBe("eco");

        const d = new TDWaterHeater("uuid:ent1");
        const r = await discovered(d);
        r.send("mode_command", "heat_pump");
        expect(d.state).toBe("heat_pump");
        r.send("mode_command", "bogus");
        expect(d.state).toBe("heat_pump");
    });

    it("temperature: handler, else optimistic; rejects NaN and out-of-range", async () => {
        const e = new TDWaterHeater("uuid:ent1", { min_temp: 40, max_temp: 70 });
        const { send, published } = await discovered(e);
        send("temperature_command", "55.5");
        expect(lastState(published)).toMatchObject({ temperature: 55.5 });
        send("temperature_command", "x");
        send("temperature_command", "80");
        send("temperature_command", "10");
        expect(e.target_temperature).toBe(55.5);
        e.on_set_target_temperature = vi.fn();
        send("temperature_command", "60");
        expect(e.on_set_target_temperature).toHaveBeenCalledWith(60);
        expect(e.target_temperature).toBe(55.5);
    });

    it("power: routes payload_on/off to handlers only (no optimistic state)", async () => {
        const e = new TDWaterHeater("uuid:ent1", { payload_on: "1", payload_off: "0" });
        const { send } = await discovered(e);
        e.on_turn_on = vi.fn(); e.on_turn_off = vi.fn();
        send("power_command", "1");
        send("power_command", "0");
        send("power_command", "ON");
        expect(e.on_turn_on).toHaveBeenCalledTimes(1);
        expect(e.on_turn_off).toHaveBeenCalledTimes(1);
        expect(e.state).toBeUndefined();
    });

    it("publishes current_temperature when enabled", async () => {
        const e = new TDWaterHeater("uuid:ent1", { current_temperature: true });
        const { dd, published } = await discovered(e);
        expect(dd).toMatchObject({
            current_temperature_topic: `${BASE}/stat`,
            current_temperature_template: "{{ value_json.current_temperature }}",
        });
        e.current_temperature = 48;
        await new Promise(r => setTimeout(r, 0));
        expect(lastState(published)).toMatchObject({ current_temperature: 48 });
    });
});
