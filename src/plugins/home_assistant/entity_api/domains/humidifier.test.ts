import { BASE, ENTITY_ENCODINGS, EncodedCommand, discovered, flush, lastState, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { HumidifierOptions, TDHumidifier } from "./humidifier";

const SERVICES = ["turn_on", "turn_off", "set_target_humidity", "set_mode"] as const;
const ALL: HumidifierOptions = { min_humidity: 30, max_humidity: 80, modes: ["auto", "sleep"] };

interface CommandCase {
    title: string;
    options?: HumidifierOptions;
    cmd: EncodedCommand;
    invokes: [string, any[]][];
    optimistic: Partial<TDHumidifier>;
    error?: RegExp;
}

const CASES: CommandCase[] = [
    { title: "turn on", cmd: { mqtt: [["command", "ON"]], ws: ["turn_on"] }, invokes: [["turn_on", []]], optimistic: { state: true } },
    { title: "turn off", cmd: { mqtt: [["command", "OFF"]], ws: ["turn_off"] }, invokes: [["turn_off", []]], optimistic: { state: false } },
    {
        title: "set target humidity", cmd: { mqtt: [["target_humidity_command", "55"]], ws: ["set_target_humidity", { humidity: 55 }] },
        invokes: [["set_target_humidity", [55]]], optimistic: { target_humidity: 55 },
    },
    {
        title: "refuses a humidity outside min/max", cmd: { mqtt: [["target_humidity_command", "90"]], ws: ["set_target_humidity", { humidity: 90 }] },
        invokes: [], optimistic: { target_humidity: undefined }, error: /humidity must be in 30\.\.80/,
    },
    {
        title: "default humidity range is 0..100", options: {},
        cmd: { mqtt: [["target_humidity_command", "100"]], ws: ["set_target_humidity", { humidity: 100 }] },
        invokes: [["set_target_humidity", [100]]], optimistic: { target_humidity: 100 },
    },
    { title: "set mode", cmd: { mqtt: [["mode_command", "sleep"]], ws: ["set_mode", { mode: "sleep" }] }, invokes: [["set_mode", ["sleep"]]], optimistic: { mode: "sleep" } },
    {
        title: "refuses an unknown mode", cmd: { mqtt: [["mode_command", "nope"]], ws: ["set_mode", { mode: "nope" }] },
        invokes: [], optimistic: { mode: undefined }, error: /'nope' is not one of the modes/,
    },
];

describe.each(Object.entries(ENTITY_ENCODINGS))("TDHumidifier commands over %s", (_name, connect) => {
    it.each(CASES)("$title", async ({ options, cmd, invokes, optimistic, error }) => {
        const handled = new TDHumidifier("uuid:ent1", options ?? ALL);
        const calls = recordHandlers(handled, SERVICES);
        const errors = await (await connect(handled))(cmd);
        expect(calls).toEqual(invokes);
        expect(errors).toEqual(error ? [expect.stringMatching(error)] : []);

        const optimisticEntity = new TDHumidifier("uuid:ent1", options ?? ALL);
        await (await connect(optimisticEntity))(cmd);
        expect(optimisticEntity).toMatchObject(optimistic);
    });
});

describe("TDHumidifier service validation", () => {
    it("refuses set_mode without modes", async () => {
        const e = new TDHumidifier("uuid:ent1");
        e.on_set_mode = vi.fn();
        await expect(e.invoke("set_mode", ["auto"])).rejects.toThrow(/not one of the modes/);
        expect(e.on_set_mode).not.toHaveBeenCalled();
    });
});

describe("TDHumidifier websocket encoding", () => {
    it("sends a minimal humidifier", async () => {
        const { subs } = await wsRegistered(new TDHumidifier("ent1"));
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {}, is_on: null, target_humidity: null, supported_features: [],
        });
    });

    it("sends options and state", async () => {
        const e = new TDHumidifier("ent1", { ...ALL, device_class: "dehumidifier", current_humidity: true, action: true });
        e.state = true;
        e.target_humidity = 50;
        e.mode = "auto";
        const { subs, requests } = await wsRegistered(e);
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {}, device_class: "dehumidifier", min_humidity: 30, max_humidity: 80,
            is_on: true, target_humidity: 50, available_modes: ["auto", "sleep"], mode: "auto", current_humidity: null, action: null,
            supported_features: ["modes"],
        });
        e.state = false;
        e.action = "idle";
        await flush();
        expect(requests.pop().ha_properties).toMatchObject({ is_on: false, action: "idle" });
    });
});

describe("TDHumidifier MQTT encoding", () => {
    it("discovers on/off + target humidity topics", async () => {
        const { dd, subscriptions } = await discovered(new TDHumidifier("uuid:ent1"));
        expect(dd).toMatchObject({
            command_topic: `${BASE}/cmd`,
            state_topic: `${BASE}/stat`,
            state_value_template: "{{ value_json.state }}",
            target_humidity_command_topic: `${BASE}/cmd/target_humidity_command`,
            target_humidity_state_topic: `${BASE}/stat`,
            target_humidity_state_template: "{{ value_json.target_humidity }}",
        });
        expect(dd.value_template).toBeUndefined();
        for (const k of ["mode", "current_humidity", "action", "min_humidity", "max_humidity", "device_class"]) {
            expect(Object.keys(dd).filter(d => d.startsWith(k))).toEqual([]);
        }
        expect(Object.keys(subscriptions).sort()).toEqual([`${BASE}/cmd`, `${BASE}/cmd/target_humidity_command`]);
    });

    it("passes device_class and humidity range", async () => {
        const { dd } = await discovered(new TDHumidifier("uuid:ent1", { device_class: "dehumidifier", min_humidity: 30, max_humidity: 80 }));
        expect(dd).toMatchObject({ device_class: "dehumidifier", min_humidity: 30, max_humidity: 80 });
    });

    it("routes ON/OFF to handlers, else applies optimistically", async () => {
        const e = new TDHumidifier("uuid:ent1");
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

    it("target humidity: handler, else optimistic; rejects NaN and out-of-range", async () => {
        const e = new TDHumidifier("uuid:ent1", { min_humidity: 30, max_humidity: 80 });
        const { send, published } = await discovered(e);
        send("target_humidity_command", "55");
        expect(lastState(published)).toMatchObject({ target_humidity: 55 });
        send("target_humidity_command", "x");
        send("target_humidity_command", "90");
        send("target_humidity_command", "10");
        expect(e.target_humidity).toBe(55);
        e.on_set_target_humidity = vi.fn();
        send("target_humidity_command", "60");
        expect(e.on_set_target_humidity).toHaveBeenCalledWith(60);
        expect(e.target_humidity).toBe(55);
    });

    describe("modes", () => {
        it("discovers topics and modes", async () => {
            const { dd, subscriptions } = await discovered(new TDHumidifier("uuid:ent1", { modes: ["auto", "sleep"] }));
            expect(dd).toMatchObject({
                modes: ["auto", "sleep"],
                mode_command_topic: `${BASE}/cmd/mode_command`,
                mode_state_topic: `${BASE}/stat`,
                mode_state_template: "{{ value_json.mode }}",
            });
            expect(Object.keys(subscriptions)).toContain(`${BASE}/cmd/mode_command`);
        });

        it("accepts only known modes", async () => {
            const e = new TDHumidifier("uuid:ent1", { modes: ["auto", "sleep"] });
            const { send, published } = await discovered(e);
            send("mode_command", "sleep");
            expect(lastState(published)).toMatchObject({ mode: "sleep" });
            send("mode_command", "nope");
            expect(e.mode).toBe("sleep");
            e.on_set_mode = vi.fn();
            send("mode_command", "auto");
            expect(e.on_set_mode).toHaveBeenCalledWith("auto");
            expect(e.mode).toBe("sleep");
        });
    });

    it("publishes current_humidity and action when enabled", async () => {
        const e = new TDHumidifier("uuid:ent1", { current_humidity: true, action: true });
        const { dd, published } = await discovered(e);
        expect(dd).toMatchObject({
            current_humidity_topic: `${BASE}/stat`,
            current_humidity_template: "{{ value_json.current_humidity }}",
            action_topic: `${BASE}/stat`,
            action_template: "{{ value_json.action }}",
        });
        e.current_humidity = 41; e.action = "humidifying";
        await new Promise(r => setTimeout(r, 0));
        expect(lastState(published)).toMatchObject({ current_humidity: 41, action: "humidifying" });
    });
});
