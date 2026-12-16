import type { EntityBackendKind } from "../backends";
import { EntityClass } from "./base";

/** Options of `ha.entity.stream_camera` */
export interface StreamCameraOptions {
    /** URL HA fetches still images (snapshots/thumbnails) from. If unset, HA grabs stills from the stream. */
    still_image_url?: string;
}

/**
 * Camera with a live stream (RTSP/HLS/... URL), provided through the TypeDaemon companion integration
 * (`custom_components/typedaemon`) because MQTT cameras can't carry a stream. State is the stream URL (HA's `stream`
 * component handles HLS/WebRTC); attributes become the camera's extra state attributes.
 *
 * Needs the `integration` entity backend (the HA plugin's `entities` option). See `TDCamera` for an MQTT snapshot camera.
 */
export class TDStreamCamera extends EntityClass<string | undefined, {}, StreamCameraOptions> {
    /** The HA domain */
    static domain = "camera";
    /** @internal */
    static entity_kind = "stream_camera";
    /** @internal MQTT cameras can't carry a stream */
    static backend: EntityBackendKind = "websocket";

    static { this._defaultAutocleaner(); }

    protected ha_properties() {
        const stream_source = this.getState() || null;
        return {
            ...super.ha_properties(),
            stream_source,
            still_image_url: this.options?.still_image_url ?? null,
            supported_features: stream_source ? ["stream"] : [],
        };
    }
}
