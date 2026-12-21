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

    @ha.input.number({ name: "Garage light timeout", min: 1, max: 30, initial: 5 })
    accessor light_timeout = 5;
}
```

How the kinds of member behave:

- **Getters** (read-only domains, such as `sensor`) become MobX `computed` values. The entity updates whenever an observable the getter reads changes: here, `ha.states["cover.garage_door"]`. You can also decorate an `accessor` and assign to it.
- **Accessors** on read/write domains (such as `switch`) are observable. Assign to the accessor to update HA. When HA changes the entity, the accessor is updated. Other code can react to it like any observable, for example with [`when`](./home-assistant#when).
- **Methods** (such as `button`'s) become the entity's handler: they run when HA calls the entity's service (a press, an activation), with the service's arguments. `ha.button` (an `input_button` helper) works the same way.
- **Helper accessors** (`ha.input.boolean`, `number`, `text`, `select`, `datetime`) read and write the helper's state in HA.

Which form a domain takes is in the [domain table](#domains). A decorated value goes through the same checks as an assignment to the entity's `state`: a value the domain refuses is logged as the app's error and not sent.

`id` defaults to the member name. For entities it is combined with the app's `uuid` to form the entity's unique ID, so ids only need to be unique within an app. `name` sets the friendly name and, unless you give an `object_id`, the entity ID that HA picks. With `object_id: "lamp"` on a switch, TypeDaemon asks HA for `switch.lamp` (sent as `default_entity_id`, plus `object_id` for older HA). This only applies when HA first creates the entity; HA may add a suffix on a clash.

Helpers are different: the id becomes the entity ID directly (`input_boolean.notifications` above), so it has to be unique across HA. If a helper with that id already exists, TypeDaemon links to it and updates its settings; otherwise it creates one. Set `existing: true` to only link to an existing helper and never create one.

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

### Domains

Each `ha.entity.*` class, which [backends](#entity-backends) it works over, and its [decorator](#decorators) form, if it has one:

| Domain | Backends | Decorator |
| --- | --- | --- |
| `alarm_control_panel` | both | |
| `binary_sensor` | both | getter/accessor |
| `button` | both | method (pressed) |
| `calendar` | integration | |
| `camera` | both (a live stream needs the integration) | getter/accessor (image) |
| `climate` | both | |
| `cover` | both | |
| `custom` | both | |
| `date` | both | accessor (read/write, `YYYY-MM-DD`) |
| `datetime` | both | accessor (read/write, `Date`) |
| `device_tracker` | both | getter/accessor |
| `device_trigger` | both | |
| `event` | both | |
| `fan` | both | |
| `geo_location` | integration | getter/accessor (`{ distance, latitude, longitude }`) |
| `humidifier` | both | |
| `image` | both | getter/accessor |
| `infrared_emitter` | both | method (send command) |
| `infrared_receiver` | both | |
| `lawn_mower` | both | accessor (read/write activity) |
| `light` | both | |
| `lock` | both | |
| `media_player` | integration | |
| `notify` | both | method (send_message) |
| `number` | both | accessor (read/write) |
| `radio_frequency_transmitter` | integration | method (send command) |
| `remote` | integration | method (send_command) |
| `scene` | both | method (activated) |
| `select` | both | accessor (read/write) |
| `sensor` | both | getter/accessor |
| `siren` | both | |
| `stream_camera` (deprecated) | integration | getter/accessor (stream URL) |
| `switch` | both | accessor (read/write) |
| `tag` | both | |
| `text` | both | accessor (read/write) |
| `time` | both | accessor (read/write, `HH:MM:SS`) |
| `todo` | integration | |
| `update` | both | |
| `vacuum` | both | |
| `valve` | both | accessor (read/write state) |
| `water_heater` | both | |
| `weather` | integration | getter/accessor (`WeatherState`) |

A `date`'s state is a calendar date as `YYYY-MM-DD` text (`"2026-12-18"`), and `on_set_value` receives the same. It isn't a JS `Date`, which is an instant: its calendar date depends on the time zone it's read in, so it could land on a different day in HA. To show an instant's date, convert it yourself: `ha.entity.date.localDate(new Date())` for TypeDaemon's time zone, or `new Date().toISOString().slice(0, 10)` for UTC. `null` shows as unknown.

A `time`'s state is a time of day as `HH:MM:SS` text (`"07:30:00"`), and `on_set_value` receives the same. `HH:MM` is accepted too, in the state and from HA, with seconds filled in as `00`. Fractions of a second and time zones aren't supported. `null` shows as unknown.

A `datetime`'s state is a JS `Date` (an instant), and `on_set_value` receives a `Date`. It reaches HA as ISO 8601 in UTC (`"2026-12-16T07:30:00.000Z"`), the zone HA stores datetimes in; HA shows it in the viewer's own zone, so there's no time zone option. A datetime that HA sends without a UTC offset is refused. `null` shows as unknown.

A state that isn't a valid value for its domain (`"tomorrow"`, `"7:30"`, an invalid `Date`) throws a `TypeError` when assigned to `state`; from a decorated accessor or getter, it's logged as the app's error and not sent. A `datetime` also accepts ISO 8601 text with a UTC offset, converted to a `Date`, so `persist_state` (which stores JSON) restores it.

### Notify

A `notify` entity receives notifications sent to it from HA. Set `on_send_message(message, title)`; without a handler the call fails with an error. Over MQTT HA sends only the message, so `title` is undefined there.

Decorate a method to make it the handler:

```ts
@ha.entity.notify({ id: "alert" })
alert(message: string, title?: string) {
    console.log(title, message);
}
```

Or create it in code:

```ts
const alert = new ha.entity.notify("alert");
alert.on_send_message = (message, title) => console.log(title, message);
ha.registerEntity(alert);
```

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

Without the `entities` option, TypeDaemon picks the backend as each app registers its first entity: MQTT if TypeDaemon has the `mqtt` plugin and HA has the MQTT integration loaded, else the integration if it's set up in HA. If neither is set up, registering fails with an error in the app's log. An app keeps the backend it picked until it restarts.

::: info The integration will become the default
For now the integration is opt-in: with both set up, entities use MQTT unless you set `entities: "integration"`. A future release will pick the integration first when it's set up. To stay on MQTT after that, set `entities: "mqtt"`.
:::

Options that only HA's MQTT discovery reads go under the entity's `mqtt` option:

```ts
const motion = new ha.entity.binary_sensor("motion", { device_class: "motion", mqtt: { off_delay: 30, qos: 1 } });
```

::: warning Deprecated: MQTT options at the top level
Before 0.9 these options sat at the top level (`{ off_delay: 30 }`). That still works in 0.9, with a warning in the app's log, and stops working in the next release. Move them under `mqtt`. Where both are given, `mqtt` wins.
:::

`mqtt.optimistic` is HA's MQTT flag: HA shows a command's result without waiting for TypeDaemon to publish the new state. TypeDaemon's own optimistic updates, where an unhandled command updates the entity's state, are a separate thing and work on both backends. HA's MQTT integration implements `mqtt.expire_after` (sensor and binary sensor) and `mqtt.off_delay` (binary sensor), so over the integration a sensor never expires and a binary sensor doesn't turn itself off. Do that in the app if you need it.

Your code is the same with either backend: the same classes, options, `on_<service>` handlers and optimistic updates. Handlers get the same arguments, and both backends check HA's calls the same way. A call the entity can't take (a preset mode that isn't in `preset_modes`, a brightness out of range, a feature that isn't enabled) fails with an error: over the integration HA shows it to the caller, over MQTT the app log records it.

These checks are stricter than in earlier releases. Commands that TypeDaemon used to ignore over MQTT, such as a light color without a matching option, now fail and are logged. If one of your automations sends such a command, give the entity the option or expect the error.

### Classes with one transport

Classes marked "integration" in the [domain table](#domains) always use the integration, whatever the `entities` option says. A camera's live stream also needs the integration (see [Cameras](#cameras)).

If an app's other entities use MQTT, its integration-only entities end up on a second app device: HA doesn't share a device between the MQTT integration and TypeDaemon's. The app's ["Running" sensor](#devices) is only on the MQTT one. Set `entities: "integration"` to keep them on one device.

Everything else works over both, including [`custom`](#custom-entities), `device_trigger` and `tag`. A device's triggers are told apart by `type` and `subtype`, so registering a second `device_trigger` with the same pair on one device (the app's by default) fails with an error naming the clash, instead of both firing together. This holds on both backends. MQTT is only required when an app uses an MQTT entity: with `entities: "integration"`, you can leave the MQTT plugin out. Registering an entity whose transport isn't set up fails with an error in the app's log.

### Upgrading

With `entities: "integration"`, TypeDaemon and the companion integration must be the same release. Upgrade both together and restart HA after updating the integration. The old `typedaemon/camera/*` websocket commands are gone, so a new TypeDaemon with an old integration (or the reverse) can't register stream cameras.

Snapshot cameras (`ha.entity.camera`) used to stay on MQTT whatever the `entities` option said. They now follow it, so with `entities: "integration"` they move to the integration on upgrade, keeping their `entity_id` like any other entity switching backend.

### Switching backends

Change `entities` and restart TypeDaemon. Each entity moves to the other backend and keeps its `entity_id` and your customizations in HA (name, area, labels, disabled/hidden state, history). The two backends use different HA devices; your customizations of the old device (name, area, labels, disabled) are copied to the new one, unless it already has its own. Some limits:

- TypeDaemon remembers which backend each entity was created on, auto-cleaned or not. An entity you register by hand without `auto_clean` only moves once the app has registered it on TypeDaemon 0.9 or later. Switch before that and HA keeps the old entity and creates a duplicate (`_2`).
- MQTT discovery has no service devices, so switching from the integration to MQTT turns the app's device (and any device you made a service) back into a regular device. Switching back makes it a service again.
- If TypeDaemon can't remove an entity from the old backend after moving it (eg MQTT is unreachable), it retries for about half a minute, then again at each app start until it works, even if you switch again in the meantime. Until then, HA may pick up the old MQTT discovery again and show a duplicate, which goes away once the removal succeeds.

With `entities: "integration"`, HA lets only the TypeDaemon instance that registered an entity change or remove it. The instance proves this with an owner key, a file per HA plugin in `.typedaemon/instance_keys/`. Whoever holds that key can manage every entity the instance registered through that HA plugin, so keep it private and don't copy it to another TypeDaemon instance.

### To-do lists

`ha.entity.todo` shows a list of items in HA. Its `state` is the items (`{ uid, summary, status?, due?, description? }`). HA's own state, the number of items that need action, follows the list, so you never set it. Assign a new list or change it in place; it is observable. Items are checked: a missing `uid` or `summary`, an unknown `status`, a `due` that isn't a date or a datetime with a zone, or a repeated `uid` throws a `TypeError`.

HA's commands go to `on_create_todo_item(item)` (a new item without a `uid`), `on_update_todo_item(item)`, `on_delete_todo_items(uids)` and `on_move_todo_item(uid, previous_uid)`. HA offers a command only if its handler is set when the entity registers. Setting `on_create_todo_item` or `on_update_todo_item` also lets HA set due dates, due datetimes and descriptions.

There are no optimistic updates: a handler changes the list itself, and HA shows what the list then holds. The app assigns the `uid`, and it can refuse or alter a change.

```ts
const list = new ha.entity.todo("chores");
list.state = [{ uid: "1", summary: "Mow", due: "2026-12-20" }];
list.on_create_todo_item = (item) => { list.state = [...list.state, { ...item, uid: crypto.randomUUID() }]; };
list.on_delete_todo_items = (uids) => { list.state = list.state.filter(i => !uids.includes(i.uid)); };
await ha.registerEntity(list, { persist_state: true });
```

### Calendars

`ha.entity.calendar` shows a calendar in HA. Its `state` is the calendar's current or next event (`{ summary, start, end, description?, location?, uid?, recurrence_id?, rrule?, status? }`), or `null` for none. HA's own state is `on` while that event is under way and `off` otherwise, and it shows the event's details as attributes. HA switches between them itself when the event starts and ends. Once the event is over, assign the next one. The event is observable and checked: a missing `summary`, `start` or `end`, an `end` before the `start`, a `start` and `end` of different kinds, or an unknown `status` throws a `TypeError`.

`start` and `end` are either dates or datetimes. Date-only text (`"2026-12-24"`) makes an all-day event, and `end` is then the day after its last day. Text with a zone (`"2026-12-24T09:30:00+01:00"`) or a `Date` (a point in time) makes a timed event. Both are sent as text, so events survive a JSON round trip, such as `persist_state`.

HA asks for a calendar's events in a time range when it shows the calendar or an automation reads it: `on_get_events({ start, end })` returns them as a list of events (the range is `Date`s). Without the handler HA's request fails. HA's changes go to `on_create_event(event)`, `on_update_event(uid, event, recurrence)` and `on_delete_event(uid, recurrence)`, where `recurrence` is `{ recurrence_id?, recurrence_range? }`. HA offers a change only if its handler is set when the entity registers.

There are no optimistic updates: a handler changes the app's calendar itself, and HA reads the result back from `state` and `on_get_events`.

```ts
const bins = new ha.entity.calendar("bins");
bins.state = { summary: "Recycling", start: "2026-12-17", end: "2026-12-18" };
bins.on_get_events = ({ start, end }) => events.filter(e => new Date(e.start) < end && new Date(e.end) > start);
bins.on_delete_event = (uid) => { events = events.filter(e => e.uid != uid); };
await ha.registerEntity(bins);
```

### Custom entities

`ha.entity.custom` exposes an HA domain as HA models it, without TypeDaemon's class for it: for a domain TypeDaemon has no class for, or for what its class doesn't cover (the example below replaces `ha.entity.media_player`). Over MQTT you give it the raw discovery config (`discovery_data`) and read raw commands from `handle_command`. Over the integration you give it the HA domain, the entity's properties and the services it handles:

```ts
const tv = new ha.entity.custom("tv", {
    domain: "media_player",
    name: "TV",
    ha_properties: (e) => ({
        state: e.state ? "on" : "off",
        supported_features: ["turn_on", "turn_off", "volume_set"],
    }),
    services: ["turn_on", "turn_off", "volume_set"],
});
tv.on_turn_on = () => { tv.state = true; };
tv.on_turn_off = () => { tv.state = false; };
tv.on_volume_set = ({ volume_level }) => { /* 0..1 */ };
await ha.registerEntity(tv, { auto_clean: true });
```

- `domain` is the HA domain. The integration builds the entity on HA's own entity class for it. A domain it can't create fails with an error.
- `ha_properties` holds HA entity properties under the names HA's entity class uses, as an object or as a function that re-runs when the observables it reads change. Values must be JSON: enums as their values, `supported_features` as a list of feature names or a bitmask, dates and times as ISO 8601 strings (`Date`s work too), and the objects HA's entity class holds (a to-do list's items, a calendar's next event) as objects with the same fields.
- `services` lists the HA services the app handles, under the names of HA's entity methods without `async_`. Each has an `on_<service>(data)` handler and receives HA's arguments as one object (`{ volume_level: 0.4 }`), converted to JSON the same way. HA's entity class handles any service you leave out, or refuses it.
- Some methods return data rather than run an action. Their handler returns it, as JSON. HA waits up to 60 seconds for any handler.

## Geo location

A point of interest with a location, such as an entry of an earthquake or incident feed. It needs the integration (HA's MQTT has no geo location). `source` is required. `state` is the distance (HA rounds it to one decimal) and `unit_of_measurement` its unit. Put the coordinates in `state_attrs`:

```ts
const quake = new ha.entity.geo_location("quake", { source: "my_feed", unit_of_measurement: "km" });
quake.setState(42.3, { latitude: 35.1, longitude: -118.4 });
ha.registerEntity(quake);
```

Decorated, a getter or accessor returns the distance and the coordinates together:

```ts
@ha.entity.geo_location({ id: "quake", source: "my_feed", unit_of_measurement: "km" })
get quake() {
    return { distance: this.feed.distance, latitude: this.feed.lat, longitude: this.feed.lon };
}
```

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
- `"device"`: a regular device for the app, named "<App Name> Default" and connected via the app's device.
- A plain object in HA's MQTT device schema (`{ name, identifiers, ... }`), sent as is.

Service devices need the integration backend. MQTT discovery has no service devices, so over MQTT the app's device is a regular device, and a device you create with `entry_type: "service"` logs a warning and shows as a regular device.

## Cameras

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

### `stream_camera` (deprecated)

`ha.entity.stream_camera` is the older stream camera. Its state is the stream URL, and it always uses the integration, whatever the `entities` option says. It still works, but new code should use `camera` with `stream_source`. Switching an existing one to `camera` gives it a new HA unique id (`td-<app>-camera-<id>` instead of `td-<app>-stream_camera-<id>`), so HA creates a new entity and auto-clean removes the old one.

## Infrared

HA's infrared entities are emitters and receivers, so there are two classes: `ha.entity.infrared_emitter` and `ha.entity.infrared_receiver`. Both work over both backends. HA keeps their state (the time of the last command sent or signal received); the app doesn't set it.

An emitter transmits the commands HA's infrared consumers (eg a TV integration) send through it. HA encodes the protocol (NEC, Sony, Pronto, ...) and the handler gets the raw signal: `timings` in µs (positive for pulses, negative for spaces), the carrier frequency `modulation` in Hz, and `repeat_count`. HA's encoders put the protocol's repeats in `timings` already, so `repeat_count` is always 0 (see [Repeats](#repeats)).

```ts
const tv = new ha.entity.infrared_emitter("tv_blaster", { name: "TV Blaster" });
tv.on_send_command = async ({ timings, modulation }) => {
    await blaster.transmit(timings, modulation);
};
ha.registerEntity(tv);
```

Or decorate the method that transmits:

```ts
@ha.entity.infrared_emitter({ id: "tv_blaster", name: "TV Blaster" })
async transmit({ timings, modulation }: InfraredCommand) {
    await blaster.transmit(timings, modulation);
}
```

A receiver reports the signals its hardware picks up with `received()`, which HA hands to its infrared consumers. `modulation` is optional:

```ts
const remote = new ha.entity.infrared_receiver("ir_receiver", { name: "IR Receiver" });
ha.registerEntity(remote);
irReader.on("signal", (timings) => remote.received({ timings, modulation: 38000 }));
```

Over MQTT, signals go to their own topic (`<entity>/signal`, not retained: HA ignores retained signals).

## Radio frequency

`ha.entity.radio_frequency_transmitter` is HA's radio frequency transmitter: HA's RF consumers (eg a blind or fan integration) send commands through it. HA's MQTT has no radio frequency entity, so it always uses the integration, whatever the `entities` option says. HA keeps its state (the time of the last command); the app doesn't set it.

`frequency_ranges` lists the `[min, max]` frequencies in Hz the transmitter can send on; HA picks a transmitter whose range contains the command's frequency. HA encodes the protocol (Kaku, Somfy RTS, ...) and the handler gets the raw signal:

```ts
const blaster = new ha.entity.radio_frequency_transmitter("rf_blaster", {
    name: "RF Blaster",
    frequency_ranges: [[433_050_000, 434_790_000]],
});
blaster.on_send_command = async ({ frequency, timings, repeat_count, symbol_rate, output_power }) => {
    for (let i = 0; i <= repeat_count; i++) await radio.transmit(frequency, timings, { symbol_rate, output_power });
};
ha.registerEntity(blaster);
```

As with the infrared emitter, `@ha.entity.radio_frequency_transmitter({ id, frequency_ranges })` on a method makes it `on_send_command`.

The command is `{ frequency, modulation, repeat_count, symbol_rate?, output_power?, timings }`. `timings` are in µs (positive for pulses, negative for spaces) for one transmission; send it `repeat_count` more times (see [Repeats](#repeats)). `symbol_rate` and `output_power` (dBm) are only there when the protocol sets them. `modulation` is one of HA's modulations, so far only `"OOK"`.

### Repeats

Infrared and radio frequency commands count repeats the same way: send `timings` once, then `repeat_count` more times. This is the repeat count that transmitters such as ESPHome's and Broadlink's take, so one transmit function can serve both kinds of entity. Infrared commands always have a `repeat_count` of 0, because HA's infrared encoders already put the repeats in `timings` (a protocol's repeat frame often differs from its first, eg NEC's repeat code). Over MQTT, HA's infrared payload carries the encoder's count; TypeDaemon sets it to 0 before the handler sees it.

## Weather

`ha.entity.weather`'s state is the current condition, one of HA's (`"sunny"`, `"rainy"`, `"clear-night"`, ...); assigning another throws. The current measurements are properties: `temperature`, `apparent_temperature`, `dew_point`, `humidity`, `pressure`, `wind_speed`, `wind_bearing`, `wind_gust_speed`, `visibility`, `uv_index`, `cloud_coverage` and `ozone`. They are in the units the `temperature_unit`, `pressure_unit`, `wind_speed_unit` and `visibility_unit` options give (HA's system units by default), and HA converts them to the user's units.

HA asks for forecasts through `on_forecast_daily`, `on_forecast_hourly` and `on_forecast_twice_daily`, which return a list of forecasts (each with a `datetime`, and `is_daytime` in twice-daily ones) or `null`. HA offers a forecast kind only if its handler is set when the entity registers. HA asks again when something subscribes to the forecast; call `forecasts_changed()` (or `forecasts_changed("daily")`) when they change so open dashboards update.

```ts
const weather = new ha.entity.weather("outside", { name: "Outside", temperature_unit: "C", wind_speed_unit: "km/h" });
weather.on_forecast_daily = () => this.daily.map(d => ({ datetime: d.date, condition: d.condition, native_temperature: d.high, native_templow: d.low }));
await ha.registerEntity(weather);

weather.state = "partlycloudy";
weather.temperature = 12.5;
weather.forecasts_changed("daily");
```

Or decorate a getter or accessor that returns the condition and the measurements together (a `WeatherState`; a measurement left out is unknown):

```ts
@ha.entity.weather({ id: "outside", name: "Outside", temperature_unit: "C" })
get outside(): WeatherState {
    const s = this.station;
    return { condition: s.raining ? "rainy" : "sunny", temperature: s.temp, humidity: s.rh };
}
```

Weather always uses the integration backend, whatever the `entities` option says.

## Remotes

`ha.entity.remote` is an IR/RF blaster or universal remote. Its state is on/off, with `turn_on(activity?)` and `turn_off` handled optimistically when there's no handler. It always uses the integration, whatever the `entities` option says.

- `activity_list`: the activities the remote can run. Enables HA's activity feature, `turn_on`'s `activity` (checked against the list), and the `current_activity` property you set on the entity.
- `on_send_command(command, { device, num_repeats, delay_secs, hold_secs })`: `command` is a list of command names; the options are only present if the caller set them. Without a handler the call fails.
- `on_learn_command({ device, command, command_type, alternative, timeout })` and `on_delete_command(command, { device })`: HA only offers learning and deleting if the handler is set when the entity registers.

```ts
const tv = new ha.entity.remote("tv", { activity_list: ["Watch TV", "Listen"] });
tv.on_send_command = (commands, { device } = {}) => blaster.send(device, commands);
tv.on_learn_command = ({ command }) => blaster.learn(command);
await ha.registerEntity(tv, { auto_clean: true });
tv.current_activity = "Listen";
```

Decorating a method makes it the `send_command` handler:

```ts
@ha.entity.remote({ id: "tv", activity_list: ["Watch TV", "Listen"] })
send(commands: string[], { device }: RemoteSendCommandOptions = {}) {
    blaster.send(device, commands);
}
```

## Media players

`ha.entity.media_player` always uses the integration. Set its `state` (`off`, `on`, `idle`, `playing`, `paused` or `buffering`) and its observable fields: `volume_level` (0 to 1), `is_volume_muted`, `source` and `source_list`, `sound_mode` and `sound_mode_list`, `repeat` (`off`, `all`, `one`), `shuffle`, and what's playing (`media_title`, `media_artist`, `media_album_name`, `media_album_artist`, `media_content_id`, `media_content_type`, `media_image_url`, `media_duration`, `media_position`). `setMedia({...})` replaces what's playing in one update, clearing the fields it leaves out. Setting `media_position` (in seconds) also sets `media_position_updated_at` to now, which HA's frontend uses to advance the position while playing, so set it again on play, pause and seek.

```ts
const tv = new ha.entity.media_player("tv", { name: "TV", device_class: "tv" });
tv.source_list = ["HDMI 1", "HDMI 2"];
tv.on_turn_on = () => remote.send("power_on");
tv.on_turn_off = () => remote.send("power_off");
tv.on_play_media = (type, id, { enqueue, announce }) => player.play(id);
await ha.registerEntity(tv, { auto_clean: true });
tv.state = "idle";
```

HA offers a control when its `on_<service>` handler is set as the player registers. The handlers are named after HA's services: `turn_on`, `turn_off`, `toggle`, `media_play`, `media_pause`, `media_stop`, `media_play_pause`, `media_next_track`, `media_previous_track`, `media_seek(position)`, `volume_set(volume)`, `volume_up`, `volume_down`, `volume_mute(mute)`, `select_source(source)`, `select_sound_mode(sound_mode)`, `play_media(media_type, media_id, { enqueue, announce, extra })`, `repeat_set(repeat)`, `shuffle_set(shuffle)`, `clear_playlist`, `join(group_members)` and `unjoin`. Power, transport, seeking, `play_media` and the playlist fail without a handler. Volume, mute, source, sound mode, repeat and shuffle are also offered once the player reports that value (a non-empty list for sources and sound modes) and apply optimistically without a handler. Without their own handler, `toggle` runs `turn_on` or `turn_off`, `media_play_pause` runs `media_play` or `media_pause`, and `volume_up`/`volume_down` change the volume by the `volume_step` option (default 0.1) through `volume_set`. The reverse holds too: with only `on_toggle`, `turn_on` and `turn_off` toggle unless the player reports it's already in that state, and likewise `media_play` and `media_pause` with only `on_media_play_pause`. A source or sound mode must be in its list when there is one, the volume between 0 and 1, and a seek within `media_duration`. Set the `media_announce` / `media_enqueue` options when `on_play_media` handles those extras, so HA (eg text-to-speech) knows it can ask for them. With a `join` or `unjoin` handler, `group_members` lists the grouped players' entity ids.

HA fetches `media_image_url` itself and serves it to the frontend. Media browsing and search, and images served by TypeDaemon, aren't supported yet.

## Leftover entities

When you remove an app from the config, the entities it created stay in HA. The [admin dashboard](./dashboard) lists the app as an orphan, along with what it left behind, and can clean it up. From the command line, use `./td delete <app>` or `./td clean` (see [CLI & SSH](./cli)). The dashboard's **Entities** view also lets you delete single entities that no app tracks any more.
