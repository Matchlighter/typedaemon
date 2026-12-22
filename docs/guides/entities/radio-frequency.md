# Radio frequency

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

## Repeats

Infrared and radio frequency commands count repeats the same way: send `timings` once, then `repeat_count` more times. This is the repeat count that transmitters such as ESPHome's and Broadlink's take, so one transmit function can serve both kinds of entity. Infrared commands always have a `repeat_count` of 0, because HA's infrared encoders already put the repeats in `timings` (a protocol's repeat frame often differs from its first, eg NEC's repeat code). Over MQTT, HA's infrared payload carries the encoder's count; TypeDaemon sets it to 0 before the handler sees it.
