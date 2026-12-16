import { RawStatePayload, omitDiscoveryKeys } from "..";
import { EntityClass, EntityOptionsCommon } from "./base";

export interface CameraOptions extends EntityOptionsCommon {
    /** Set to "b64" if the state is a base64-encoded string. If unset, the state must be raw image bytes. */
    image_encoding?: "b64";
    /**
     * Live stream URL (RTSP, HLS, or anything HA's `stream` integration accepts), which HA serves to the frontend as HLS
     * or WebRTC. A function is re-read whenever an observable it reads changes. Integration entity backend only.
     */
    stream_source?: string | (() => string | null | undefined);
    /** URL HA fetches stills from when no image is pushed. Integration entity backend only. */
    still_image_url?: string;
}

/** Raw image file contents (e.g. JPEG), or a base64 string when `image_encoding: "b64"` */
export type CameraImage = Buffer | Uint8Array | string;

/**
 * Websocket (integration) encoding of a camera: the pushed still (base64) and the stream. Stills come from the pushed
 * image, else `still_image_url`, else the stream.
 * @internal
 */
export function cameraProperties(props: { image: string | null, stream_source: string | null, still_image_url: string | null }) {
    return { ...props, supported_features: props.stream_source ? ["stream"] : [] };
}

/**
 * Camera. State is the current still image. Works with both entity backends:
 *
 * - MQTT: the image is published raw (not JSON) to a dedicated image topic; attributes go as JSON on the state topic.
 * - Integration: the image is sent base64-encoded with the entity's properties (so at most about 3 MiB: HA's websocket
 *   takes messages up to 4 MiB). Only this backend carries a live stream (`stream_source`) and `still_image_url`.
 *
 * Setting the state to `undefined` clears the image over the integration (HA falls back to `still_image_url` or the
 * stream); over MQTT HA keeps showing the last one.
 */
export class TDCamera extends EntityClass<CameraImage | undefined, {}, CameraOptions> {
    /** The HA domain */
    static domain = "camera";
    /** @internal */
    static websocket_only_options = ["stream_source", "still_image_url"] as const;

    static { this._defaultAutocleaner(); }

    // #region MQTT encoding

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
        if (this.backend.kind == "mqtt") this.mqttConn.publish(this.mqtt_image_topic, null as any, { retain: true });
    }

    // #endregion

    // #region Websocket (integration) encoding

    /** The image as base64, as the integration takes it */
    protected image_b64(): string | null {
        const image = this.getState();
        if (image == null) return null;
        if (typeof image == "string") return this.options?.image_encoding == "b64" ? image : Buffer.from(image).toString("base64");
        return Buffer.from(image.buffer, image.byteOffset, image.byteLength).toString("base64");
    }

    protected ha_properties() {
        const stream_source = this.options?.stream_source;
        return {
            ...super.ha_properties(),
            ...cameraProperties({
                image: this.image_b64(),
                stream_source: (typeof stream_source == "function" ? stream_source() : stream_source) || null,
                still_image_url: this.options?.still_image_url ?? null,
            }),
        };
    }

    // #endregion
}
