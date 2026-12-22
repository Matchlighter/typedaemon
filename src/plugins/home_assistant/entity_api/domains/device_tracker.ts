
import { EntityClass, EntityOptionsCommon, MqttEntityOptions, MqttOptionsCommon, definedProperties, discoveryPassOptions } from "./base";

export interface DeviceTrackerOptions extends EntityOptionsCommon, MqttEntityOptions<MqttOptionsCommon> {
    // /** The payload that represents the available state. */
    // payload_available?: string;

    // /** The payload value that represents the ‘home’ state for the device. */
    // payload_home?: string;

    // /** The payload that represents the unavailable state. */
    // payload_not_available?: string;

    // /** The payload value that represents the ‘not_home’ state for the device. */
    // payload_not_home?: string;

    // /** The payload value that will have the device’s location automatically derived from Home Assistant’s zones. */
    // payload_reset?: string;

    /** Attribute of a device tracker that affects state when being used to track a person. Valid options are gps, router, bluetooth, or bluetooth_le. */
    source_type?: "gps" | "router" | "bluetooth" | "bluetooth_le";
}

/**
 * Device tracker. State is `home`, `not_home`, a zone's name, or `by_gps` to let HA derive the location from the
 * `latitude`/`longitude`/`gps_accuracy` entries of `state_attrs`. Works with both entity backends (over MQTT the
 * coordinates aren't supported yet).
 */
export class TDDeviceTracker extends EntityClass<"home" | "not_home" | "by_gps" | (string & {}), {}, DeviceTrackerOptions> {
    /** The HA domain */
    static domain = "device_tracker";

    static { this._defaultAutocleaner(); }

    // TODO Support GPS Attrs
    // {
    //     "latitude": 32.87336,
    //     "longitude": -117.22743,
    //     "gps_accuracy": 1.2
    // }

    // #region MQTT encoding

    protected discovery_data() {
        const dd = super.discovery_data();
        Object.assign(dd, {
            ...discoveryPassOptions(this.options, [
                "source_type",
            ]),

            payload_reset: "by_gps",
        })
        return dd;
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties() {
        const attrs = this.state_attrs ?? {};
        return {
            ...super.ha_properties(),
            ...definedProperties({
                source_type: this.options?.source_type,
                latitude: attrs.latitude,
                longitude: attrs.longitude,
                location_accuracy: attrs.gps_accuracy,
            }),
            location_name: this.state == null || this.state == "by_gps" ? null : this.state,
        };
    }

    // #endregion
}
