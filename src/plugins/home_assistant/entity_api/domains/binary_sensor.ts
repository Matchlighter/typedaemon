
import { BooleanEntityClass, EntityOptionsCommon, HATemplate, MqttOptionsCommon, definedProperties, discoveryPassOptions } from "./base";

type BinarySensorDeviceClass = string;

export interface BinarySensorOptions extends EntityOptionsCommon {
    /** The type/class of the sensor to set the icon in the frontend. The device_class can be null. */
    device_class?: BinarySensorDeviceClass;

    /** Sends update events even if the value hasn’t changed. Useful if you want to have meaningful value graphs in history. */
    force_update?: boolean;

    // /** Defines a template to extract the value. If the template throws an error, the current state will be used instead. */
    // value_template?: HATemplate;

    // /** The payload that represents off state. If specified, will be used for both comparing to the value in the state_topic (see value_template and state_off for details) and sending as off command to the command_topic. */
    // payload_off?: string;

    // /** The payload that represents on state. If specified, will be used for both comparing to the value in the state_topic (see value_template and state_on for details) and sending as on command to the command_topic. */
    // payload_on?: string;

    /** MQTT discovery options. The integration entity backend ignores them (and warns) */
    mqtt?: MqttOptionsCommon & {
        /** If set, it defines the number of seconds after the sensor’s state expires, if it’s not updated. After expiry, the sensor’s state becomes unavailable. Default the sensors state never expires. */
        expire_after?: number;
        /** For sensors that only send on state updates (like PIRs), this variable sets a delay in seconds after which the sensor’s state will be updated back to off. */
        off_delay?: number;
    };
}

/** Works with both entity backends */
export class TDBinarySensor extends BooleanEntityClass<{}, BinarySensorOptions> {
    /** The HA domain */
    static domain = "binary_sensor";

    static { this._defaultAutocleaner(); }

    // #region MQTT encoding

    protected discovery_data() {
        const dd = super.discovery_data();
        Object.assign(dd, {
            ...discoveryPassOptions(this.options, ["device_class", "force_update"]),
            ...discoveryPassOptions(this.options?.mqtt, ["expire_after", "off_delay"]),
        })
        return dd;
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties() {
        return {
            ...super.ha_properties(),
            ...definedProperties({
                device_class: this.options?.device_class,
                force_update: this.options?.force_update,
            }),
            is_on: this.state ?? null,
        };
    }

    // #endregion
}
