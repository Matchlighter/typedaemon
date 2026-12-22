import { RawStatePayload, omitDiscoveryKeys } from "..";
import type { EntityBackendKind } from "../backends";
import { EntityClass, EntityOptionsCommon, MqttEntityOptions, MqttOptionsCommon } from "./base";

export interface CameraOptions extends EntityOptionsCommon, MqttEntityOptions<MqttOptionsCommon> {
    /** Set to "b64" if the state is a base64-encoded string. If unset, the state must be raw image bytes. */
    image_encoding?: "b64";
    /**
     * Live stream URL (RTSP, HLS, or anything HA's `stream` integration accepts), which HA serves to the frontend as HLS
     * or WebRTC. A function is re-read whenever an observable it reads changes. Integration entity backend only.
     */
    stream_source?: string | (() => string | null | undefined);
    /** URL HA fetches stills from when no image is pushed. Integration entity backend only. */
    still_image_url?: string;
    /** MIME type of the stills (pushed or from `still_image_url`), eg `"image/png"`. Default `"image/jpeg"`. Integration entity backend only. */
    content_type?: string;
}

/** Raw image file contents (e.g. JPEG), or a base64 string when `image_encoding: "b64"` */
export type CameraImage = Buffer | Uint8Array | string;

/**
 * Camera. State is the current still image. Works with both entity backends:
 *
 * - MQTT: the image is published raw (not JSON) to a dedicated image topic; attributes go as JSON on the state topic.
 * - Integration: the image is sent base64-encoded with the entity's properties, only when it changes (so at most about
 *   3 MiB: HA's websocket takes messages up to 4 MiB). Only this backend carries a live stream (`stream_source`),
 *   `still_image_url` and `content_type`.
 *
 * Setting the state to `undefined` clears the image over the integration (HA falls back to `still_image_url` or the
 * stream); over MQTT HA keeps showing the last one.
 */
export class TDCamera extends EntityClass<CameraImage | undefined, {}, CameraOptions> {
    /** The HA domain */
    static domain = "camera";
    /** @internal */
    static websocket_only_options = ["stream_source", "still_image_url", "content_type"] as const;
    /** @internal */
    static ws_retained_properties = ["image"] as const;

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

    /** The last image encoded, so a change to anything else doesn't encode it again */
    private _encoded?: { image: CameraImage, encoding: string | undefined, b64: string };

    /** The image as base64, as the integration takes it */
    protected image_b64(): string | null {
        const image = this.getState();
        if (image == null) return null;
        const encoding = this.options?.image_encoding;
        if (this._encoded?.image !== image || this._encoded.encoding !== encoding) {
            const b64 = typeof image == "string"
                ? (encoding == "b64" ? image : Buffer.from(image).toString("base64"))
                : Buffer.from(image.buffer, image.byteOffset, image.byteLength).toString("base64");
            this._encoded = { image, encoding, b64 };
        }
        return this._encoded.b64;
    }

    protected ha_properties() {
        // Stills come from the pushed image, else `still_image_url`, else the stream
        const option = this.options?.stream_source;
        const stream_source = (typeof option == "function" ? option() : option) || null;
        return {
            ...super.ha_properties(),
            image: this.image_b64(),
            stream_source,
            still_image_url: this.options?.still_image_url ?? null,
            content_type: this.options?.content_type ?? null,
            supported_features: stream_source ? ["stream"] : [],
        };
    }

    // #endregion
}

/**
 * Removes the HA cameras of the removed `ha.entity.stream_camera` (0.8 and earlier) that apps registered with auto-clean
 * and no longer declare: their autoclean entries name its cleaner, its unique ids (`td-<app>-stream_camera-<id>`) and,
 * if they predate entries recording a backend, none. Not an entity apps can declare.
 * @internal
 */
class TDLegacyStreamCamera extends TDCamera {
    /** @internal */
    static entity_kind = "stream_camera";
    /** @internal It was integration-only */
    static backend: EntityBackendKind = "websocket";

    static { this._defaultAutocleaner(); }
}
