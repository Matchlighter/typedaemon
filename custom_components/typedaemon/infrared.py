"""Infrared emitters and receivers created by TypeDaemon through the entity bridge (see entity.py).

HA's infrared domain has two entity classes; TypeDaemon names its entity's by `device_class` (`emitter`, `receiver`).

- Emitter: HA's `async_send_command(command)` runs TypeDaemon's `send_command` with the command as
  `{"timings": [...], "modulation": <carrier Hz>, "repeat_count": n}` (`infrared_command_json`), the payload HA's MQTT
  emitters publish. `timings` already include the `repeat_count` repeats (HA's encoders add them), so TypeDaemon hands
  apps the command with `repeat_count` 0, as radio frequency commands count repeats still to send.
- Receiver: TypeDaemon reports a received signal with `typedaemon/entity/fire` and
  `signal: {"timings": [...], "modulation"?: <carrier Hz> | null}` (see websocket.py).

HA keeps the state (the time of the last command or signal) itself.
"""

from typing import Any

from homeassistant.components.infrared import (
    InfraredCommand,
    InfraredDeviceClass,
    InfraredEmitterEntity,
    InfraredReceivedSignal,
    InfraredReceiverEntity,
)
from homeassistant.const import Platform
from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError

from .convert import register_json_encoder
from .entity import BridgeClass, bridge_role_platform


def infrared_command_json(command: InfraredCommand) -> dict[str, Any]:
    """An infrared command as JSON for TypeDaemon: its raw timings (µs, pulses positive, spaces negative), carrier
    frequency and repeat count. infrared_protocols has no serialisable form of its protocol commands (NEC, Sony, ...),
    and the raw form is what an emitter transmits."""
    return {
        "timings": command.get_raw_timings(),
        "modulation": command.modulation,
        "repeat_count": command.repeat_count,
    }


register_json_encoder(InfraredCommand, infrared_command_json)


class SignalReceiver:
    """Mixin for receivers: `typedaemon/entity/fire` reports the received `signal`."""

    @callback
    def async_fire(self, msg: dict[str, Any]) -> bool:
        """False without `signal` (websocket.py validated its shape). Raises HomeAssistantError before the entity is
        added (HA's `_handle_received_signal` writes state)."""
        if (signal := msg.get("signal")) is None:
            return False
        if self.hass is None or self.platform is None:
            raise HomeAssistantError(f"{self.entity_id or self.unique_id} isn't added to HA yet")
        self._handle_received_signal(InfraredReceivedSignal(signal["timings"], signal.get("modulation")))
        return True


async_setup_entry = bridge_role_platform(
    Platform.INFRARED,
    "device_class",
    {
        InfraredDeviceClass.EMITTER.value: BridgeClass(
            InfraredEmitterEntity, services={"async_send_command": "send_command"}
        ),
        InfraredDeviceClass.RECEIVER.value: BridgeClass(InfraredReceiverEntity, mixins=(SignalReceiver,)),
    },
)
