# Geo location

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
