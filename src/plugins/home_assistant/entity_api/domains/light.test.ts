import { BASE, discovered, lastState } from "../../../../../test/helpers/entity_api";
import { TDLight } from "./light";

const cmd = (o: any) => JSON.stringify(o);

describe("TDLight", () => {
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
        const e = new TDLight("uuid:ent1", { brightness: true, effect: true, effect_list: "a,b", supported_color_modes: ["color_temp", "rgb"] });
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
        const e = new TDLight("uuid:ent1");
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
