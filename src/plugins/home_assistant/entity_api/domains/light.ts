
import { observable } from "mobx";
import { omitDiscoveryKeys } from "../general";
import { BooleanEntityClass, CommandHandlers, EntityOptionsCommon, InvalidServiceCall, MqttEntityOptions, MqttOptionsCommonW, OptimisticUpdates, ServiceValidators, WsServiceDecoders, discoveryPassOptions, parseJsonOrRaw, parseNumberPayload, parseOnOff, pyRound, requireFeature, requireOneOf } from "./base";

export interface LightOptions extends EntityOptionsCommon, MqttEntityOptions<MqttOptionsCommonW> {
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

/** HA's default flash durations in seconds (`flash_time_short`/`flash_time_long`) */
const DEFAULT_FLASH_TIMES = { short: 2, long: 10 } as const;
/** HA's default Kelvin range */
const DEFAULT_MIN_KELVIN = 2000;
const DEFAULT_MAX_KELVIN = 6535;
const mired = (kelvin: number) => Math.floor(1000000 / kelvin);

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

/** HA's color kwargs (in turn-on order), the color mode they set, and the color keys they carry (HA's value order) */
const COLOR_DATA: [string, LightColorMode, (keyof LightColor)[]][] = [
    ["hs_color", "hs", ["h", "s"]],
    ["rgb_color", "rgb", ["r", "g", "b"]],
    ["rgbw_color", "rgbw", ["r", "g", "b", "w"]],
    ["rgbww_color", "rgbww", ["r", "g", "b", "c", "w"]],
    ["xy_color", "xy", ["x", "y"]],
];
/** Color mode -> HA's property for it and the color keys it is made of */
const COLOR_PROPERTIES = Object.fromEntries(COLOR_DATA.map(([prop, mode, keys]) => [mode, [prop, keys]])) as
    Record<string, [string, (keyof LightColor)[]]>;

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
 * Light. State is boolean (on/off). Commands from HA call `on_turn_on(params)` / `on_turn_off(params)`;
 * when a handler isn't set the command is applied optimistically (on/off, `brightness`, `color`, `color_temp`, `effect`).
 * `transition` and `flash` are only passed to handlers.
 * `brightness` (clamped to `0..brightness_scale`), `color_mode`, `color`, `color_temp` and `effect` are published as fields
 * of the JSON state payload.
 * Setting `color` or `color_temp` yourself doesn't update `color_mode`: set that too.
 *
 * Works with both entity backends. Over MQTT it uses HA's JSON schema; over the websocket HA's own light properties
 * (`color_mode`, `brightness`, `hs_color`, `color_temp_kelvin`, ...) are set from `brightness`/`color_mode`/`color`/`color_temp`,
 * and commands arrive as the same `on_turn_on(params)`/`on_turn_off(params)` calls.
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
        const flash = this.parseFlash(obj.flash);
        if (flash) params.flash = flash;
        const white = parseNumberPayload(obj.white);
        if (white != null) params.white = white;
        return params;
    }

    /** HA's MQTT light sends flashes as seconds (`flash_time_short`/`flash_time_long`) */
    private parseFlash(flash: unknown): LightTurnOnParams["flash"] {
        if (flash == "short" || flash == "long") return flash as "short" | "long";
        const seconds = parseNumberPayload(flash);
        if (seconds == null) return undefined;
        if (seconds == (this.options?.flash_time_long ?? DEFAULT_FLASH_TIMES.long)) return "long";
        if (seconds == (this.options?.flash_time_short ?? DEFAULT_FLASH_TIMES.short)) return "short";
        return undefined;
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

    /** HA's color modes; `onoff`/`brightness` when none are configured, as HA's MQTT light */
    private get color_modes(): readonly LightColorMode[] {
        const o = this.options;
        return o?.supported_color_modes ?? (o?.brightness ? ["brightness"] : ["onoff"]);
    }
    private get brightness_supported() { return this.color_modes.some(m => m != "onoff") }
    private get brightness_scale() { return this.options?.brightness_scale ?? 255 }
    private get white_scale() { return this.options?.white_scale ?? 255 }
    /** `effect_list` as a list, like HA (a lone string is one effect) */
    private get effect_list(): string[] | undefined {
        const l = this.options?.effect_list;
        return typeof l == "string" ? [l] : l;
    }

    protected optimistic_updates(): OptimisticUpdates<LightServices> {
        return {
            turn_on: (params) => this.applyTurnOn(params),
            turn_off: () => { this.state = false },
        };
    }

    protected service_validators(): ServiceValidators<LightServices> {
        return {
            ...super.service_validators(),
            turn_on: (params) => {
                if (params.brightness != null) {
                    requireFeature(this.brightness_supported, "brightness");
                    if (params.brightness < 0 || params.brightness > this.brightness_scale) {
                        throw new InvalidServiceCall(`brightness must be in 0..${this.brightness_scale}, got ${params.brightness}`);
                    }
                }
                if (params.color) {
                    const parsed = parseColor(params.color);
                    if (!parsed) throw new InvalidServiceCall("color matches no color mode");
                    requireOneOf(parsed.mode, this.color_modes, "light's supported color modes");
                }
                if (params.color_temp != null) requireOneOf("color_temp", this.color_modes, "light's supported color modes");
                if (params.white != null) requireOneOf("white", this.color_modes, "light's supported color modes");
                if (params.effect != null) {
                    requireFeature(this.options?.effect, "effects");
                    if (this.effect_list) requireOneOf(params.effect, this.effect_list, "light's effects");
                }
            },
        };
    }

    /** `color_temp` (mireds, or Kelvin with `color_temp_kelvin`) -> HA's Kelvin */
    private toKelvin(color_temp: number) {
        return this.options?.color_temp_kelvin ? color_temp : mired(color_temp);
    }

    /** HA's brightness (1..255) -> the light's `0..brightness_scale`, as HA's MQTT light sends it */
    private fromHaBrightness(brightness: number) {
        return Math.max(pyRound(brightness * this.brightness_scale / 255), 1);
    }

    /** The light's brightness -> HA's (1..255) */
    private toHaBrightness(brightness: number) {
        const clamped = Math.min(Math.max(brightness, 0), this.brightness_scale);
        return Math.min(255, Math.max(1, pyRound(clamped * 255 / this.brightness_scale)));
    }

    /** HA's turn-on data -> `on_turn_on`'s params, scaled as HA's MQTT light does */
    private decodeTurnOn(data: Record<string, any>): LightTurnOnParams {
        const params: LightTurnOnParams = {};
        let brightness: number | undefined = data.brightness;

        // The last matching color wins, as in HA's MQTT light
        for (const [haKey, mode, keys] of COLOR_DATA) {
            if (data[haKey] == null) continue;
            // Without brightness support HA's MQTT light bakes brightness into the color instead
            const scale = this.options?.brightness ? 255 : (brightness ?? 255);
            if (!this.options?.brightness && ["rgb", "rgbw", "rgbww"].includes(mode)) brightness = undefined;
            const values = (data[haKey] as number[]).map(v => mode.startsWith("rgb") ? pyRound(v / 255 * scale) : v);
            params.color = Object.fromEntries(keys.map((k, i) => [k, values[i]]));
        }
        if (brightness != null && this.brightness_supported) params.brightness = this.fromHaBrightness(brightness);
        if (data.color_temp_kelvin != null) {
            params.color_temp = this.options?.color_temp_kelvin ? data.color_temp_kelvin : mired(data.color_temp_kelvin);
        }
        if (data.effect != null) params.effect = data.effect;
        if (data.transition != null) params.transition = data.transition;
        if (data.flash == "short" || data.flash == "long") params.flash = data.flash;
        if (data.white != null) {
            const scale = this.white_scale;
            params.white = Math.max(Math.min(pyRound(data.white / 255 * scale), scale), 1);
        }
        return params;
    }

    // #region MQTT encoding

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

    handle_command(payload: any) {
        // JSON `{"state", ...params}` or plain ON/OFF; malformed JSON is ignored
        const p = parseJsonOrRaw(payload);
        if (p == null) return;
        const obj: Record<string, any> = typeof p == "object" ? p : {};
        const on = parseOnOff(typeof p == "object" ? p.state : p);
        if (on === true) {
            return this.invoke("turn_on", [this.parseTurnOnParams(obj)]);
        } else if (on === false) {
            const transition = parseNumberPayload(obj.transition);
            return this.invoke("turn_off", [transition != null ? { transition } : {}]);
        }
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties() {
        const o = this.options;
        const modes = this.color_modes;
        const features: string[] = [];
        if (o?.effect) features.push("effect");
        // HA's MQTT light enables both by default
        features.push("flash", "transition");

        const props: Record<string, any> = {
            ...super.ha_properties(),
            is_on: this.state ?? null,
            supported_color_modes: modes,
            color_mode: this.color_mode ?? (modes.length == 1 ? modes[0] : "unknown"),
            supported_features: features,
        };
        if (this.brightness_supported) {
            props.brightness = this.brightness == null ? null : this.toHaBrightness(this.brightness);
        }
        if (o?.effect) {
            props.effect_list = this.effect_list ?? null;
            props.effect = this.effect ?? null;
        }
        if (modes.includes("color_temp")) {
            props.min_color_temp_kelvin = o?.max_mireds ? mired(o.max_mireds) : (o?.min_kelvin ?? DEFAULT_MIN_KELVIN);
            props.max_color_temp_kelvin = o?.min_mireds ? mired(o.min_mireds) : (o?.max_kelvin ?? DEFAULT_MAX_KELVIN);
        }
        // Only the property of the current color mode is meaningful
        const mode = this.color_mode;
        if (mode == "color_temp") {
            props.color_temp_kelvin = this.color_temp == null ? null : this.toKelvin(this.color_temp);
        } else if (mode && mode in COLOR_PROPERTIES) {
            const [prop, keys] = COLOR_PROPERTIES[mode as keyof typeof COLOR_PROPERTIES];
            const c = this.color;
            props[prop] = c && keys.every(k => c[k] != null) ? keys.map(k => c[k]) : null;
        }
        return props;
    }

    protected ws_services(): WsServiceDecoders<LightServices> {
        return {
            turn_on: (data) => [this.decodeTurnOn(data)],
            turn_off: ({ transition }) => [transition != null ? { transition } : {}],
        };
    }

    // #endregion
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDLight extends CommandHandlers<LightServices> { }
