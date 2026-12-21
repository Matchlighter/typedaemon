"""Events created by TypeDaemon through the entity bridge (see entity.py).

TypeDaemon fires them with `typedaemon/entity/fire` (see websocket.py), which calls the entity's
`async_fire` (`EventFirer`): HA's `_trigger_event`.
"""

from typing import Any

from homeassistant.components.event import EventEntity
from homeassistant.const import Platform
from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError

from .entity import bridge_platform


class EventFirer:
    """Mixin for events: `typedaemon/entity/fire` records the event `event_type` with `event_attributes`."""

    @callback
    def async_fire(self, msg: dict[str, Any]) -> bool:
        """False without `event_type`. Raises HomeAssistantError for an event type the entity doesn't list."""
        if "event_type" not in msg:
            return False
        try:
            self._trigger_event(msg["event_type"], msg.get("event_attributes"))  # noqa: SLF001 - HA's API for integrations firing events
        except ValueError as err:
            raise HomeAssistantError(str(err)) from err
        self.async_write_if_added()
        return True


async_setup_entry = bridge_platform(
    Platform.EVENT,
    EventEntity,
    services={},
    mixins=(EventFirer,),
)
