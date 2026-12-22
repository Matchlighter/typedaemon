import { observable } from "mobx";
import { omitDiscoveryKeys } from "../general";
import { CommandHandlers, EntityClass, EntityOptionsCommon, MqttEntityOptions, MqttOptionsCommonW, OptimisticUpdates, ServiceValidators, WsServiceDecoders, definedProperties, discoveryPassOptions, parseNumberPayload, parseOnOff, requireFeature, requireInRange, requireOneOf } from "./base";

/** An HVAC mode of a `climate` entity */
export type ClimateMode = "auto" | "off" | "cool" | "heat" | "dry" | "fan_only" | "heat_cool";
/** What a `climate` entity is doing right now */
export type ClimateAction = "off" | "heating" | "cooling" | "drying" | "idle" | "fan";

const DEFAULT_MODES: string[] = ["auto", "off", "cool", "heat", "dry", "fan_only"];
/** HA's default `min_humidity` / `max_humidity` for climate */
const DEFAULT_MIN_HUMIDITY = 30;
const DEFAULT_MAX_HUMIDITY = 99;

export interface ClimateOptions extends EntityOptionsCommon, MqttEntityOptions<MqttOptionsCommonW> {
    /** Available HVAC modes; subset of HA's list. HA default: auto, off, cool, heat, dry, fan_only */
    modes?: ClimateMode[];
    /** Lowest settable temperature. HA default: 7C / 44.6F */
    min_temp?: number;
    /** Highest settable temperature. HA default: 35C / 95F */
    max_temp?: number;
    /** `0.1`, `0.5` or `1.0`. HA default: 0.1 (C), 1.0 (F) */
    precision?: 0.1 | 0.5 | 1;
    /** Setpoint step size. Default: 1 (HA's MQTT default) */
    temp_step?: number;
    /** `C` or `F`. HA default: system unit */
    temperature_unit?: "C" | "F";
    /** Payload sent for `turn_on`. HA default: `ON` */
    payload_on?: string;
    /** Payload sent for `turn_off`. HA default: `OFF` */
    payload_off?: string;
    /** Enable dual setpoints (`target_temperature_high`/`_low`) */
    high_low?: boolean;
    /** Enable current temperature (`current_temperature`) reporting */
    current_temperature?: boolean;
    /** Enable current humidity (`current_humidity`) reporting */
    current_humidity?: boolean;
    /** Enable target humidity (`target_humidity`) reporting and commands */
    target_humidity?: boolean;
    /** Lowest target humidity (requires `target_humidity`). HA default: 30 (`DEFAULT_MIN_HUMIDITY`) */
    min_humidity?: number;
    /** Highest target humidity (requires `target_humidity`). HA default: 99 (`DEFAULT_MAX_HUMIDITY`) */
    max_humidity?: number;
    /** Fan modes; enables `fan_mode` reporting and commands */
    fan_modes?: string[];
    /** Swing modes; enables `swing_mode` reporting and commands */
    swing_modes?: string[];
    /** Preset modes (e.g. `eco`, `away`); enables `preset_mode` reporting and commands */
    preset_modes?: string[];
    /** Enable current action (`action`) reporting */
    action?: boolean;
}

type ClimateServices = {
    turn_on: [];
    turn_off: [];
    set_mode: [mode: string];
    set_target_temperature: [temperature: number];
    set_target_temperature_range: [range: { high?: number, low?: number }];
    set_target_humidity: [humidity: number];
    set_fan_mode: [mode: string];
    set_swing_mode: [mode: string];
    set_preset_mode: [mode: string];
}

/**
 * Climate (HVAC). Works with both entity backends. The entity `state` is the HVAC mode (HA has no separate power state: power is command-only,
 * and `turn_on`/`turn_off` are never applied optimistically - report the result via `state`).
 * Over MQTT all other values are published as fields of the JSON state payload.
 * Commands call the matching `on_*` handler; when a handler isn't set the command is applied optimistically.
 * Dual-setpoint commands call `on_set_target_temperature_range({ high })` / `({ low })` with the one changed bound.
 */
export class TDClimate extends EntityClass<string | undefined, ClimateServices, ClimateOptions> {
    /** The HA domain */
    static domain = "climate";

    static { this._defaultAutocleaner(); }

    @observable accessor target_temperature: number | undefined;
    @observable accessor target_temperature_high: number | undefined;
    @observable accessor target_temperature_low: number | undefined;
    @observable accessor current_temperature: number | undefined;
    @observable accessor current_humidity: number | undefined;
    @observable accessor target_humidity: number | undefined;
    @observable accessor fan_mode: string | undefined;
    @observable accessor swing_mode: string | undefined;
    @observable accessor preset_mode: string | undefined;
    @observable accessor action: ClimateAction | undefined;

    private has(list: "fan_modes" | "swing_modes" | "preset_modes") { return !!this.options?.[list]?.length }

    protected optimistic_updates(): OptimisticUpdates<ClimateServices> {
        // turn_on/turn_off: never optimistic, HA has no power state
        return {
            ...super.optimistic_updates(),
            set_mode: (mode) => { this.state = mode },
            set_target_temperature: (t) => { this.target_temperature = t },
            set_target_temperature_range: ({ high, low }) => {
                if (high != null) this.target_temperature_high = high;
                if (low != null) this.target_temperature_low = low;
            },
            set_target_humidity: (h) => { this.target_humidity = h },
            set_fan_mode: (m) => { this.fan_mode = m },
            set_swing_mode: (m) => { this.swing_mode = m },
            set_preset_mode: (m) => { this.preset_mode = m },
        };
    }

    protected service_validators(): ServiceValidators<ClimateServices> {
        const o = this.options;
        const temperature = (t: number) => requireInRange(t, "temperature", o?.min_temp, o?.max_temp);
        return {
            ...super.service_validators(),
            set_mode: (mode) => requireOneOf(mode, o?.modes ?? DEFAULT_MODES, "HVAC modes"),
            set_target_temperature: temperature,
            set_target_temperature_range: ({ high, low }) => {
                requireFeature(o?.high_low, "high_low");
                if (high != null) temperature(high);
                if (low != null) temperature(low);
            },
            set_target_humidity: (h) => {
                requireFeature(o?.target_humidity, "target_humidity");
                requireInRange(h, "humidity", o?.min_humidity ?? DEFAULT_MIN_HUMIDITY, o?.max_humidity ?? DEFAULT_MAX_HUMIDITY);
            },
            set_fan_mode: (m) => requireOneOf(m, o?.fan_modes, "fan modes"),
            set_swing_mode: (m) => requireOneOf(m, o?.swing_modes, "swing modes"),
            set_preset_mode: (m) => requireOneOf(m, o?.preset_modes, "preset modes"),
        };
    }

    // #region MQTT encoding

    // No primary `command_topic` in HA's climate schema
    protected command_keys(): string[] {
        const keys = ["power_command", "mode_command", "temperature_command"];
        if (this.options?.high_low) keys.push("temperature_high_command", "temperature_low_command");
        if (this.options?.target_humidity) keys.push("target_humidity_command");
        if (this.has("fan_modes")) keys.push("fan_mode_command");
        if (this.has("swing_modes")) keys.push("swing_mode_command");
        if (this.has("preset_modes")) keys.push("preset_mode_command");
        return keys;
    }

    protected getStateFields() {
        const o = this.options;
        const f: Record<string, any> = { temperature: this.target_temperature };
        if (o?.high_low) {
            f.temperature_high = this.target_temperature_high;
            f.temperature_low = this.target_temperature_low;
        }
        if (o?.current_temperature) f.current_temperature = this.current_temperature;
        if (o?.current_humidity) f.current_humidity = this.current_humidity;
        if (o?.target_humidity) f.target_humidity = this.target_humidity;
        if (this.has("fan_modes")) f.fan_mode = this.fan_mode;
        if (this.has("swing_modes")) f.swing_mode = this.swing_mode;
        if (this.has("preset_modes")) f.preset_mode = this.preset_mode;
        if (o?.action) f.action = this.action;
        return f;
    }

    protected discovery_data() {
        const o = this.options;
        const dd = super.discovery_data();
        // State is only reported via per-field topics
        omitDiscoveryKeys(dd, "command_topic", "state_topic", "value_template");
        Object.assign(dd,
            this.stateField("mode_state_topic", "mode_state_template", "state"),
            this.stateField("temperature_state_topic", "temperature_state_template", "temperature"),
            discoveryPassOptions(o, ["modes", "min_temp", "max_temp", "precision", "temp_step", "temperature_unit", "payload_on", "payload_off"]));
        if (o?.high_low) {
            Object.assign(dd,
                this.stateField("temperature_high_state_topic", "temperature_high_state_template", "temperature_high"),
                this.stateField("temperature_low_state_topic", "temperature_low_state_template", "temperature_low"));
        }
        if (o?.current_temperature) Object.assign(dd, this.stateField("current_temperature_topic", "current_temperature_template", "current_temperature"));
        if (o?.current_humidity) Object.assign(dd, this.stateField("current_humidity_topic", "current_humidity_template", "current_humidity"));
        if (o?.target_humidity) {
            Object.assign(dd,
                this.stateField("target_humidity_state_topic", "target_humidity_state_template", "target_humidity"),
                discoveryPassOptions(o, ["min_humidity", "max_humidity"]));
        }
        if (this.has("fan_modes")) Object.assign(dd, { fan_modes: o!.fan_modes }, this.stateField("fan_mode_state_topic", "fan_mode_state_template", "fan_mode"));
        if (this.has("swing_modes")) Object.assign(dd, { swing_modes: o!.swing_modes }, this.stateField("swing_mode_state_topic", "swing_mode_state_template", "swing_mode"));
        // Not a typo: HA's climate names this one `preset_mode_value_template` (unlike its `*_state_template` siblings)
        if (this.has("preset_modes")) Object.assign(dd, { preset_modes: o!.preset_modes }, this.stateField("preset_mode_state_topic", "preset_mode_value_template", "preset_mode"));
        if (o?.action) Object.assign(dd, this.stateField("action_topic", "action_template", "action"));
        return dd;
    }

    handle_command(payload: any, key?: string) {
        const number = () => parseNumberPayload(payload);
        const invokeNumber = (service: "set_target_temperature" | "set_target_humidity") => {
            const n = number();
            if (n == null) return;
            return this.invoke(service, [n]);
        };
        const invokeRange = (bound: "high" | "low") => {
            const n = number();
            if (n == null) return;
            return this.invoke("set_target_temperature_range", [{ [bound]: n }]);
        };

        switch (key) {
            case "power_command": {
                const on = parseOnOff(payload, this.options?.payload_on, this.options?.payload_off);
                if (on == null) return;
                return this.invoke(on ? "turn_on" : "turn_off", []);
            }
            case "mode_command": return this.invoke("set_mode", [payload]);
            case "temperature_command": return invokeNumber("set_target_temperature");
            case "temperature_high_command": return invokeRange("high");
            case "temperature_low_command": return invokeRange("low");
            case "target_humidity_command": return invokeNumber("set_target_humidity");
            case "fan_mode_command": return this.invoke("set_fan_mode", [payload]);
            case "swing_mode_command": return this.invoke("set_swing_mode", [payload]);
            case "preset_mode_command": return this.invoke("set_preset_mode", [payload]);
        }
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties() {
        const o = this.options;
        const features = ["target_temperature", "turn_on", "turn_off"];
        const props: Record<string, any> = {
            ...super.ha_properties(),
            ...definedProperties({
                temperature_unit: o?.temperature_unit,
                min_temp: o?.min_temp,
                max_temp: o?.max_temp,
                precision: o?.precision,
            }),
            hvac_mode: this.state ?? null,
            hvac_modes: o?.modes ?? DEFAULT_MODES,
            target_temperature: this.target_temperature ?? null,
            target_temperature_step: o?.temp_step ?? 1,
        };
        if (o?.high_low) {
            features.push("target_temperature_range");
            props.target_temperature_high = this.target_temperature_high ?? null;
            props.target_temperature_low = this.target_temperature_low ?? null;
        }
        if (o?.current_temperature) props.current_temperature = this.current_temperature ?? null;
        if (o?.current_humidity) props.current_humidity = this.current_humidity ?? null;
        if (o?.target_humidity) {
            features.push("target_humidity");
            props.target_humidity = this.target_humidity ?? null;
            props.min_humidity = o.min_humidity ?? DEFAULT_MIN_HUMIDITY;
            props.max_humidity = o.max_humidity ?? DEFAULT_MAX_HUMIDITY;
        }
        if (this.has("fan_modes")) {
            features.push("fan_mode");
            Object.assign(props, { fan_modes: o!.fan_modes, fan_mode: this.fan_mode ?? null });
        }
        if (this.has("swing_modes")) {
            features.push("swing_mode");
            Object.assign(props, { swing_modes: o!.swing_modes, swing_mode: this.swing_mode ?? null });
        }
        if (this.has("preset_modes")) {
            features.push("preset_mode");
            Object.assign(props, { preset_modes: o!.preset_modes, preset_mode: this.preset_mode ?? null });
        }
        if (o?.action) props.hvac_action = this.action ?? null;
        props.supported_features = features;
        return props;
    }

    protected ws_services(): WsServiceDecoders<ClimateServices> {
        return {
            turn_on: () => [],
            turn_off: () => [],
            set_mode: ({ hvac_mode }) => [hvac_mode],
            set_target_humidity: ({ humidity }) => [humidity],
            set_fan_mode: ({ fan_mode }) => [fan_mode],
            set_swing_mode: ({ swing_mode }) => [swing_mode],
            set_preset_mode: ({ preset_mode }) => [preset_mode],
        };
    }

    protected async ws_handle_service(service: string, data: Record<string, any>) {
        if (service != "set_temperature") return super.ws_handle_service(service, data);
        // One HA call carries up to a mode and three setpoints; MQTT sends them as separate commands, in this order
        const { hvac_mode, temperature, target_temp_low, target_temp_high } = data;
        if (hvac_mode != null) await this.invoke("set_mode", [hvac_mode]);
        if (temperature != null) await this.invoke("set_target_temperature", [temperature]);
        if (target_temp_low != null) await this.invoke("set_target_temperature_range", [{ low: target_temp_low }]);
        if (target_temp_high != null) await this.invoke("set_target_temperature_range", [{ high: target_temp_high }]);
    }

    // #endregion
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDClimate extends CommandHandlers<ClimateServices> { }
