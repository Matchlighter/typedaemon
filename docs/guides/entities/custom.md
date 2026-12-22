# Custom entities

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
