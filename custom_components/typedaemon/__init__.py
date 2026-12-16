"""TypeDaemon companion integration.

Exposes Websocket commands that allow TypeDaemon to register Home Assistant actions (services)
under the `typedaemon` domain and handle them remotely, to receive webhooks, to provide stream cameras (camera platform) and to create entities whose state and services
TypeDaemon handles (entity bridge, see entity.py).
"""

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant

from .const import (
    DATA_BRIDGE_PLATFORMS,
    DATA_CAMERAS,
    DATA_ENTITIES,
    DATA_PENDING_CALLS,
    DATA_SERVICES,
    DATA_WEBHOOKS,
    DOMAIN,
)
from .websocket import register_websocket_handlers, unregister_all

# Camera hosts stream cameras; the others are entity bridge platforms (see entity.py)
PLATFORMS = [Platform.CAMERA, Platform.FAN, Platform.SWITCH]


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Set up TypeDaemon from a config entry."""
    hass.data[DOMAIN] = {
        DATA_SERVICES: {},
        DATA_PENDING_CALLS: {},
        DATA_CAMERAS: {},
        DATA_WEBHOOKS: {},
        DATA_ENTITIES: {},
        DATA_BRIDGE_PLATFORMS: {},
    }
    # Platforms first so entities can be added as soon as TypeDaemon can register them
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    register_websocket_handlers(hass)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload a config entry."""
    unload_ok = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    unregister_all(hass)
    hass.data.pop(DOMAIN, None)
    return unload_ok
