import { BASE, ENTITY_ENCODINGS, EncodedCommand, discovered, flush, lastState, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { LightOptions, TDLight } from "./light";

const cmd = (o: any) => JSON.stringify(o);

const SERVICES = ["turn_on", "turn_off"] as const;
const ALL: LightOptions = {
    brightness: true, brightness_scale: 100, effect: true, effect_list: ["a", "b"],
    supported_color_modes: ["color_temp", "rgb", "rgbw", "hs", "white"], white_scale: 50,
};

interface CommandCase {
    title: string;
    options?: LightOptions;
    cmd: EncodedCommand;
    invokes: [string, any[]][];
    optimistic: Partial<TDLight>;
    error?: RegExp;
}

// HA's MQTT light scales brightness to `brightness_scale` (255 -> 100) and white to `white_scale`
const CASES: CommandCase[] = [
    {
        title: "turn on", cmd: { mqtt: [["command", cmd({ state: "ON" })]], ws: ["turn_on"] },
        invokes: [["turn_on", [{}]]], optimistic: { state: true },
    },
    {
        title: "turn off with transition", cmd: { mqtt: [["command", cmd({ state: "OFF", transition: 2 })]], ws: ["turn_off", { transition: 2 }] },
        invokes: [["turn_off", [{ transition: 2 }]]], optimistic: { state: false },
    },
    {
        title: "brightness is scaled to brightness_scale",
        cmd: { mqtt: [["command", cmd({ state: "ON", brightness: 50 })]], ws: ["turn_on", { brightness: 128 }] },
        invokes: [["turn_on", [{ brightness: 50 }]]], optimistic: { state: true, brightness: 50 },
    },
    {
        title: "brightness never rounds down to 0",
        cmd: { mqtt: [["command", cmd({ state: "ON", brightness: 1 })]], ws: ["turn_on", { brightness: 1 }] },
        invokes: [["turn_on", [{ brightness: 1 }]]], optimistic: { brightness: 1 },
    },
    {
        title: "color temperature, Kelvin -> mireds",
        cmd: { mqtt: [["command", cmd({ state: "ON", color_temp: 250 })]], ws: ["turn_on", { color_temp_kelvin: 4000 }] },
        invokes: [["turn_on", [{ color_temp: 250 }]]], optimistic: { color_temp: 250, color_mode: "color_temp" },
    },
    {
        title: "color temperature stays in Kelvin with color_temp_kelvin",
        options: { ...ALL, color_temp_kelvin: true },
        cmd: { mqtt: [["command", cmd({ state: "ON", color_temp: 4000 })]], ws: ["turn_on", { color_temp_kelvin: 4000 }] },
        invokes: [["turn_on", [{ color_temp: 4000 }]]], optimistic: { color_temp: 4000, color_mode: "color_temp" },
    },
    {
        title: "rgb color",
        cmd: { mqtt: [["command", cmd({ state: "ON", color: { r: 1, g: 2, b: 3 } })]], ws: ["turn_on", { rgb_color: [1, 2, 3] }] },
        invokes: [["turn_on", [{ color: { r: 1, g: 2, b: 3 } }]]], optimistic: { color: { r: 1, g: 2, b: 3 }, color_mode: "rgb" },
    },
    {
        title: "rgbw color",
        cmd: { mqtt: [["command", cmd({ state: "ON", color: { r: 1, g: 2, b: 3, w: 4 } })]], ws: ["turn_on", { rgbw_color: [1, 2, 3, 4] }] },
        invokes: [["turn_on", [{ color: { r: 1, g: 2, b: 3, w: 4 } }]]], optimistic: { color_mode: "rgbw" },
    },
    {
        title: "hs color",
        cmd: { mqtt: [["command", cmd({ state: "ON", color: { h: 10, s: 20 } })]], ws: ["turn_on", { hs_color: [10, 20] }] },
        invokes: [["turn_on", [{ color: { h: 10, s: 20 } }]]], optimistic: { color: { h: 10, s: 20 }, color_mode: "hs" },
    },
    {
        // Without brightness support, HA's MQTT light bakes the brightness into rgb
        title: "rgb color with brightness baked in when brightness isn't enabled",
        options: { supported_color_modes: ["rgb"] },
        cmd: { mqtt: [["command", cmd({ state: "ON", color: { r: 100, g: 50, b: 0 } })]], ws: ["turn_on", { rgb_color: [200, 100, 0], brightness: 128 }] },
        invokes: [["turn_on", [{ color: { r: 100, g: 50, b: 0 } }]]], optimistic: { color: { r: 100, g: 50, b: 0 } },
    },
    {
        title: "white is scaled to white_scale",
        cmd: { mqtt: [["command", cmd({ state: "ON", white: 25 })]], ws: ["turn_on", { white: 255 / 2 }] },
        invokes: [["turn_on", [{ white: 25 }]]], optimistic: { color_mode: "white", brightness: 25 },
    },
    {
        title: "effect, transition and flash",
        cmd: { mqtt: [["command", cmd({ state: "ON", effect: "a", transition: 3, flash: 10 })]], ws: ["turn_on", { effect: "a", transition: 3, flash: "long" }] },
        invokes: [["turn_on", [{ effect: "a", transition: 3, flash: "long" }]]], optimistic: { effect: "a" },
    },
    {
        title: "refuses an effect not in effect_list",
        cmd: { mqtt: [["command", cmd({ state: "ON", effect: "z" })]], ws: ["turn_on", { effect: "z" }] },
        invokes: [], optimistic: { state: undefined }, error: /'z' is not one of the light's effects/,
    },
    {
        title: "refuses a color mode the light doesn't support",
        options: { supported_color_modes: ["color_temp"] },
        cmd: { mqtt: [["command", cmd({ state: "ON", color: { r: 1, g: 2, b: 3 } })]], ws: ["turn_on", { rgb_color: [1, 2, 3] }] },
        invokes: [], optimistic: { state: undefined }, error: /not one of the light's supported color modes/,
    },
];

describe.each(Object.entries(ENTITY_ENCODINGS))("TDLight commands over %s", (name, connect) => {
    it.each(CASES)("$title", async ({ options, cmd, invokes, optimistic, error }) => {
        const entity = () => new TDLight("uuid:ent1", options ?? ALL);
        const handled = entity();
        const calls = recordHandlers(handled, SERVICES);
        const errors = await (await connect(handled))(cmd);
        expect(calls).toEqual(invokes);
        expect(errors).toEqual(error ? [expect.stringMatching(error)] : []);

        const optimisticLight = entity();
        await (await connect(optimisticLight))(cmd);
        expect(optimisticLight).toMatchObject(optimistic);
    });
});

describe("TDLight service validation", () => {
    it("refuses brightness, color temperature and effects the light doesn't have", async () => {
        const light = new TDLight("uuid:ent1");
        await expect(light.invoke("turn_on", [{ brightness: 10 }])).rejects.toThrow(/brightness/);
        await expect(light.invoke("turn_on", [{ color_temp: 300 }])).rejects.toThrow(/color modes/);
        await expect(light.invoke("turn_on", [{ white: 10 }])).rejects.toThrow(/color modes/);
        await expect(light.invoke("turn_on", [{ effect: "a" }])).rejects.toThrow(/effects/);
        await light.invoke("turn_on", [{ transition: 1 }]);
        expect(light.state).toBe(true);
    });

    it("refuses brightness outside 0..brightness_scale", async () => {
        const light = new TDLight("uuid:ent1", { brightness: true, brightness_scale: 100 });
        await expect(light.invoke("turn_on", [{ brightness: 101 }])).rejects.toThrow(/0\.\.100/);
        await expect(light.invoke("turn_on", [{ brightness: -1 }])).rejects.toThrow(/0\.\.100/);
    });
});

describe("TDLight websocket encoding", () => {
    it("sends onoff for a basic light", async () => {
        const { subs } = await wsRegistered(new TDLight("ent1"));
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {},
            is_on: null,
            supported_color_modes: ["onoff"], color_mode: "onoff",
            supported_features: ["flash", "transition"],
        });
    });

    it("brightness-only lights support brightness", async () => {
        const light = new TDLight("ent1", { brightness: true, brightness_scale: 100 });
        light.state = true;
        light.brightness = 50;
        const { subs } = await wsRegistered(light);
        expect(subs[0].msg.ha_properties).toMatchObject({ supported_color_modes: ["brightness"], color_mode: "brightness", brightness: 128 });
    });

    it("reports the color of the current mode and the color temperature range", async () => {
        const light = new TDLight("ent1", { ...ALL, effect_list: ["a", "b"], min_mireds: 150, max_mireds: 500 });
        light.state = true;
        light.brightness = 100;
        light.effect = "a";
        light.color = { r: 1, g: 2, b: 3 };
        light.color_mode = "rgb";
        const { subs, requests } = await wsRegistered(light);
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {},
            is_on: true,
            supported_color_modes: ["color_temp", "rgb", "rgbw", "hs", "white"], color_mode: "rgb",
            supported_features: ["effect", "flash", "transition"],
            brightness: 255,
            effect: "a", effect_list: ["a", "b"],
            min_color_temp_kelvin: 2000, max_color_temp_kelvin: 6666,
            rgb_color: [1, 2, 3],
        });

        light.color_temp = 250;
        light.color_mode = "color_temp";
        await flush();
        const props = requests.pop().ha_properties;
        expect(props.color_temp_kelvin).toBe(4000);
        expect(props.rgb_color).toBeUndefined();
    });

    it("color_temp in Kelvin is passed through; the Kelvin range defaults to HA's", async () => {
        const light = new TDLight("ent1", { supported_color_modes: ["color_temp"], color_temp_kelvin: true });
        light.color_temp = 3000;
        light.color_mode = "color_temp";
        const { subs } = await wsRegistered(light);
        expect(subs[0].msg.ha_properties).toMatchObject({ color_temp_kelvin: 3000, min_color_temp_kelvin: 2000, max_color_temp_kelvin: 6535 });
    });

    it("reports an unknown color mode when several are supported and none is set", async () => {
        const { subs } = await wsRegistered(new TDLight("ent1", { supported_color_modes: ["hs", "color_temp"] }));
        expect(subs[0].msg.ha_properties).toMatchObject({ color_mode: "unknown", brightness: null });
    });
});

describe("TDLight MQTT encoding", () => {
    it("discovers the json schema without value_template", async () => {
        const { dd } = await discovered(new TDLight("uuid:ent1", { brightness: true, supported_color_modes: ["hs", "color_temp"] }));
        expect(dd).toMatchObject({
            schema: "json",
            command_topic: `${BASE}/cmd`,
            state_topic: `${BASE}/stat`,
            brightness: true,
            supported_color_modes: ["hs", "color_temp"],
        });
        expect(dd.value_template).toBeUndefined();
    });

    it("publishes HA json-schema state", async () => {
        const e = new TDLight("uuid:ent1", { brightness: true });
        const { published } = await discovered(e);
        e.state = true;
        e.brightness = 100;
        expect(lastState(published)).toMatchObject({ state: "ON", brightness: 100 });
        e.state = false;
        expect(lastState(published)).toMatchObject({ state: "OFF" });
    });

    it("passes color_temp_kelvin and the Kelvin range to discovery", async () => {
        const { dd } = await discovered(new TDLight("uuid:ent1", { color_temp_kelvin: true, min_kelvin: 2200, max_kelvin: 6000 }));
        expect(dd).toMatchObject({ color_temp_kelvin: true, min_kelvin: 2200, max_kelvin: 6000 });
    });

    it("clamps published brightness to 0..brightness_scale (default 255)", async () => {
        const e = new TDLight("uuid:ent1", { brightness: true });
        const { published } = await discovered(e);
        e.state = true;
        e.brightness = 300;
        expect(lastState(published)).toMatchObject({ brightness: 255 });
        e.brightness = -5;
        expect(lastState(published)).toMatchObject({ brightness: 0 });
    });

    it("clamps published brightness to a custom brightness_scale", async () => {
        const e = new TDLight("uuid:ent1", { brightness: true, brightness_scale: 100 });
        const { published } = await discovered(e);
        e.state = true;
        e.brightness = 150;
        expect(lastState(published)).toMatchObject({ brightness: 100 });
    });

    it("applies on/off optimistically, plain or json", async () => {
        const e = new TDLight("uuid:ent1");
        const { send } = await discovered(e);
        send("command", cmd({ state: "ON" }));
        expect(e.state).toBe(true);
        send("command", cmd({ state: "OFF", transition: 2 }));
        expect(e.state).toBe(false);
        send("command", "ON");
        expect(e.state).toBe(true);
        send("command", "OFF");
        expect(e.state).toBe(false);
        send("command", "{bad");
        send("command", cmd({ state: "bogus" }));
        expect(e.state).toBe(false);
    });

    it("routes to handlers instead of optimistic updates", async () => {
        const e = new TDLight("uuid:ent1", { brightness: true });
        const { send } = await discovered(e);
        e.on_turn_on = vi.fn();
        e.on_turn_off = vi.fn();
        send("command", cmd({ state: "ON", brightness: 50, transition: 3, flash: "short" }));
        expect(e.on_turn_on).toHaveBeenCalledWith({ brightness: 50, transition: 3, flash: "short" });
        send("command", cmd({ state: "OFF", transition: 1 }));
        expect(e.on_turn_off).toHaveBeenCalledWith({ transition: 1 });
        expect(e.state).toBeUndefined();
        expect(e.brightness).toBeUndefined();
    });

    it("applies brightness, effect and color temp", async () => {
        const e = new TDLight("uuid:ent1", { brightness: true, effect: true, effect_list: ["a", "b"], supported_color_modes: ["color_temp", "rgb"] });
        const { send, published } = await discovered(e);
        send("command", cmd({ state: "ON", brightness: 200, effect: "a", color_temp: 300 }));
        expect(lastState(published)).toMatchObject({ state: "ON", brightness: 200, effect: "a", color_temp: 300, color_mode: "color_temp" });
    });

    it.each([
        [{ r: 1, g: 2, b: 3 }, "rgb"],
        [{ r: 1, g: 2, b: 3, w: 4 }, "rgbw"],
        [{ r: 1, g: 2, b: 3, c: 4, w: 5 }, "rgbww"],
        [{ h: 10, s: 20 }, "hs"],
        [{ x: 0.1, y: 0.2 }, "xy"],
    ])("applies color %j as mode %s and clears color temp", async (color, mode) => {
        const e = new TDLight("uuid:ent1", { supported_color_modes: ["color_temp", "rgb", "rgbw", "rgbww", "hs", "xy"] });
        const { send, published } = await discovered(e);
        send("command", cmd({ state: "ON", color_temp: 250 }));
        send("command", cmd({ state: "ON", color }));
        expect(lastState(published)).toMatchObject({ color, color_mode: mode });
        expect(lastState(published).color_temp).toBeUndefined();
    });

    it("applies white as white mode with brightness", async () => {
        const e = new TDLight("uuid:ent1", { supported_color_modes: ["white"] });
        const { send, published } = await discovered(e);
        send("command", cmd({ state: "ON", white: 120 }));
        expect(lastState(published)).toMatchObject({ state: "ON", color_mode: "white", brightness: 120 });
    });

    it("ignores invalid values", async () => {
        const e = new TDLight("uuid:ent1");
        const { send } = await discovered(e);
        send("command", cmd({ state: "ON", brightness: "x", color: { r: "a" }, color_temp: "z" }));
        expect(e.state).toBe(true);
        expect(e.brightness).toBeUndefined();
        expect(e.color).toBeUndefined();
        expect(e.color_temp).toBeUndefined();
    });
});
