"""Events created by TypeDaemon through the entity bridge (see entity.py).

TypeDaemon fires them with `typedaemon/entity/fire` (see websocket.py), which calls the entity's `_trigger_event`.
"""

from typing import Any

from homeassistant.components.event import EventDeviceClass, EventEntity
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError

from .entity import bridge_platform, get_entity

EVENT_DOMAIN = "event"


def async_fire_event(
    hass: HomeAssistant, unique_id: str, event_type: str, attributes: dict[str, Any] | None = None
) -> bool:
    """Fire an event on the TypeDaemon event entity; False if there is none. Raises HomeAssistantError for an
    event type the entity doesn't list."""
    entity = get_entity(hass, EVENT_DOMAIN, unique_id)
    if not isinstance(entity, EventEntity):
        return False
    try:
        entity._trigger_event(event_type, attributes)  # noqa: SLF001 - HA's API for integrations firing events
    except ValueError as err:
        raise HomeAssistantError(str(err)) from err
    entity.async_write_if_added()
    return True

async_setup_entry = bridge_platform(
    Platform.EVENT,
    EventEntity,
    services={},
    property_types={"device_class": EventDeviceClass},
)
