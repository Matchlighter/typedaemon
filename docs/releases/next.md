# Next release

## Changes

- A `@resumable` holding a Home Assistant object from the plugin's store, such as `ha.states["light.kitchen"]` or a device, can now be saved: the object is stored as a reference and comes back as the live object after the restart. Before, holding one stopped the resumable from being saved.

- The Home Assistant store package was renamed from `@matchlighter/ha-mobx-store` to `ha-mobx-store`. If your app imports types from it, change the import to `ha-mobx-store`.

- Function declarations inside a `@resumable` method keep their `name` (it used to come out as `_name`).

- `wait(expr, { for })` inside a `@resumable` now keeps its progress across a restart: if the condition is still true when resumed, the time it already held counts. Before, the hold started over.

- `light` entities accept `color_temp_kelvin`, `min_kelvin` and `max_kelvin`. With `color_temp_kelvin: true`, `color_temp` is in Kelvin in commands and state.

- A `light`'s published brightness is clamped to `0..brightness_scale` (default 255).

- Schedule strings now accept timezone names with underscores or three parts, such as `"7:00 AM America/Los_Angeles"` or `"7:00 AM America/Argentina/Buenos_Aires"`. Before, they failed to parse.

- Changing the `http` plugin's `port` now takes effect right away: the server listens on the new port and apps keep their routes. Before, it needed a restart.

- An MQTT plugin with `system_topic: false` no longer opens an extra broker connection of its own that it never used.

- `ApplicationReference.uuid` (from `get_app(id)`) is renamed to `id`. It always held the app's id, its key in `apps`, not the app's configured `uuid`.

- If an app is still starting 30 seconds after TypeDaemon began starting apps, a warning names it. Boot itself still does not wait for apps.

- `@script({ shutdown: "wait" })` no longer holds an app's stop forever. A run still going after `script_wait_timeout` seconds (default 30) is cancelled like `kill`, with a warning in the app's log. Set it per app entry, or for every app with `daemon.script_wait_timeout`. Before this, one hung run left the app stuck in `stopping`, which also blocked hot reload and restarts after a config change.

```ts
// typedaemon_config.ts
export default {
  daemon: { script_wait_timeout: 60 },
  apps: {
    slow_shutdown: { source: "apps/slow.ts", script_wait_timeout: 120 },
  },
};
```

- `@script` now defaults to `shutdown: "wait"`. Before, a script without `shutdown` was abandoned when its app stopped: its runs were neither cancelled nor saved, and a run waiting on `sleep` or `wait` never continued. Set `shutdown: "kill"` to keep a fast stop.

- A call to a `kill` or `wait` script while its app is stopping still returns `false`, and now also logs a warning saying the call was dropped.

- `ha.webhook` now uses the TypeDaemon companion integration instead of the Node-RED companion integration. [Install](https://matchlighter.github.io/typedaemon/guides/home-assistant#companion-integration) or update the TypeDaemon integration in HA; Node-RED's is no longer needed for webhooks. New `local_only` option limits a webhook to requests from the local network.
