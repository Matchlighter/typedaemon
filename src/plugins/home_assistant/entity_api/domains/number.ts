
import { CommandHandlers, EntityClass, EntityOptionsCommon, MqttEntityOptions, MqttOptionsCommonW, OptimisticUpdates, ServiceValidators, WsServiceDecoders, definedProperties, discoveryPassOptions, parseNumberPayload, requireInRange } from "./base";

type NumberDeviceClass = string;

export interface NumberOptions extends EntityOptionsCommon, MqttEntityOptions<MqttOptionsCommonW> {
    /** The type/class of the number to set the icon in the frontend. The device_class can be null. */
    device_class?: NumberDeviceClass;

    /** Minimum value. */
    min?: number;

    /** Maximum value. */
    max?: number;

    /** Control how the number should be displayed in the UI. Can be set to box or slider to force a display mode. */
    mode?: "auto" | "slider" | "box";

    /** Step value. Smallest value 0.001. */
    step?: number;

    /** Defines the unit of measurement of the sensor, if any. The unit_of_measurement can be null. */
    unit_of_measurement?: string;
}

type NumberServices = {
    set_value: [value: number];
}

/** HA's defaults for the range of a number (its MQTT number's too) */
const DEFAULT_MIN = 0;
const DEFAULT_MAX = 100;
const DEFAULT_STEP = 1;

/**
 * Number. `on_set_value` is called when HA sets it; without a handler the value is applied to `state`.
 * Works with both entity backends.
 */
export class TDNumber extends EntityClass<number, NumberServices, NumberOptions> {
    /** The HA domain */
    static domain = "number";

    static { this._defaultAutocleaner(); }

    protected optimistic_updates(): OptimisticUpdates<NumberServices> {
        return {
            set_value: (value) => { this.state = value },
        };
    }

    protected service_validators(): ServiceValidators<NumberServices> {
        return {
            set_value: (value) => requireInRange(value, "value", this.options?.min ?? DEFAULT_MIN, this.options?.max ?? DEFAULT_MAX),
        };
    }

    // #region MQTT encoding

    protected discovery_data() {
        const dd = super.discovery_data();
        Object.assign(dd, {
            ...discoveryPassOptions(this.options, [
                "device_class",
                "min",
                "max",
                "mode",
                "step",
                "unit_of_measurement",
            ]),
        })
        return dd;
    }

    handle_command(payload: any) {
        const value = parseNumberPayload(payload);
        if (value !== undefined) return this.invoke("set_value", [value]);
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties() {
        const o = this.options;
        return {
            ...super.ha_properties(),
            ...definedProperties({
                device_class: o?.device_class,
                mode: o?.mode,
                native_unit_of_measurement: o?.unit_of_measurement,
            }),
            native_min_value: o?.min ?? DEFAULT_MIN,
            native_max_value: o?.max ?? DEFAULT_MAX,
            native_step: o?.step ?? DEFAULT_STEP,
            native_value: this.state ?? null,
        };
    }

    protected ws_services(): WsServiceDecoders<NumberServices> {
        return {
            set_value: ({ value }) => [value],
        };
    }

    // #endregion
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDNumber extends CommandHandlers<NumberServices> { }
