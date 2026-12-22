import { observable } from "mobx";
import { omitDiscoveryKeys } from "../general";
import { CommandHandlers, EntityClass, EntityOptionsCommon, MqttEntityOptions, MqttOptionsCommonW, OptimisticUpdates, ServiceValidators, WsServiceDecoders, definedProperties, discoveryPassOptions, parseNumberPayload, parseOnOff, requireInRange, requireOneOf } from "./base";

/** Operation mode of a `water_heater` */
export type WaterHeaterMode = "off" | "eco" | "electric" | "gas" | "heat_pump" | "high_demand" | "performance";

const DEFAULT_MODES: WaterHeaterMode[] = ["off", "eco", "electric", "gas", "heat_pump", "high_demand", "performance"];

export interface WaterHeaterOptions extends EntityOptionsCommon, MqttEntityOptions<MqttOptionsCommonW> {
    /** Available modes; must be a subset of HA's list. HA default: all of them */
    modes?: WaterHeaterMode[];
    /** Lowest settable temperature. HA default: 43.3C / 110F */
    min_temp?: number;
    /** Highest settable temperature. HA default: 60C / 140F */
    max_temp?: number;
    /** `0.1`, `0.5` or `1.0`. HA default: 0.1 (C), 1.0 (F) */
    precision?: 0.1 | 0.5 | 1;
    /** `C` or `F`. HA default: system unit */
    temperature_unit?: "C" | "F";
    /** Payload sent for `turn_on`. HA default: `ON` */
    payload_on?: string;
    /** Payload sent for `turn_off`. HA default: `OFF` */
    payload_off?: string;
    /** Enable current temperature (`current_temperature`) reporting */
    current_temperature?: boolean;
}

type WaterHeaterServices = {
    turn_on: [];
    turn_off: [];
    set_target_temperature: [temperature: number];
    set_mode: [mode: string];
}

/**
 * Water Heater. Works with both entity backends. The entity `state` is the current mode (HA has no separate power state: power is command-only,
 * and `turn_on`/`turn_off` are never applied optimistically - report the result via `state`).
 * Over MQTT `target_temperature` and `current_temperature` are published as fields of the JSON state payload.
 * Commands call the matching `on_*` handler; mode/temperature are applied optimistically when no handler is set.
 */
export class TDWaterHeater extends EntityClass<string | undefined, WaterHeaterServices, WaterHeaterOptions> {
    /** The HA domain */
    static domain = "water_heater";

    static { this._defaultAutocleaner(); }

    @observable accessor target_temperature: number | undefined;
    @observable accessor current_temperature: number | undefined;

    protected optimistic_updates(): OptimisticUpdates<WaterHeaterServices> {
        // turn_on/turn_off: never optimistic, HA has no power state
        return {
            ...super.optimistic_updates(),
            set_mode: (mode) => { this.state = mode },
            set_target_temperature: (t) => { this.target_temperature = t },
        };
    }

    protected service_validators(): ServiceValidators<WaterHeaterServices> {
        return {
            ...super.service_validators(),
            set_mode: (mode) => requireOneOf(mode, this.options?.modes ?? DEFAULT_MODES, "modes"),
            set_target_temperature: (t) => requireInRange(t, "temperature", this.options?.min_temp, this.options?.max_temp),
        };
    }

    // #region MQTT encoding

    // No primary `command_topic` in HA's water_heater schema
    protected command_keys(): string[] {
        return ["power_command", "mode_command", "temperature_command"];
    }

    protected getStateFields() {
        const f: Record<string, any> = { temperature: this.target_temperature };
        if (this.options?.current_temperature) f.current_temperature = this.current_temperature;
        return f;
    }

    protected discovery_data() {
        const dd = super.discovery_data();
        // State is only reported via mode_state_topic
        omitDiscoveryKeys(dd, "command_topic", "state_topic", "value_template");
        Object.assign(dd,
            this.stateField("mode_state_topic", "mode_state_template", "state"),
            this.stateField("temperature_state_topic", "temperature_state_template", "temperature"),
            discoveryPassOptions(this.options, ["modes", "min_temp", "max_temp", "precision", "temperature_unit", "payload_on", "payload_off"]));
        if (this.options?.current_temperature) {
            Object.assign(dd, this.stateField("current_temperature_topic", "current_temperature_template", "current_temperature"));
        }
        return dd;
    }

    handle_command(payload: any, key?: string) {
        if (key == "power_command") {
            const on = parseOnOff(payload, this.options?.payload_on, this.options?.payload_off);
            if (on == null) return;
            return this.invoke(on ? "turn_on" : "turn_off", []);
        } else if (key == "mode_command") {
            return this.invoke("set_mode", [payload]);
        } else if (key == "temperature_command") {
            const t = parseNumberPayload(payload);
            if (t == null) return;
            return this.invoke("set_target_temperature", [t]);
        }
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties() {
        const o = this.options;
        const props: Record<string, any> = {
            ...super.ha_properties(),
            ...definedProperties({
                temperature_unit: o?.temperature_unit,
                min_temp: o?.min_temp,
                max_temp: o?.max_temp,
                precision: o?.precision,
            }),
            current_operation: this.state ?? null,
            operation_list: o?.modes ?? DEFAULT_MODES,
            target_temperature: this.target_temperature ?? null,
            // No away mode: TypeDaemon has no service for it
            supported_features: ["target_temperature", "operation_mode", "on_off"],
        };
        if (o?.current_temperature) props.current_temperature = this.current_temperature ?? null;
        return props;
    }

    protected ws_services(): WsServiceDecoders<WaterHeaterServices> {
        return {
            turn_on: () => [],
            turn_off: () => [],
            set_mode: ({ operation_mode }) => [operation_mode],
        };
    }

    protected async ws_handle_service(service: string, data: Record<string, any>) {
        if (service != "set_temperature") return super.ws_handle_service(service, data);
        // HA's set_temperature may carry a mode too; MQTT sends the mode first, then the temperature
        const { operation_mode, temperature } = data;
        if (operation_mode != null) await this.invoke("set_mode", [operation_mode]);
        if (temperature != null) await this.invoke("set_target_temperature", [temperature]);
    }

    // #endregion
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDWaterHeater extends CommandHandlers<WaterHeaterServices> { }
