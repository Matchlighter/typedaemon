# Cameras

`ha.entity.camera`'s state is a still image: the image bytes (a `Buffer` or `Uint8Array`), or a base64 string with `image_encoding: "b64"`. HA shows the last image pushed. This works over both backends.

With the integration backend (`entities: "integration"`), a camera also takes these options, including a live stream:

- `stream_source`: a stream URL (RTSP, HLS, or anything HA's `stream` integration accepts), which HA serves to the frontend as HLS or WebRTC. Pass a function to have a URL that changes: it is read again whenever an observable it reads changes.
- `still_image_url`: a URL HA fetches stills from.
- `content_type`: the MIME type of the stills, eg `"image/png"`. Default `"image/jpeg"`.

Stills come from the pushed image if there is one, then from `still_image_url`, then from the stream. Over MQTT these options are ignored, with a warning in the app's log. Setting the state to `undefined` clears the image over the integration; over MQTT HA keeps showing the last one.

```ts
@ha.entity.camera({ id: "front_door", name: "Front Door", stream_source: "rtsp://cam.lan:554/main" })
get front_door() {
    return this.last_snapshot; // a Buffer, or undefined until there is one
}
```

Over the integration, the image travels base64-encoded inside a websocket message, and HA closes the connection on a message over 4 MiB. TypeDaemon doesn't send a larger one and logs an error instead, so keep images under about 3 MiB. Every change to the camera's attributes or name sends the image again.

HA doesn't share devices across integrations, so a camera created over the integration sits on a TypeDaemon-integration device that mirrors the app's device, not on the app's MQTT device.

## `stream_camera` (deprecated)

`ha.entity.stream_camera` is the older stream camera. Its state is the stream URL, and it always uses the integration, whatever the `entities` option says. It still works, but new code should use `camera` with `stream_source`. Switching an existing one to `camera` gives it a new HA unique id (`td-<app>-camera-<id>` instead of `td-<app>-stream_camera-<id>`), so HA creates a new entity and auto-clean removes the old one.
