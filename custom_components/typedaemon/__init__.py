"""TypeDaemon companion integration.

Exposes Websocket commands that allow TypeDaemon to register Home Assistant actions (services)
under the `typedaemon` domain and handle them remotely, to receive webhooks, and to create entities whose state and services
TypeDaemon handles (entity bridge, see entity.py).
"""

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.device_registry import DeviceEntry

from .backend_switch import async_track_moved_entities
from .const import (
    DATA_BRIDGE_PLATFORMS,
    DATA_ENTITIES,
    DATA_ENTITY_LOCKS,
    DATA_ENTRY,
    DATA_FORWARDED_PLATFORMS,
    DATA_PENDING_CALLS,
    DATA_PLATFORM_LOCKS,
    DATA_SERVICES,
    DATA_TRIGGERS,
    DATA_WEBHOOKS,
    DOMAIN,
)
from .device_trigger import TriggerStore
from .devices import device_in_use
from .locks import KeyedLocks
from .websocket import register_websocket_handlers, unregister_all


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Set up TypeDaemon from a config entry."""
    hass.data[DOMAIN] = {
        DATA_SERVICES: {},
        DATA_PENDING_CALLS: {},
        DATA_WEBHOOKS: {},
        DATA_ENTITIES: {},
        DATA_TRIGGERS: TriggerStore(),
        DATA_ENTRY: entry,
        # Entity bridge platforms are set up when TypeDaemon first registers an entity of their domain (see entity.py)
        DATA_BRIDGE_PLATFORMS: {},
        DATA_FORWARDED_PLATFORMS: set(),
        DATA_PLATFORM_LOCKS: KeyedLocks(),
        DATA_ENTITY_LOCKS: KeyedLocks(),
    }
    entry.async_on_unload(async_track_moved_entities(hass))
    register_websocket_handlers(hass)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload a config entry."""
    unload_ok = await hass.config_entries.async_unload_platforms(
        entry, hass.data[DOMAIN][DATA_FORWARDED_PLATFORMS]
    )
    if unload_ok:
        unregister_all(hass)
        hass.data.pop(DOMAIN, None)
    return unload_ok


async def async_remove_config_entry_device(hass: HomeAssistant, entry: ConfigEntry, device: DeviceEntry) -> bool:
    """Let the user delete a device from HA's UI once nothing is left on it (TypeDaemon prunes those itself, except ones
    left before it did). One with entities or triggers would be recreated when TypeDaemon next registers them."""
    return not device_in_use(hass, device.id)
