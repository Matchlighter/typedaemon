## 0.9.0

# 0.9.0: Home Assistant entities without MQTT

## Highlights

- Entities can reach Home Assistant through the TypeDaemon integration, over HA's websocket, so MQTT is no longer required. This is the default when the integration is set up. See [Entity backends](https://matchlighter.github.io/typedaemon/guides/entities#entity-backends).
- 15 more entity types, including `media_player`, `todo`, `calendar`, `weather`, `valve` and `date`.
- You can write your own plugin types, as a local file or an npm package (experimental). See [Writing plugins](https://matchlighter.github.io/typedaemon/guides/plugins).
- Generated types now cover services, areas, floors and labels as well as entity IDs.
- Hold app restarts while you edit, from the dashboard or with `td hold`.
- New Storage and Cross-app calls pages in the dashboard.

## Upgrade notes

Update the TypeDaemon integration in Home Assistant along with TypeDaemon, then restart Home Assistant. From this version on the two don't have to match: TypeDaemon checks the integration's protocol version when it connects and warns if either needs updating.

### Entities

- Entities move from MQTT to the integration once TypeDaemon starts with it set up in Home Assistant and up to date. From then on they stay there. They keep their `entity_id`, history and customizations. Leave the `mqtt` plugin configured until your apps have started once on 0.9, so their old MQTT discovery is cleared. To stay on MQTT, set `entities`:

  ```ts
  plugins: {
      home_assistant: { type: "home_assistant", entities: "mqtt" },
  },
  ```

- Over the integration, entities are unavailable while TypeDaemon is disconnected, and MQTT-only options are ignored with a warning. A sensor doesn't expire (`expire_after`) and a binary sensor doesn't turn itself off (`off_delay`); do that in the app, or stay on MQTT.
- MQTT-only entity options moved under `mqtt`: `qos`, `retain`, `optimistic`, `encoding`, `expire_after`, `off_delay` and the `*_template` options. At the top level they are a type error and are ignored at runtime.

  ```ts
  // Before
  new ha.entity.binary_sensor("motion", { device_class: "motion", off_delay: 30, qos: 1 });
  // After
  new ha.entity.binary_sensor("motion", { device_class: "motion", mqtt: { off_delay: 30, qos: 1 } });
  ```

- `ha.entity.stream_camera` is removed. Use `ha.entity.camera` with `stream_source` (a URL, or a function for a URL that changes) and the integration. The camera's state is now a still image instead of the stream URL. HA creates a new entity, because the unique id changes from `td-<app>-stream_camera-<id>` to `td-<app>-camera-<id>`. Auto-clean removes old stream cameras that were registered with `auto_clean`.

  ```ts
  @ha.entity.camera({ id: "front_door", stream_source: "rtsp://cam.lan:554/main" })
  get front_door() { return this.last_snapshot; } // a Buffer, or undefined
  ```

- Sensors only default to `state_class: "measurement"` when they have a unit. Set `state_class` on a unitless numeric sensor to keep its long-term statistics.
- A command with neither an `on_<service>` handler nor an optimistic update now fails, for example a button with no `on_pressed`. A lock only offers `open` if `on_open` is set.
- Commands are checked against the entity's options, ranges and enabled features. One it can't accept, such as a light color without a matching option, logs an error; it used to be ignored or applied. If an automation sends such a command, add the option to the entity.
- A `switch` ignores MQTT payloads other than `ON` and `OFF`. Any other payload used to turn it off.
- Values of decorated getters and accessors are checked like assignments to `state`. A refused value is logged as the app's error.
- Entity `handle_command()` methods return a promise. If you override one, make it `async`, or use the `on_*` handlers instead (`on_select_option` on a select, `on_set_value` on a number or text).
- Apps that register entities get a diagnostic "Running" sensor on their device. To turn it off, set `system_entities: false` in the app's settings for the HA plugin:

  ```ts
  apps: {
      garden: { source: "./apps/garden", plugins: { home_assistant: { system_entities: false } } },
  },
  ```

### Helpers (`ha.input.*`)

- An accessor's default is only used when TypeDaemon creates the helper. It used to be stored in HA as the helper's `initial`, so HA reset the helper to it on every start. Existing helpers keep their current value, and the stored default is cleared when their app first starts on 0.9. If you want the reset, pass `initial` explicitly (HA only applies it at creation for `input_number`).
- A helper without a `name` is named by its id, also if you renamed it in HA. Set `name` to choose another.

### Generated types

- Generated types now augment [`ha-typegen`](https://www.npmjs.com/package/ha-typegen) instead of `@td`. If you augment the registries yourself, change `declare module "@td"` to `declare module "ha-typegen"`. Importing the types from `@td` still works.
- Registries you augment by hand are strict: unknown IDs are type errors. Add `interface HassTypegenConfig { loose: true }` to your `declare module "ha-typegen"` to keep the old behavior. The generated file already does this.
- If two Home Assistant plugins generate different fields for the same service, TypeScript reports TS2717. Limit one of them with `entity_types.service_domains` or `services: false`.
- The generated `tsconfig.json` had lost its `include`, so generated IDs fell back to `string`. With that fixed, your apps may show real type errors that were hidden before.

### Config and packaging

- Entries in `plugins` are type-checked against their plugin type's options.
- `dependencies` in the config are installed before plugins start.
- A built-in plugin `type` combined with `source` is an error.
- The npm package requires Node 22.15 or later and has an `exports` map. Extensionless deep imports need `.js`: `typedaemon/dist/x` becomes `typedaemon/dist/x.js`.

## Features

### Entity backends

- The HA plugin's `entities` option is `"mqtt"` or `"integration"`. Without it, TypeDaemon uses the integration once it has seen it working, and MQTT until then. If Home Assistant hasn't loaded the integration yet, apps start anyway and their entities are registered when it's there.
- Switching backends keeps each entity's `entity_id`, history and customizations, and carries over the device's name, area, labels and disabled state.
- With the integration, only the TypeDaemon instance that registered an entity can change or remove it. Its key is in `.typedaemon/instance_keys/`; keep it private.
- With the integration, a device is removed from HA once auto-clean has removed the last entity or device trigger on it.
- TypeDaemon doesn't send messages over HA's 4 MiB websocket limit, and logs an error instead. Keep camera images under about 3 MiB.

### Entities

- New on both backends: `date`, `time`, `datetime`, `valve`, `lawn_mower`, `notify`, `infrared_emitter` and `infrared_receiver`.
- New on the integration only: `todo`, `calendar`, `weather`, `geo_location`, `remote`, `media_player` (no media browsing yet) and `radio_frequency_transmitter`.
- `ha.entity.custom` works over the integration for domains TypeDaemon doesn't model, with `domain`, `ha_properties`, `services` and `on_<service>` handlers.
- `new ha.device(key, options)` creates a device for entities to belong to. An entity's `device` also accepts `"service"` (the app's own device, the default) and `"device"` (a regular device for the app).

  ```ts
  const pump = new ha.device("pump", { name: "Pump", manufacturer: "Acme" });

  export default class Garden extends Application {
      @ha.entity.switch({ device: pump })
      accessor pump_power = false;
  }
  ```

- With the integration, each app's own device is listed in HA under Services instead of Devices.
- `switch` has `on_turn_on` and `on_turn_off`, and `select` has `on_select_option`.
- A lock with a `code_format` passes the entered code to `on_lock`, `on_unlock` and `on_open`.
- `event.fire(type, attributes?)` puts `attributes` on the event's state.
- Over the integration, a scene's `on_pressed` gets the activation's `transition`. An `update` entity with the `specific_version` or `backup` option gets the user's choices in `on_install(options)`.

### Home Assistant types

- `ha.callService` suggests known services and types each one's data and target. Other service names still take untyped data.
- `ha.searchEntities` and `entity_types.labels` accept areas and labels by ID, name or alias, with an optional `id:` or `name:` prefix.

  ```ts
  await ha.callService("light.turn_on", { brightness: 128 }, { entity_id: "light.kitchen" });
  ha.searchEntities({ area: "Lounge", labels: ["climate", ["night", "away"]] });
  ```

- New `entity_types` options: `services` (default `true`) and `service_domains`.

### Plugins

- The `typedaemon/plugin` SDK is experimental and not covered by semver.
- A plugin entry can load its type from a local file with `source: "./plugins/foo.ts"`, or from an npm package listed in `dependencies` with `type` set to the package's name. With `watch: { source: true }`, a plugin restarts when its files change.
- `get_plugin("my_mqtt")` is typed from your config. `get_plugin(id, "mqtt")` returns that plugin type's API.
- App entries take `plugins: { <plugin id>: { ... } }`, per-app settings for a plugin.
- Plugin authors can send their plugin's errors to their own Sentry project. Users can override that with `plugins.<id>.sentry_dsn`, or turn it off with `null`.
- `sentry.enable_remote: false` drops every Sentry DSN you didn't set yourself, including TypeDaemon's default.
- Config files can import from `typedaemon` and `@td`, and use decorators.

### HTTP

- Apps can serve websockets with `http.ws(path)` or `@http.ws(path)`, under `/app/<uuid>/`. Sockets close with code 1001 when the app stops. If a handler throws, the error goes to the app's log and the socket closes with code 1011.

  ```ts
  @http.ws("/rooms/:room")
  onRoom(socket: WebSocket, req: WebSocketRequest) {
      socket.on("message", (msg) => socket.send(`${req.params.room}: ${msg}`));
  }
  ```

### Editing and the dashboard

- **Hold all** and **Hold restarts** in the dashboard, or `td hold [app]`, keep source and config changes from restarting apps. When you resume (`td resume [app]`), each changed app restarts once.
- The Storage page lists every app's store and every shared store. You can browse keys live and delete them.
- The Cross-app calls page shows waiting calls, with stuck ones first and a Cancel button, and recently finished ones with their arguments, result and timings. `dashboard.cross_call_history: { length, exclude }` sets how many finished calls are kept (default 250, 0 for none) and which apps or methods to skip.
- Inside Home Assistant, back, forward, reload and bookmarks work across HA and the dashboard, and an info button on entities opens HA's own popup.
- Entity lists tag `ha.input.*` helpers with `input`.
- Controls and labels are plainer, and the Overview's lifecycle events show one line per start or restart.

## Fixes

### Entities and Home Assistant

- Apps could start before Home Assistant's entities, devices and states had loaded, so lookups like `ha.entities[...]` in `initialize()` failed intermittently. Startup now waits for the first sync.
- Entities removed or renamed in HA lingered in TypeDaemon or logged `ha-mobx-store: entity update failed`.
- `event` entities didn't fire over MQTT.
- MQTT `image` entities gave HA the JSON state payload instead of the image URL.
- `persist_state` missed in-place changes to array and object state, such as `push`.
- A siren's optimistic commands dropped the app's own attributes.
- A water heater `set_temperature` with only a mode cleared the target temperature.
- Two device triggers with the same type and subtype on one device fired together. Registering the second now fails with an error.
- Errors thrown by async `on_<service>` handlers surfaced as unhandled rejections. They now go to the app's log.

### Helpers (`ha.input.*`)

- Helpers lost the value picked in HA whenever HA restarted.
- Helpers without a `name` failed to register once they existed in HA, so their state didn't sync.
- Removed helpers failed to auto-clean on every start.
- Assigning an `ha.input.boolean` or `ha.input.datetime` value called a service HA doesn't have.
- `ha.input.button` called its handler when its state loaded or HA restarted.

### Daemon

- MQTT reconnects retried immediately after the first failure instead of backing off.
- A second SIGTERM started shutdown again. It now force-quits.
- Changes to `watch`, and to `daemon.watch`'s app defaults, were ignored until the next restart. They now apply to running apps and plugins.
- An unknown plugin type crashed with a `TypeError`. The error now says what's wrong.
- Shared stores loaded by several apps at once are read once, and no app gets the store before it has been read.
- `current.plugin` is set in a plugin's constructor and `initialize()`, so their logs and Sentry errors name the plugin.
- Stack traces from TypeScript config files point at the TypeScript source.

### Dashboard

- Columns of the Entities table changed size while scrolling.
