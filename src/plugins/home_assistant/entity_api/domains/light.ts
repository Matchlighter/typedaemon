
import { action, observable } from "mobx";
import { omitDiscoveryKeys } from "../general";
import { BooleanEntityClass, CommandHandlers, EntityOptionsCommon, EntityOptionsCommonW, discoveryPassOptions, parseJsonOrRaw, parseNumberPayload, parseOnOff } from "./base";

export interface LightOptions extends EntityOptionsCommon, EntityOptionsCommonW {
    /** Flag that defines if the light supports brightness. */
    brightness?: boolean;

    /** Defines the maximum brightness value (i.e., 100%) of the MQTT device. Default 255; published brightness is clamped to it. */
    brightness_scale?: number;

    /** Flag that defines if the light supports effects. */
    effect?: boolean;

    /** The list of effects the light supports. */
    effect_list?: string | string[];

    /** The duration, in seconds, of a “long” flash. */
    flash_time_long?: number;

    /** The duration, in seconds, of a “short” flash. */
    flash_time_short?: number;

    /** The maximum color temperature in mireds. */
    max_mireds?: number;

    /** The minimum color temperature in mireds. */
    min_mireds?: number;

    /** If `true`, `color_temp` (in commands and state) is in Kelvin instead of mireds. Default `false` */
    color_temp_kelvin?: boolean;

    /** The maximum color temperature in Kelvin (HA default 6535) */
    max_kelvin?: number;

    /** The minimum color temperature in Kelvin (HA default 2000) */
    min_kelvin?: number;

    /** Flag that defines if the light supports color modes. */
    color_mode?: boolean;

    /** A list of color modes supported by the list. This is required if color_mode is True. */
    supported_color_modes?: ("onoff" | "brightness" | "color_temp" | "hs" | "xy" | "rgb" | "rgbw" | "rgbww" | "white")[];

    /** Defines the maximum white level (i.e., 100%) of the MQTT device. This is used when setting the light to white mode. */
    white_scale?: number;
}

/** A color mode of a `light` */
export type LightColorMode = NonNullable<LightOptions["supported_color_modes"]>[number];

/** Color object as used by HA's JSON schema; the keys present determine the color mode */
export interface LightColor {
    r?: number; g?: number; b?: number;
    /** Cool white (rgbww) */
    c?: number;
    /** Warm white (rgbww) or white (rgbw) */
    w?: number;
    /** Hue, 0-360 */
    h?: number;
    /** Saturation, 0-100 */
    s?: number;
    x?: number; y?: number;
}

/** Parameters of a turn-on command from HA. Brightness/white use the light's `brightness_scale`/`white_scale`. */
export interface LightTurnOnParams {
    brightness?: number;
    color?: LightColor;
    /** In mireds, or Kelvin with the `color_temp_kelvin` option */
    color_temp?: number;
    effect?: string;
    /** Seconds */
    transition?: number;
    flash?: "short" | "long";
    /** White level; puts the light in `white` mode */
    white?: number;
}

type LightServices = {
    turn_on: [params: LightTurnOnParams];
    turn_off: [params: { transition?: number }];
}

/** Color keys -> color mode, most specific first */
const COLOR_MODES: [LightColorMode, (keyof LightColor)[]][] = [
    ["rgbww", ["r", "g", "b", "c", "w"]],
    ["rgbw", ["r", "g", "b", "w"]],
    ["rgb", ["r", "g", "b"]],
    ["hs", ["h", "s"]],
    ["xy", ["x", "y"]],
];

/** Validate a color object; returns it (numeric keys only) and its mode, or `undefined` if it matches no mode */
function parseColor(color: unknown): { color: LightColor, mode: LightColorMode } | undefined {
    if (!color || typeof color != "object") return undefined;
    for (const [mode, keys] of COLOR_MODES) {
        if (!keys.every(k => k in color)) continue;
        const out: LightColor = {};
        for (const k of keys) {
            const n = parseNumberPayload((color as any)[k]);
            if (n == null) return undefined;
            out[k] = n;
        }
        return { color: out, mode };
    }
    return undefined;
}

/**
 * MQTT Light (JSON schema). State is boolean (on/off). Commands from HA call `on_turn_on(params)` / `on_turn_off(params)`;
 * when a handler isn't set the command is applied optimistically (on/off, `brightness`, `color`, `color_temp`, `effect`).
 * `transition` and `flash` are only passed to handlers.
 * `brightness` (clamped to `0..brightness_scale`), `color_mode`, `color`, `color_temp` and `effect` are published as fields
 * of the JSON state payload.
 * Setting `color` or `color_temp` yourself doesn't update `color_mode`: set that too.
 */
export class TDLight extends BooleanEntityClass<LightServices, LightOptions> {
    /** The HA domain */
    static domain = "light";

    static { this._defaultAutocleaner(); }

    @observable accessor brightness: number | undefined;
    @observable accessor color_mode: LightColorMode | undefined;
    @observable.struct accessor color: LightColor | undefined;
    /** Color temperature in mireds, or Kelvin with the `color_temp_kelvin` option */
    @observable accessor color_temp: number | undefined;
    @observable accessor effect: string | undefined;

    protected getStateFields() {
        const f: Record<string, any> = {};
        if (this.brightness !== undefined) f.brightness = Math.min(Math.max(this.brightness, 0), this.options.brightness_scale ?? 255);
        if (this.color_mode !== undefined) f.color_mode = this.color_mode;
        if (this.color !== undefined) f.color = this.color;
        if (this.color_temp !== undefined) f.color_temp = this.color_temp;
        if (this.effect !== undefined) f.effect = this.effect;
        return f;
    }

    protected discovery_data() {
        const dd = super.discovery_data();
        // The json schema reads state from the root of the state payload; it has no value_template
        omitDiscoveryKeys(dd, "value_template");
        Object.assign(dd, {
            schema: "json",
            ...discoveryPassOptions(this.options, [
                "brightness",
                "brightness_scale",
                "effect",
                "effect_list",
                "flash_time_long",
                "flash_time_short",
                "max_mireds",
                "min_mireds",
                "color_temp_kelvin",
                "max_kelvin",
                "min_kelvin",
                "color_mode",
                "supported_color_modes",
                "white_scale",
            ]),
        })
        return dd;
    }

    @action
    handle_command(payload: any) {
        // JSON `{"state", ...params}` or plain ON/OFF; malformed JSON is ignored
        const p = parseJsonOrRaw(payload);
        if (p == null) return;
        const obj: Record<string, any> = typeof p == "object" ? p : {};
        const on = parseOnOff(typeof p == "object" ? p.state : p);
        if (on === true) {
            const params = this.parseTurnOnParams(obj);
            this.dispatch(this.on_turn_on, [params], () => this.applyTurnOn(params));
        } else if (on === false) {
            const transition = parseNumberPayload(obj.transition);
            const params = transition != null ? { transition } : {};
            this.dispatch(this.on_turn_off, [params], () => { this.state = false });
        }
    }

    /** Pick the recognised, valid turn-on params out of a command; invalid ones are dropped */
    private parseTurnOnParams(obj: Record<string, any>): LightTurnOnParams {
        const params: LightTurnOnParams = {};
        const brightness = parseNumberPayload(obj.brightness);
        if (brightness != null) params.brightness = brightness;
        const color = parseColor(obj.color);
        if (color) params.color = color.color;
        const color_temp = parseNumberPayload(obj.color_temp);
        if (color_temp != null) params.color_temp = color_temp;
        if (typeof obj.effect == "string") params.effect = obj.effect;
        const transition = parseNumberPayload(obj.transition);
        if (transition != null) params.transition = transition;
        if (obj.flash == "short" || obj.flash == "long") params.flash = obj.flash;
        const white = parseNumberPayload(obj.white);
        if (white != null) params.white = white;
        return params;
    }

    private applyTurnOn(params: LightTurnOnParams) {
        this.state = true;
        if (params.brightness != null) this.brightness = params.brightness;
        if (params.effect != null) this.effect = params.effect;
        if (params.color_temp != null) {
            this.color_temp = params.color_temp;
            this.color = undefined;
            this.color_mode = "color_temp";
        }
        if (params.color) {
            this.color = params.color;
            this.color_temp = undefined;
            this.color_mode = parseColor(params.color)!.mode;
        }
        if (params.white != null) {
            this.brightness = params.white;
            this.color = undefined;
            this.color_temp = undefined;
            this.color_mode = "white";
        }
    }
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDLight extends CommandHandlers<LightServices> { }
