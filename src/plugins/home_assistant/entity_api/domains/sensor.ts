
import { action, observable } from "mobx";

import { EntityClass, EntityOptionsCommon, HATemplate, MqttOptionsCommon, definedProperties, discoveryPassOptions } from "./base";

type SensorDeviceClass = string;

/** Device classes whose state isn't numeric; HA rejects any `state_class` with these */
const NON_NUMERIC_DEVICE_CLASSES = ["date", "enum", "timestamp"];

export interface SensorOptions extends EntityOptionsCommon {
    /** The type/class of the sensor to set the icon in the frontend. The device_class can be null. */
    device_class?: SensorDeviceClass;

    /** Sends update events even if the value hasn’t changed. Useful if you want to have meaningful value graphs in history. */
    force_update?: boolean;

    /** The number of decimals which should be used in the sensor’s state after rounding. */
    suggested_display_precision?: number;

    /**
     * The state_class of the sensor. Defaults to `measurement` when `unit_of_measurement` is set (HA then requires a numeric
     * state), except for non-numeric device classes (date, enum, timestamp). Set it for a unitless numeric sensor to get
     * long-term statistics.
     */
    state_class?: "measurement" | "total" | "total_increasing";

    /** Defines the units of measurement of the sensor, if any. The unit_of_measurement can be null. */
    unit_of_measurement?: string;

    // /** Defines a template to extract the value. If the template throws an error, the current state will be used instead. */
    // value_template?: HATemplate;

    /** MQTT discovery options. The integration entity backend ignores them (and warns) */
    mqtt?: MqttOptionsCommon & {
        /** If set, it defines the number of seconds after the sensor’s state expires, if it’s not updated. After expiry, the sensor’s state becomes unavailable. Default the sensors state never expires. */
        expire_after?: number;
        /** Defines a template to extract the last_reset. Available variables: entity_id. The entity_id can be used to reference the entity’s attributes. */
        last_reset_value_template?: HATemplate;
    };
}

/** `timestamp`/`date` sensors take a `Date` (or ISO string); `null` = unknown. Works with both entity backends. */
export class TDSensor extends EntityClass<number | string | Date | null, {}, SensorOptions> {
    /** The HA domain */
    static domain = "sensor";

    static { this._defaultAutocleaner(); }

    /**
     * Start of the current meter cycle, published as HA's `last_reset` (`state_class: "total"` only).
     * Unset: HA keeps the `last_reset` it already has. Set it with {@link updateWithReset}.
     */
    @observable accessor last_reset: Date | undefined;

    /** The state class to advertise: the option, else `measurement` for a sensor with a unit, unless the device class isn't numeric */
    private get effective_state_class() {
        const numeric = this.options?.unit_of_measurement != null && !NON_NUMERIC_DEVICE_CLASSES.includes(this.options?.device_class);
        return this.options?.state_class || (numeric ? "measurement" : undefined);
    }

    /** Set the value and start a new meter cycle at `at` (`state_class: "total"` sensors), in one state update */
    @action
    updateWithReset(value: number, at = new Date()) {
        this.state = value;
        this.last_reset = at;
    }

    // #region MQTT encoding

    protected discovery_data() {
        const dd = super.discovery_data();
        const state_class = this.effective_state_class;
        Object.assign(dd, {
            ...discoveryPassOptions(this.options, [
                "device_class",
                "force_update",
                "suggested_display_precision",
                "unit_of_measurement",
            ]),

            ...discoveryPassOptions(this.options?.mqtt, ["expire_after"]),
            ...(state_class ? { state_class } : {}),
        })
        // HA only accepts last_reset_value_template together with state_class "total".
        if (state_class === "total") {
            dd.last_reset_value_template = this.options?.mqtt?.last_reset_value_template
                ?? "{{ value_json.last_reset or state_attr(entity_id, 'last_reset') }}";
        }
        return dd;
    }

    protected getStateFields() {
        // Read by last_reset_value_template; null falls back to HA's current last_reset
        return { last_reset: this.last_reset?.toISOString() ?? null };
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties() {
        const o = this.options;
        const value = this.state;
        return {
            ...super.ha_properties(),
            ...definedProperties({
                device_class: o?.device_class,
                state_class: this.effective_state_class,
                native_unit_of_measurement: o?.unit_of_measurement,
                suggested_display_precision: o?.suggested_display_precision,
                force_update: o?.force_update,
                last_reset: this.last_reset?.toISOString(),
            }),
            // Dates travel as ISO 8601 (the integration parses them for `timestamp`/`date` sensors)
            native_value: value instanceof Date ? value.toISOString() : value ?? null,
        };
    }

    // #endregion
}
