# Infrared

HA's infrared entities are emitters and receivers, so there are two classes: `ha.entity.infrared_emitter` and `ha.entity.infrared_receiver`. Both work over both backends. HA keeps their state (the time of the last command sent or signal received); the app doesn't set it.

An emitter transmits the commands HA's infrared consumers (eg a TV integration) send through it. HA encodes the protocol (NEC, Sony, Pronto, ...) and the handler gets the raw signal: `timings` in µs (positive for pulses, negative for spaces), the carrier frequency `modulation` in Hz, and `repeat_count`. HA's encoders put the protocol's repeats in `timings` already, so `repeat_count` is always 0 (see [Repeats](./radio-frequency#repeats)).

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
