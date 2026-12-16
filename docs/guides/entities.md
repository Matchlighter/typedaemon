# Entities

Apps can create their own entities in Home Assistant: sensors that report something the app computes, switches and selects that HA can change, buttons that run app code, and more.

There are two families:

- **MQTT entities** (`ha.entity.*`) are published through [MQTT discovery](https://www.home-assistant.io/integrations/mqtt/#mqtt-discovery). They need the `mqtt` plugin and the MQTT integration in HA. The state lives in TypeDaemon.
- **Helpers** (`ha.input.*`, `ha.button`) are HA's own `input_*` helpers, created through the websocket API. They don't need MQTT. The state lives in HA, and TypeDaemon keeps it in sync with your property.

The [`ha`](/api/variables/_td.ha) reference lists every entity class and its options. MQTT entity options follow the field names of HA's MQTT discovery docs.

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

    // Helpers are created in HA directly and don't need MQTT
    @ha.input.boolean({ name: "Garage notifications" })
    accessor notifications: "on" | "off" = "on";

    @ha.input.number({ name: "Garage light timeout", min: 1, max: 30, initial: 5 })
    accessor light_timeout = 5;
}
```

How the kinds of member behave:

- **Getters** (`sensor`, `binary_sensor`, `device_tracker`, `image`, `camera`, `stream_camera`) become MobX `computed` values. The entity updates whenever an observable the getter reads changes: here, `ha.states["cover.garage_door"]`. You can also decorate an `accessor` and assign to it.
- **Accessors** on `switch`, `select`, `number` and `text` are observable. Assign to the accessor to update HA. When HA changes the entity, the accessor is updated. Other code can react to it like any observable, for example with [`when`](./home-assistant#when).
- **Methods** on `button` (MQTT), `scene` and `ha.button` (an `input_button` helper) run when the entity is pressed.
- **Helper accessors** (`ha.input.boolean`, `number`, `text`, `select`, `datetime`) read and write the helper's state in HA.

`id` defaults to the member name. For MQTT entities it is combined with the app's `uuid` to form the entity's unique ID, so ids only need to be unique within an app. `name` sets the friendly name and, unless you give an `object_id`, the entity ID that HA picks. With `object_id: "lamp"` on a switch, TypeDaemon asks HA for `switch.lamp` (sent as `default_entity_id`, plus `object_id` for older HA). This only applies when HA first creates the entity; HA may add a suffix on a clash.

Helpers are different: the id becomes the entity ID directly (`input_boolean.notifications` above), so it has to be unique across HA. If a helper with that id already exists, TypeDaemon links to it and updates its settings; otherwise it creates one. Set `existing: true` to only link to an existing helper and never create one.

## Creating entities in code

Every entity type is also a class. Create it with `new` and register it with [`ha.registerEntity`](/api/variables/_td.ha). This suits entities you only know about at runtime:

```ts
import { Application, ha, lifecycle } from "@td";

const ZONES = ["front", "back", "side"];

export default class Sprinklers extends Application {
    @lifecycle.on_started
    async create_entities() {
        const device = { name: "Sprinkler controller", identifiers: ["sprinkler-1"], manufacturer: "DIY" };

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

Commands from HA go to the entity's handlers. Most domains (switch, fan, climate, cover, lock, vacuum and others) have one `on_<service>` handler per HA service, as with `on_set_percentage` above. When a handler isn't set, most domains apply the command optimistically so HA shows the change. The full list of domains is in `ha.entity`: alarm control panel, binary sensor, button, camera, climate, cover, device tracker, device trigger, event, fan, humidifier, image, light, lock, number, scene, select, sensor, siren, switch, tag, text, update, vacuum, water heater, and a `custom` escape hatch. `light` uses HA's JSON schema: `on_turn_on(params)` receives `brightness`, `color`, `color_temp` (mireds), `effect`, `transition`, `flash` and `white`, and unhandled commands update `state`, `brightness`, `color`, `color_temp`, `color_mode` and `effect`. Not modelled yet: `color_temp_kelvin`.

## Registration options

`registerEntity` (and the decorators) accept:

- **`auto_clean`**: remember the entity, and remove it from HA if the app starts and doesn't register it again. Decorator entities are auto-cleaned by default, so deleting a decorated member removes its entity once the app restarts. Code-created entities aren't, unless you pass `auto_clean: true`.
- **`persist_state`**: save the entity's state and attributes with the app's [persisted data](./resumable#persistence) and restore them at the next start. Useful for code-created entities whose state isn't derived from anything else.

```ts
const select = new ha.entity.select("abc", { options: ["a", "b", "c"] });
ha.registerEntity(select, { persist_state: true });
```

This snippet is taken from [`script_app.ts`](https://github.com/Matchlighter/typedaemon/blob/master/skel/applications/script_app.ts).

## Devices

Each MQTT entity belongs to a device in HA. By default that is a device for the app itself, named after the app's `human_name` (`ha.application_device` holds its definition). Pass a `device` option to group entities under a device of your own, as in the sprinkler example. The fields follow HA's MQTT device schema: `name`, `identifiers`, `connections`, `manufacturer`, `model`, `configuration_url` and so on.

## Cameras

There are two camera types. They are separate kinds of entity, so their ids don't clash.

- **`ha.entity.camera`**: a snapshot camera over MQTT. Its state is the image bytes, and HA shows the last image pushed. It doesn't need the companion integration, but there is no live video.
- **`ha.entity.stream_camera`**: a live stream camera via the [companion integration](./home-assistant#companion-integration). Its state is a stream URL (RTSP, HLS, or anything HA's `stream` integration accepts), which HA serves to the frontend as HLS or WebRTC. Stills come from `still_image_url` if set, otherwise from the stream. It always uses the companion integration, whatever the Home Assistant plugin's `entities` option says (so it works without an MQTT plugin), and fails to register if the integration isn't installed.

```ts
@ha.entity.stream_camera({ id: "front_door", name: "Front Door", still_image_url: "http://cam.lan/snapshot.jpg" })
accessor front_door_stream = "rtsp://cam.lan:554/main";
```

Changing the value, the name or the attributes updates the camera in HA. Stream cameras are available while TypeDaemon is connected to HA's websocket, and are removed from HA once they are no longer declared (auto-clean). HA doesn't share devices across integrations, so in HA a stream camera is attached to a TypeDaemon-integration device that mirrors the app's device, not to the app's MQTT device.

## Leftover entities

When you remove an app from the config, the entities it created stay in HA. The [admin dashboard](./dashboard) lists the app as an orphan, along with what it left behind, and can clean it up. From the command line, use `./td delete <app>` or `./td clean` (see [CLI & SSH](./cli)). The dashboard's **Entities** view also lets you delete single entities that no app tracks any more.
