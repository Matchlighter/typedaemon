import type { EntityBackendKind } from "../backends";
import { RawStatePayload, omitDiscoveryKeys } from "..";
import { EntityClass, EntityOptionsCommon } from "./base";

export interface CameraOptions extends EntityOptionsCommon {
    /** Set to "b64" if the state is a base64-encoded string. If unset, the state must be raw image bytes. */
    image_encoding?: "b64";
}

/** Raw image file contents (e.g. JPEG), or a base64 string when `image_encoding: "b64"` */
export type CameraImage = Buffer | Uint8Array | string;

/**
 * MQTT Camera. State is the current image; it's published raw (not JSON) to a dedicated image topic.
 * State attributes are published as JSON on the regular state topic.
 */
export class TDCamera extends EntityClass<CameraImage | undefined, {}, CameraOptions> {
    /** The HA domain */
    static domain = "camera";
    /** Only has an MQTT encoding */
    static backend: EntityBackendKind = "mqtt";

    static { this._defaultAutocleaner(); }

    protected get mqtt_image_topic() {
        return `${this.mqtt_topic}/image`;
    }

    protected command_keys(): string[] {
        return [];
    }

    protected discovery_data() {
        const dd = super.discovery_data();
        // Camera's `topic` carries image bytes; HA has no state/command topics for it
        omitDiscoveryKeys(dd, "state_topic", "value_template", "command_topic");
        dd.topic = this.mqtt_image_topic;
        if (this.options?.image_encoding) dd.image_encoding = this.options.image_encoding;
        return dd;
    }

    protected _publishState(v: RawStatePayload<CameraImage | undefined>): void {
        const { state, ...rest } = v;
        if (state != null) {
            this.mqttConn.publish(this.mqtt_image_topic, state as any, { retain: true });
        }
        // Attributes only; the image never goes through the JSON topic
        super._publishState(rest as any);
    }

    async _destroy() {
        await super._destroy();
        this.mqttConn.publish(this.mqtt_image_topic, null as any, { retain: true });
    }
}
