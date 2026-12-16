import type { EntityBackendKind } from "../backends";
import { EntityClass } from "./base";
import { cameraProperties } from "./camera";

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
 * Always uses the `integration` entity backend, whatever the HA plugin's `entities` option says.
 *
 * @deprecated Use `ha.entity.camera` with the `stream_source` option (a function for a URL that changes) on the
 * integration entity backend. Its state is a still image instead of the stream URL, and its HA unique id differs
 * (`td-<app>-camera-<id>` instead of `td-<app>-stream_camera-<id>`).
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
        return {
            ...super.ha_properties(),
            ...cameraProperties({ image: null, stream_source: this.getState() || null, still_image_url: this.options?.still_image_url ?? null }),
        };
    }
}
