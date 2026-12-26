# Entities

Apps can create their own entities in Home Assistant: sensors that report something the app computes, switches and selects that HA can change, buttons that run app code, and more.

There are two families:

- **Entities** (`ha.entity.*`) are created by TypeDaemon, and the state lives in TypeDaemon. They reach HA through one of two [backends](#entity-backends): MQTT discovery or the TypeDaemon integration.
- **Helpers** (`ha.input.*`, `ha.button`) are HA's own `input_*` helpers, created through the websocket API. They don't need MQTT or the integration. The state lives in HA, and TypeDaemon keeps it in sync with your property.

The [`ha`](/api/variables/_td.ha) reference lists every entity class and its options. Options follow the field names of HA's MQTT discovery docs.

## Decorators

The quickest way to create an entity is to decorate a class member. The decorator registers the entity when the app starts and keeps it in sync after that.

```ts
import { Application, ha } from "@td";

export default class Garage extends Application {
    // Read-only: a sensor that follows a getter
    @ha.entity.sensor({ id: "open_minutes", name: "Garage open minutes", unit_of_measurement: "min" })
    get open_minutes() {
        const s = ha.states["cover.garage_door"];
        if (s?.state != "open") return 0;
        return Math.round((Date.now() - new Date(s.last_changed).getTime()) / 60000);
    }

    @ha.entity.binary_sensor({ id: "door_open", name: "Garage door open", device_class: "garage_door" })
    get door_open() {
        return ha.states["cover.garage_door"]?.state == "open";
    }

    // Read/write: HA can change it; the accessor holds the value
    @ha.entity.switch({ id: "auto_close", name: "Garage auto-close" })
    accessor auto_close = true;

    @ha.entity.select({ id: "mode", name: "Garage mode", options: ["normal", "away", "party"] })
    accessor mode = "normal";

    @ha.entity.number({ id: "close_after", name: "Close after", min: 5, max: 120, step: 5, unit_of_measurement: "min" })
    accessor close_after = 20;

    // A button that calls the method when pressed
    @ha.entity.button({ id: "close", name: "Close garage" })
    close() {
        ha.callService("cover.close_cover", {}, { entity_id: "cover.garage_door" });
    }

    // Helpers are created in HA directly and need neither MQTT nor the integration
    @ha.input.boolean({ name: "Garage notifications" })
    accessor notifications: "on" | "off" = "on";

    @ha.input.number({ name: "Garage light timeout", min: 1, max: 30 })
    accessor light_timeout = 5;
}
```

How the kinds of member behave:

- **Getters** (read-only domains, such as `sensor`) become MobX `computed` values. The entity updates whenever an observable the getter reads changes: here, `ha.states["cover.garage_door"]`. You can also decorate an `accessor` and assign to it.
- **Accessors** on read/write domains (such as `switch`) are observable. Assign to the accessor to update HA. When HA changes the entity, the accessor is updated. Other code can react to it like any observable, for example with [`when`](./home-assistant#when).
- **Methods** (such as `button`'s) become the entity's handler: they run when HA calls the entity's service (a press, an activation), with the service's arguments. `ha.button` (an `input_button` helper) works the same way.
- **Helper accessors** (`ha.input.boolean`, `number`, `text`, `select`, `datetime`) read and write the helper's state in HA. The accessor's default (`= 5`) is only set when TypeDaemon creates the helper; after that, HA keeps the value, including over restarts.

Which form a domain takes is in the [domain table](#domains). A decorated value goes through the same checks as an assignment to the entity's `state`: a value the domain refuses is logged as the app's error and not sent.

`id` defaults to the member name. For entities it is combined with the app's `uuid` to form the entity's unique ID, so ids only need to be unique within an app. `name` sets the friendly name and, unless you give an `object_id`, the entity ID that HA picks. With `object_id: "lamp"` on a switch, TypeDaemon asks HA for `switch.lamp` (sent as `default_entity_id`, plus `object_id` for older HA). This only applies when HA first creates the entity; HA may add a suffix on a clash.

Helpers are different: the id becomes the entity ID directly (`input_boolean.notifications` above), so it has to be unique across HA. If a helper with that id already exists, TypeDaemon links to it and updates its settings; otherwise it creates one. Set `existing: true` to only link to an existing helper and never create one.

A helper's `initial` option is HA's own setting: HA resets the helper to it each time HA starts, dropping the value picked since. Use it only if you want that; for a starting value, use the accessor's default. `input_number` is the exception: HA only uses its `initial` when the helper is created.

## Creating entities in code

Every entity type is also a class. Create it with `new` and register it with [`ha.registerEntity`](/api/variables/_td.ha). This suits entities you only know about at runtime:

```ts
import { Application, ha, lifecycle } from "@td";

const ZONES = ["front", "back", "side"];

export default class Sprinklers extends Application {
    @lifecycle.on_started
    async create_entities() {
        const device = new ha.device("controller", { name: "Sprinkler controller", manufacturer: "DIY" });

        for (const zone of ZONES) {
            const sw = new ha.entity.switch(`zone_${zone}`, { name: `Sprinkler ${zone}`, device });
            sw.on_turn_on = () => { sw.state = true; };
            sw.on_turn_off = () => { sw.state = false; };
            await ha.registerEntity(sw, { auto_clean: true, persist_state: true });
        }

        const fan = new ha.entity.fan("attic_fan", { name: "Attic fan", percentage: true });
        fan.on_turn_on = () => { fan.state = true; };
        fan.on_turn_off = () => { fan.state = false; };
        fan.on_set_percentage = (pct) => { fan.percentage = pct; fan.state = pct > 0; };
        await ha.registerEntity(fan, { auto_clean: true });
    }
}
```

Commands from HA go to the entity's handlers. Most domains (switch, fan, climate, cover, lock, vacuum and others) have one `on_<service>` handler per HA service, as with `on_set_percentage` above. When a handler isn't set, most domains apply the command optimistically so HA shows the change. A command with neither a handler nor an optimistic update (a button press, a lock's `lock`) fails with an error, so HA doesn't report it as done. A lock only offers `open` if `on_open` is set when it registers. The domains are listed [below](#domains).

`light`'s `on_turn_on(params)` receives `brightness`, `color`, `color_temp` (mireds, or Kelvin with the `color_temp_kelvin` option), `effect`, `transition`, `flash` and `white` on both backends. Unhandled commands update `state`, `brightness`, `color`, `color_temp`, `color_mode` and `effect`. Over MQTT the light uses HA's JSON schema; over the integration, TypeDaemon sets HA's light properties directly.

A lock with a `code_format` passes the code the user entered to `on_lock`, `on_unlock` and `on_open`, on both backends. A scene's `on_pressed(transition?)` gets the activation's transition (in seconds) over the integration only, since HA's MQTT scene doesn't send it. An event's `fire(type, attributes?)` puts `attributes` on the event entity's state. An update's `on_install(options?)` gets HA's chosen `version` and `backup` over the integration, when the `specific_version` / `backup` options are set; over MQTT those options are ignored with a warning (HA's MQTT update can't carry them) and `options` is not passed.

To change a select's options after creating it, call `set_options()`. Once the entity is registered, it updates HA too, on both backends:

```ts
await select.set_options(["low", "high"]);
```

The classes can be extended, to give an entity methods and handlers of its own:

```ts
class SceneSelect extends ha.entity.select {
    on_select_option = (option: string) => {
        this.state = option;
        ha.callService("scene.turn_on", {}, { entity_id: `scene.${option}` });
    };
}

const scenes = new SceneSelect("scenes", { options: ["evening", "movie"] });
await ha.registerEntity(scenes);
```

### Domains

Each `ha.entity.*` class, which [backends](#entity-backends) it works over, and its [decorator](#decorators) form, if it has one. A class with more to say links to its own page:

| Domain | Backends | Decorator |
| --- | --- | --- |
| `alarm_control_panel` | both | |
| `binary_sensor` | both | getter/accessor |
| `button` | both | method (pressed) |
| [`calendar`](./entities/calendar) | integration | |
| [`camera`](./entities/camera) | both (a live stream needs the integration) | getter/accessor (image) |
| `climate` | both | |
| `cover` | both | |
| [`custom`](./entities/custom) | both | |
| [`date`](./entities/date-time) | both | accessor (read/write, `YYYY-MM-DD`) |
| [`datetime`](./entities/date-time) | both | accessor (read/write, `Date`) |
| `device_tracker` | both | getter/accessor |
| `device_trigger` | both | |
| `event` | both | |
| `fan` | both | |
| [`geo_location`](./entities/geo-location) | integration | getter/accessor (`{ distance, latitude, longitude }`) |
| `humidifier` | both | |
| `image` | both | getter/accessor |
| [`infrared_emitter`](./entities/infrared) | both | method (send command) |
| [`infrared_receiver`](./entities/infrared) | both | |
| `lawn_mower` | both | accessor (read/write activity) |
| `light` | both | |
| `lock` | both | |
| [`media_player`](./entities/media-player) | integration | |
| [`notify`](./entities/notify) | both | method (send_message) |
| `number` | both | accessor (read/write) |
| [`radio_frequency_transmitter`](./entities/radio-frequency) | integration | method (send command) |
| [`remote`](./entities/remote) | integration | method (send_command) |
| `scene` | both | method (activated) |
| `select` | both | accessor (read/write) |
| `sensor` | both | getter/accessor |
| `siren` | both | |
| `switch` | both | accessor (read/write) |
| `tag` | both | |
| `text` | both | accessor (read/write) |
| [`time`](./entities/date-time) | both | accessor (read/write, `HH:MM:SS`) |
| [`todo`](./entities/todo) | integration | |
| `update` | both | |
| `vacuum` | both | |
| `valve` | both | accessor (read/write state) |
| `water_heater` | both | |
| [`weather`](./entities/weather) | integration | getter/accessor (`WeatherState`) |

## Entity backends

The Home Assistant plugin's `entities` option picks how `ha.entity.*` entities reach HA:

```ts
plugins: {
    home_assistant: { type: "home_assistant", entities: "integration" },
    mqtt: { type: "mqtt" }, // only needed if an app uses an MQTT entity
},
```

| | `mqtt` | `integration` |
| --- | --- | --- |
| Transport | [MQTT discovery](https://www.home-assistant.io/integrations/mqtt/#mqtt-discovery) | HA's websocket, through the [companion integration](./home-assistant#companion-integration) |
| Needs | `mqtt` plugin, HA's MQTT integration | The companion integration, installed and added in HA |
| While TypeDaemon is disconnected | Availability is published over MQTT | Entities are unavailable |
| `mqtt` options (`qos`, `retain`, `optimistic`, `encoding`, `expire_after`, `off_delay`, `command_template`, ...) | Used | Ignored, with a warning in the log |
| Integration-only options (an update's `specific_version` and `backup`) | Ignored, with a warning in the log | Used |

Without the `entities` option, TypeDaemon uses the integration once it has seen it set up in HA, in a version this TypeDaemon can use. It remembers that: from then on entities stay on the integration, also when HA hasn't loaded it (HA is still starting, for example). Until then it uses MQTT, if TypeDaemon has the `mqtt` plugin and HA has the MQTT integration. The backend is picked once per TypeDaemon start, the same for all apps, so restart TypeDaemon after setting up the integration.

An app doesn't have to wait for the integration. If it's missing or not loaded when an entity registers, the app carries on, its log says why, and TypeDaemon keeps retrying until the entity is in HA. If you remove the integration for good, set `entities: "mqtt"` to move the entities to MQTT.

::: warning Changed in 0.9
Before 0.9, entities always used MQTT. If you have both set up, they now move to the integration, keeping their `entity_id` (see [Switching backends](#switching-backends)). To stay on MQTT, set `entities: "mqtt"`.
:::

Options that only HA's MQTT discovery reads go under the entity's `mqtt` option:

```ts
const motion = new ha.entity.binary_sensor("motion", { device_class: "motion", mqtt: { off_delay: 30, qos: 1 } });
```

::: warning Changed in 0.9
Before 0.9 these options sat at the top level (`{ off_delay: 30 }`). Move them under `mqtt`.
:::

`mqtt.optimistic` is HA's MQTT flag: HA shows a command's result without waiting for TypeDaemon to publish the new state. TypeDaemon's own optimistic updates, where an unhandled command updates the entity's state, are a separate thing and work on both backends. HA's MQTT integration implements `mqtt.expire_after` (sensor and binary sensor) and `mqtt.off_delay` (binary sensor), so over the integration a sensor never expires and a binary sensor doesn't turn itself off. Do that in the app if you need it.

Your code is the same with either backend: the same classes, options, `on_<service>` handlers and optimistic updates. Handlers get the same arguments, and both backends check HA's calls the same way. A call the entity can't take (a preset mode that isn't in `preset_modes`, a brightness out of range, a feature that isn't enabled) fails with an error: over the integration HA shows it to the caller, over MQTT the app log records it.

These checks are stricter than in earlier releases. Commands that TypeDaemon used to ignore over MQTT, such as a light color without a matching option, now fail and are logged. If one of your automations sends such a command, give the entity the option or expect the error.

### Classes with one transport

Classes marked "integration" in the [domain table](#domains) always use the integration, whatever the `entities` option says. A camera's live stream also needs the integration (see [Cameras](./entities/camera)).

If an app's other entities use MQTT (`entities: "mqtt"`), its integration-only entities end up on a second app device: HA doesn't share a device between the MQTT integration and TypeDaemon's. The app's ["Running" sensor](#devices) is only on the MQTT one. Use the integration for all of them to keep them on one device.

Everything else works over both, including [`custom`](./entities/custom), `device_trigger` and `tag`. A device's triggers are told apart by `type` and `subtype`, so registering a second `device_trigger` with the same pair on one device (the app's by default) fails with an error naming the clash, instead of both firing together. This holds on both backends. MQTT is only required when an app uses an MQTT entity: with the integration, you can leave the MQTT plugin out. Registering an MQTT entity without the MQTT plugin fails with an error in the app's log.

### Upgrading

Entities over the integration need the companion integration from 0.9 or later. When upgrading from 0.8, update it along with TypeDaemon and restart HA. After that the two don't have to be the same release: TypeDaemon [checks the integration's protocol version](./home-assistant#companion-integration) and warns if either needs updating.

### Switching backends

Change `entities` and restart TypeDaemon. Each entity moves to the other backend and keeps its `entity_id` and your customizations in HA (name, area, labels, disabled/hidden state, history). The two backends use different HA devices; your customizations of the old device (name, area, labels, disabled) are copied to the new one, unless it already has its own. Some limits:

- TypeDaemon remembers which backend each entity was created on, auto-cleaned or not. Before 0.9 it only recorded auto-cleaned ones, so when you upgrade with the `mqtt` plugin configured, it takes an entity it has no record of as one from MQTT and moves it too. Keep the plugin until the app has started once on 0.9; without it, the old MQTT discovery stays on the broker.
- MQTT discovery has no service devices, so switching from the integration to MQTT turns the app's device (and any device you made a service) back into a regular device. Switching back makes it a service again.
- If TypeDaemon can't remove an entity from the old backend after moving it (eg MQTT is unreachable), it retries for about half a minute, then again at each app start until it works, even if you switch again in the meantime. Until then, HA may pick up the old MQTT discovery again and show a duplicate, which goes away once the removal succeeds.

With the integration, HA lets only the TypeDaemon instance that registered an entity change or remove it. The instance proves this with an owner key, a file per HA plugin in `.typedaemon/instance_keys/`. Whoever holds that key can manage every entity the instance registered through that HA plugin, so keep it private and don't copy it to another TypeDaemon instance.

## Registration options

`registerEntity` (and the decorators) accept:

- **`auto_clean`**: remember the entity, and remove it from HA if the app starts and doesn't register it again. Decorator entities are auto-cleaned by default, so deleting a decorated member removes its entity once the app restarts. Code-created entities aren't, unless you pass `auto_clean: true`.
- **`persist_state`**: save the entity's state and attributes with the app's [persisted data](./resumable#persistence) and restore them at the next start. A state changed in place (a to-do list's `push()`) is saved too. Useful for code-created entities whose state isn't derived from anything else.

```ts
const select = new ha.entity.select("abc", { options: ["a", "b", "c"] });
ha.registerEntity(select, { persist_state: true });
```

This snippet is taken from [`script_app.ts`](https://github.com/Matchlighter/typedaemon/blob/master/skel/applications/script_app.ts).

## Devices

Each entity belongs to a device in HA. By default that is the app's own device, a service device (HA lists it under Services rather than Devices) named after the app's `human_name`. `ha.application_device` returns it.

Once an app registers an entity, TypeDaemon also puts a diagnostic "Running" binary sensor on the app's device. That way the app's device always exists in HA, and devices connected through it can link to it. It's auto-cleaned like a decorator's entity when the app's first entity comes during startup; when it comes later, its auto-clean status is left as it was, so it isn't removed and recreated on every start. The app's `system_entities` setting for the HA plugin changes this: `"always"` creates it as the app starts, even if the app registers no entities, and `false` turns it off. The default is `"lazy"`.

```ts
apps: {
    garden: {
        source: "./apps/garden",
        plugins: { home_assistant: { system_entities: "always" } },
    },
},
```

To group entities under a device of your own, create one with `new ha.device(key, options)` and pass it as the entity's `device` option, as in the sprinkler example. Create it anywhere in the app's code: at module level, in decorator options, or in a method.

```ts
const pump = new ha.device("pump", { name: "Pump", manufacturer: "Acme", model: "P-100" });

export default class Garden extends Application {
    @ha.entity.switch({ device: pump })
    get pump_power() { return this.running; }
}
```

The options are HA's device fields (`name`, `manufacturer`, `model`, `sw_version`, `configuration_url`, `connections`) and:

- `entry_type`: `"device"` (default) or `"service"`.
- `via_device`: the device this one is connected through. A regular device defaults to the app's device, so HA shows it as connected via the app. Pass another device, or `null` for none.
- `scoped_identifiers`: identifiers scoped to the app instance, each sent as `td-<app uuid>-<value>`, eg `scoped_identifiers: [config.serial]`.
- `identifiers`: identifiers sent as given.

TypeDaemon always gives the device the identifier `td-<app uuid>-dev-<key>`, so two instances of an app get separate devices, and you rarely need `identifiers`. HA merges devices that share any identifier, so an identifier you pass in `identifiers` and repeat across app instances merges their devices into one. Removing the shared identifier later doesn't split them again: HA only ever adds identifiers to a device, so the merged device keeps matching each instance. To start over, delete the device in HA (MQTT), or with the integration remove its entities from the app, so the device goes with them (HA only lets you delete an integration device that has nothing on it).

A device goes away with the last entity (or device trigger) on it, when auto-clean removes that. A parent device goes too once no device is connected through it. Over MQTT, HA's MQTT integration does this. With the integration, TypeDaemon does it. Devices left empty by earlier versions can be deleted in HA.

The `device` option also takes:

- `"service"`: the app's device (the default).
- `"device"`: a regular device for the app, named `"<App Name> Default"` and connected via the app's device.
- A plain object in HA's MQTT device schema (`{ name, identifiers, ... }`), sent as is.

Service devices need the integration backend. MQTT discovery has no service devices, so over MQTT the app's device is a regular device, and a device you create with `entry_type: "service"` logs a warning and shows as a regular device.

## Leftover entities

When you remove an app from the config, the entities it created stay in HA. The [admin dashboard](./dashboard) lists the app as an orphan, along with what it left behind, and can clean it up. From the command line, use `./td delete <app>` or `./td clean` (see [CLI & SSH](./cli)). The dashboard's **Entities** view also lets you delete single entities that no app tracks any more.
