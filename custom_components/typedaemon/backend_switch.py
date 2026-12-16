"""Moving an entity's registry entry between TypeDaemon's entity backends (MQTT discovery and this integration).

The registry entry keeps the entity's entity_id (and so its history) and the user's customizations (name, area,
labels, disabled/hidden, options...), so switching a TypeDaemon app's `entities` option shouldn't recreate it.
HA moves an entry to another platform with `async_update_entity_platform`, which refuses loaded entities. So:

1. unload the entity from its current platform, leaving its registry entry,
2. move the entry (the new platform's entity then takes it over, by unique_id, when added),
3. only then may TypeDaemon clear the old MQTT topics: an empty discovery payload for a loaded MQTT entity deletes its
   registry entry. Once moved, MQTT neither knows the entity nor finds an entry of its own for it.

The entry leaves its device. Matching identifiers/connections don't make MQTT's and this integration's devices one:
since HA 2026.x a device belongs to a single config entry, and identifiers/connections are unique only within it
(`device_info_from_td`). Devices sharing them used to merge into one multi-entry device; pre-split ones still show as
one "composite". So an area the entity got from its device is set on the entity itself.
"""

from __future__ import annotations

from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.entity import entity_sources
from homeassistant.helpers.entity_platform import async_get_platforms

from .const import DATA_ENTITIES, DATA_ENTRY, DOMAIN

MQTT_DOMAIN = "mqtt"


class NoTargetPlatform(Exception):
    """The platform an entity should move to isn't set up."""


async def async_adopt_mqtt_entity(hass: HomeAssistant, domain: str, unique_id: str) -> None:
    """Move the registry entry of the MQTT entity TypeDaemon created for this entity to this integration, before
    registering it here. No-op without one, or if this integration has its own entry already."""
    registry = er.async_get(hass)
    entity_id = registry.async_get_entity_id(domain, MQTT_DOMAIN, unique_id)
    if entity_id is None or registry.async_get_entity_id(domain, DOMAIN, unique_id):
        return
    old = registry.async_get(entity_id)
    await _async_move(hass, entity_id, DOMAIN, hass.data[DOMAIN][DATA_ENTRY].entry_id)

    if old.device_id and MQTT_DOMAIN in hass.config.components:
        # Remove the MQTT device if nothing of MQTT's (entities, device triggers, tags) is left on it
        from homeassistant.components.mqtt.util import async_cleanup_device_registry  # noqa: PLC0415

        await async_cleanup_device_registry(hass, old.device_id, old.config_entry_id)


async def async_release_entity(hass: HomeAssistant, domain: str, unique_id: str, platform: str) -> None:
    """Move this integration's registry entry of the entity to `platform` (`mqtt`), before TypeDaemon creates it
    there. No-op without one, or if `platform` has its own entry already. Raises NoTargetPlatform."""
    registry = er.async_get(hass)
    entity_id = registry.async_get_entity_id(domain, DOMAIN, unique_id)
    if entity_id is None or registry.async_get_entity_id(domain, platform, unique_id):
        return
    if not (entries := hass.config_entries.async_loaded_entries(platform)):
        raise NoTargetPlatform(f"{platform} isn't set up")
    hass.data[DOMAIN][DATA_ENTITIES].pop((domain, unique_id), None)
    await _async_move(hass, entity_id, platform, entries[0].entry_id)


async def _async_move(hass: HomeAssistant, entity_id: str, platform: str, config_entry_id: str) -> None:
    registry = er.async_get(hass)
    entry = registry.async_get(entity_id)
    if entity_id in entity_sources(hass):
        loaded = (p.entities[entity_id] for p in async_get_platforms(hass, entry.platform) if entity_id in p.entities)
        if (entity := next(loaded, None)) is None:
            # HA refuses to move a loaded entity's entry
            raise HomeAssistantError(f"Can't unload {entity_id} from {entry.platform} to move it to {platform}")
        await entity.async_remove()

    if entry.area_id is None and entry.device_id:
        device = dr.async_get(hass).async_get(entry.device_id)
        if device is not None and device.area_id:
            registry.async_update_entity(entity_id, area_id=device.area_id)

    registry.async_update_entity_platform(
        entity_id,
        platform,
        new_config_entry_id=config_entry_id,
        new_config_subentry_id=None,
        new_device_id=None,
    )
