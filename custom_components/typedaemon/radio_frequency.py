"""Radio frequency transmitters created by TypeDaemon through the entity bridge (see entity.py).

HA's `async_send_command(command)` runs TypeDaemon's `send_command` with the command as JSON (`rf_command_json`):
`{"frequency": <Hz>, "modulation": <rf_protocols' ModulationType>, "repeat_count": n, "symbol_rate"?: n,
"output_power"?: n, "timings": [...]}`. `timings` are the protocol's raw signal (µs, pulses positive, spaces negative)
for one transmission: `repeat_count` is how many more times to send it (as infrared commands present it to apps).
TypeDaemon registers `supported_frequency_ranges` as `[[min_hz, max_hz], ...]`. HA has no MQTT platform for RF, so
these entities exist over the integration only. HA keeps the state (the time of the last command) itself.
"""

from typing import Any

from homeassistant.components.radio_frequency import RadioFrequencyCommand, RadioFrequencyTransmitterEntity
from homeassistant.const import Platform

from .convert import register_json_encoder
from .entity import bridge_platform


def rf_command_json(command: RadioFrequencyCommand) -> dict[str, Any]:
    """A radio frequency command as JSON for TypeDaemon: everything rf_protocols' commands carry (frequency, modulation,
    repeat count, optional symbol rate and output power) and the raw timings of the signal, which is what a transmitter
    needs whatever protocol (Kaku, Somfy RTS, ...) encoded the command. Unset optional fields are left out."""
    return {
        "frequency": command.frequency,
        "modulation": command.modulation,
        "repeat_count": command.repeat_count,
        **{
            key: value
            for key in ("symbol_rate", "output_power")
            if (value := getattr(command, key)) is not None
        },
        "timings": command.get_raw_timings(),
    }


register_json_encoder(RadioFrequencyCommand, rf_command_json)


def frequency_ranges(value: Any) -> list[tuple[int, int]]:
    """`supported_frequency_ranges` as HA takes them, from TypeDaemon's `[[min_hz, max_hz], ...]`. Raises ValueError
    unless they are non-empty `[min, max]` pairs of positive integers (HA reads them on every command)."""
    if not isinstance(value, list) or not value:
        raise ValueError(f"must be a non-empty list of [min_hz, max_hz] pairs, got {value!r}")
    ranges = []
    for pair in value:
        if not (
            isinstance(pair, list)
            and len(pair) == 2
            and all(type(hz) is int for hz in pair)
            and 0 < pair[0] <= pair[1]
        ):
            raise ValueError(f"{pair!r} isn't a [min_hz, max_hz] pair of positive integers")
        ranges.append((pair[0], pair[1]))
    return ranges


async_setup_entry = bridge_platform(
    Platform.RADIO_FREQUENCY,
    RadioFrequencyTransmitterEntity,
    services={"async_send_command": "send_command"},
    property_types={"supported_frequency_ranges": frequency_ranges},
    attr_properties=("supported_frequency_ranges",),
    # HA's transmitter lookup iterates every transmitter's ranges: one without them would break all RF commands
    required_properties=("supported_frequency_ranges",),
)
