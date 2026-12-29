# Home Assistant

The `ha` export from `@td` is the Home Assistant API. It talks to HA over its websocket API and needs a `home_assistant` plugin in the config:

```ts
plugins: {
    home_assistant: {
        type: "home_assistant",
        // Only needed outside the add-on:
        // url: "http://homeassistant.local:8123",
        // access_token: "<long-lived access token>",
    },
},
```

Everything below is listed with full signatures under [`ha`](/api/variables/_td.ha).

## Reading state

`ha.states` holds the current state object of every entity, keyed by entity ID. `ha.entities`, `ha.devices`, `ha.areas`, `ha.floors` and `ha.labels` hold HA's registries, and `ha.hass_config` holds HA's core config.

All of these are [MobX](https://mobx.js.org/) observables. Code that reads them inside a MobX derivation (`autorun`, `reaction`, a `computed` getter, an entity getter, or a [`when`](#when) condition) re-runs when the values it read change. Most TypeDaemon automations are written this way: as code that derives what should happen from the current state.

```ts
import { Application, ha, lifecycle } from "@td";
import { autorun } from "mobx";

export default class House extends Application {
    get anyone_home() {
        return ha.states["person.alice"]?.state == "home" || ha.states["person.bob"]?.state == "home";
    }

    @lifecycle.on_started
    started() {
        const temp = ha.states["sensor.living_room_temperature"];
        console.log(temp?.state, temp?.attributes.unit_of_measurement);

        // Re-runs whenever a state it read changes
        autorun(() => {
            console.log("Anyone home:", this.anyone_home);
        });
    }
}
```

Reactions and subscriptions an app creates are disposed when the app stops.

### Generated types

Each Home Assistant plugin generates types for your entity IDs, areas, floors, labels and services (with the [`ha-typegen`](https://www.npmjs.com/package/ha-typegen) package) into `.typedaemon/gen.ha_entities.<plugin id>.d.ts`. Generation is on by default and reruns as HA's registries and services change. Your editor then suggests real entity IDs, areas and services, and friendly names show up in hover docs. The types are exported from `@td`: `HassEntityIds`, `HassEntityIdsOf<"light">`, per-domain aliases (`HassLightIds`, `HassSensorIds`, ...), `HassAreaRef`, `HassFloorRef`, `HassLabelRef` (and their `...Like` variants), `HassServiceName` and so on.

Configure it per plugin with `entity_types`, or set `entity_types: false` to turn it off. See [`EntityTypesConfig`](/api/interfaces/_td.EntityTypesConfig).

```ts
home_assistant: {
    entity_types: {
        labels: ["typedaemon"],                    // Only entities labelled (directly, not via their device) with one of these. Default: all
        services: true,                            // Generate service types. Default true
        service_domains: ["light", "notify"],      // Only these domains' services. Default: all
        min_interval: "30s",                       // Minimum time between regenerations. Default "30s"
        rate_limit: { count: 10, window: "15m" },  // More churn than this pauses generation and raises an issue
        notify: true,                              // HA persistent notification while paused. Default true
    },
},
```

The types are loose: they suggest known values, but unknown IDs, refs and services still compile (an entity added since the last generation, for example). Loose mode is switched on by the generated file (`interface HassTypegenConfig { loose: true }`). If you augment `ha-typegen`'s registries yourself without it (say with `entity_types: false`), unknown IDs become type errors; add that interface to your `declare module "ha-typegen"` to keep them loose.

### Areas, floors and labels

A ref (`HassAreaRefLike`, ...) names a registry entry by ID, name or alias (labels have no aliases). A bare ref matches ID, then name, then alias; prefix it with `id:` or `name:` to force one. Matching is exact and case-sensitive. `entity_types.labels` and `ha.searchEntities` take refs:

```ts
ha.searchEntities({ area: "Lounge", labels: ["climate", ["night", "away"]] });
```

`ha.searchEntities` takes a `HassEntitySearch`: a pattern string (`"light.*[area=Kitchen][night]"`), a predicate, or an object whose fields each take a value, an array (any of), a regex or a predicate. Each `labels` entry must match one of the entity's labels; an inner array matches any of its refs. A ref that matches no entry is matched by name. Service targets' `area_id`, `floor_id` and `label_id` are typed from the registries too.

## Reacting to changes

### State changes

[`ha.subscribe_state`](/api/variables/_td.ha) calls a method when an entity changes. Pass one entity ID, a list, a pattern with `*`, or a `RegExp`:

```ts
@ha.subscribe_state("binary_sensor.*_door")
door_changed(new_state: HassEntity, old_state: HassEntity, entity_id: string) {
    console.log(entity_id, old_state?.state, "->", new_state?.state);
}
```

### Events

`ha.subscribe_events` subscribes to bus events such as `zha_event`, `call_service` or your own events. An optional filter matches keys of `event.data`:

```ts
@ha.subscribe_events("zha_event", { device_id: "abc123", command: "on" })
remote_on(event: HassEvent) {
    ha.callAction("light.turn_on", { brightness_pct: 100 }, { entity_id: "light.living_room" });
}
```

### `when`

[`when`](/api/functions/_td.when) runs a function when an expression becomes true. If it is already true when the app starts, the function doesn't run until it has been false and becomes true again. Pass `fireImmediately: true` to count that as becoming true. With `for`, the expression has to stay true that long first (milliseconds or a [duration string](./schedules#durations)). With `repeat`, the function keeps being called while it stays true. With `resume`, a pending `for`/`repeat` timer survives a restart.

```ts
@when<House>(self => !self.anyone_home && ha.states["light.living_room"]?.state == "on", { for: "10m" })
lights_left_on() {
    ha.callAction("light.turn_off", {}, { area_id: "living_room" });
}
```

The expression is tracked by MobX, so it can read any observable: `ha.states`, your own `@observable` fields, entity accessors, or [`nowIsBetween`](./schedules#time-windows). It reacts to changes, so it fires when the expression goes from false to true.

### Without decorators

Each of these also works as a plain call, which returns a function to stop it:

```ts
const stop = ha.subscribe_state("sensor.outdoor_temperature")((new_state) => {
    console.log("Outside:", new_state.state);
});

const dispose = when(() => Number(ha.states["sensor.outdoor_temperature"]?.state) < 0, { repeat: { interval: "1h" } })(() => {
    ha.callAction("notify.notify", { message: "It's freezing outside" });
});
```

## Calling actions

`ha.callAction(action, data, target?)` calls an HA action (formerly called a "service") and returns a promise:

```ts
await ha.callAction("light.turn_on", { brightness_pct: 40, transition: 2 }, { entity_id: ["light.kitchen", "light.hallway"] });
await ha.callAction("climate.set_temperature", { temperature: 20 }, { area_id: "bedroom" });
await ha.callAction("notify.mobile_app_phone", { message: "Washer is done" });
```

`ha.queryAction` takes the same arguments and resolves with the action's response data, for actions that return some:

```ts
const forecasts = await ha.queryAction("weather.get_forecasts", { type: "daily" }, { entity_id: "weather.home" });
console.log(forecasts["weather.home"].forecast[0].temperature);
```

HA rejects the call if the action doesn't return a response. The response is untyped (`any`).

With action types generated, the action name suggests known actions, and data and target are typed from each action's fields (target only where the action takes one). Other names (unknown actions, or a plain `string` such as a computed name) take untyped data and target. If two HA plugins generate different fields for the same action, TypeScript reports a conflicting declaration (TS2717); exclude it from one with `entity_types.service_domains` or `services: false`.

`ha.callService` is the deprecated name of `ha.callAction`.

`ha.toggleSwitch(state)` toggles a switch, light or fan from its state object. `ha.findRelatedEntities(entity)` returns the other entities on the same device.

## Companion integration

Some features need the TypeDaemon integration installed in Home Assistant:

- [custom actions](#custom-actions)
- [webhooks](#webhooks)
- [camera streams](./entities/camera)
- [entities](./entities#entity-backends), unless they use MQTT

The integration doesn't need updating with every TypeDaemon release. When TypeDaemon connects to Home Assistant, it checks the integration's protocol version and logs a warning if the integration (or TypeDaemon) needs updating. The Home Assistant plugin's status shows the integration's version.

To install it:

1. Download *TypeDaemon* from the Marketplace:

   [![Open TypeDaemon in your Home Assistant Marketplace](https://my.home-assistant.io/badges/marketplace_repository.svg)](https://my.home-assistant.io/redirect/marketplace_repository/?owner=Matchlighter&repository=typedaemon&category=integration)

   Or add it there by hand: open the menu, choose **Custom repositories**, and add `https://github.com/Matchlighter/typedaemon` as type *Integration*. (Or copy [`custom_components/typedaemon`](https://github.com/Matchlighter/typedaemon/tree/master/custom_components/typedaemon) into `custom_components/` in your HA config directory.)
2. Restart Home Assistant.
3. Add the integration (also under **Settings > Devices & Services > Add Integration**):

   [![Add the TypeDaemon integration to your Home Assistant](https://my.home-assistant.io/badges/config_flow_start.svg)](https://my.home-assistant.io/redirect/config_flow_start/?domain=typedaemon)

## Custom actions

[`ha.action`](/api/variables/_td.ha) registers an action that HA automations, scripts and the developer tools can call. It is named `typedaemon.<app uuid>_<id>`, slugified. Pass `app_prefix: false` to register it as `typedaemon.<id>` instead; such names are global across apps.

```ts
@ha.action("announce", {
    description: "Announce a message on the speakers",
    fields: { message: { required: true, selector: { text: {} } } },
})
async announce(data: { message: string }) {
    await ha.callAction("tts.speak", { message: data.message }, { entity_id: "tts.piper" });
}
```

If the caller asks for response data, the handler's return value is sent back. Errors thrown by the handler are raised in HA. The plain-call form is the simplest way to return a response:

```ts
ha.action("count_open_doors")(() => {
    const open = Object.values(ha.states).filter(s => s.entity_id.endsWith("_door") && s.state == "on");
    return { count: open.length };
});
```

## Webhooks

`ha.webhook(id)` receives HA webhooks at `/api/webhook/<id>` on your HA URL. It needs the [companion integration](#companion-integration). Webhook ids are global in HA: an id already in use by another integration or TypeDaemon instance fails to register, and an error is logged. Pass `local_only: true` to accept requests only from your local network.

```ts
@ha.webhook("garage_opener", { allowed_methods: ["POST"] })
garage_webhook(payload) {
    console.log(payload.payload, payload.headers);
}
```

## Lower-level access

`ha.subscribe_message(message)` opens any websocket subscription, and `ha._connection` returns the underlying `home-assistant-js-websocket` connection. If you use the connection directly, you have to clean up what you create.

## See also

- [Entities](./entities) for creating entities and helpers in HA.
- [`full_app/index.ts`](https://github.com/Matchlighter/typedaemon/blob/master/skel/applications/full_app/index.ts) uses most of these APIs.
