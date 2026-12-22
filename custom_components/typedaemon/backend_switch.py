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
one "composite". So the user's customizations of the old device (name, area, labels, disabled) are copied onto the
device the new platform links the entry to (`async_track_moved_entities`), where that device hasn't its own. Until then
(or if it has another area) an area the entity got from its old device is set on the entity itself.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.entity import entity_sources
from homeassistant.helpers.entity_platform import async_get_platforms
from homeassistant.util.hass_dict import HassKey

from .const import DATA_ENTITIES, DATA_ENTRY, DOMAIN
from .devices import async_prune_device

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
    device_id = registry.async_get(entity_id).device_id
    await _async_move(hass, entity_id, platform, entries[0].entry_id)
    # The entry left TypeDaemon's device: remove it (and empty parents) if nothing else is on it
    async_prune_device(hass, device_id)


async def _async_move(hass: HomeAssistant, entity_id: str, platform: str, config_entry_id: str) -> None:
    registry = er.async_get(hass)
    entry = registry.async_get(entity_id)
    if entity_id in entity_sources(hass):
        loaded = (p.entities[entity_id] for p in async_get_platforms(hass, entry.platform) if entity_id in p.entities)
        if (entity := next(loaded, None)) is None:
            # HA refuses to move a loaded entity's entry
            raise HomeAssistantError(f"Can't unload {entity_id} from {entry.platform} to move it to {platform}")
        await entity.async_remove()

    moved = _MovedFromDevice.capture(hass, entry)
    if moved is not None:
        if moved.pinned_area is not None:
            registry.async_update_entity(entity_id, area_id=moved.pinned_area)
        hass.data[_MOVED_ENTITIES].add(entity_id, moved)

    registry.async_update_entity_platform(
        entity_id,
        platform,
        new_config_entry_id=config_entry_id,
        new_config_subentry_id=None,
        new_device_id=None,
    )


@dataclass(frozen=True)
class _Customization:
    """A device field the user customizes, copied from a moved entity's old device to its new one"""

    field: str
    # Whether the value is the user's (else there's nothing to copy, or the new device's may be replaced)
    is_set: Callable[[Any], bool] = lambda value: value is not None
    # The value to copy, from the old device's
    capture: Callable[[Any], Any] = lambda value: value


_CUSTOMIZATIONS = {
    c.field: c
    for c in (
        _Customization("name_by_user"),
        _Customization("area_id"),
        _Customization("labels", is_set=bool, capture=set),  # Empty set when unset
        # Not one inherited from its config entry
        _Customization("disabled_by", capture=lambda by: by if by is dr.DeviceEntryDisabler.USER else None),
    )
}


@dataclass(frozen=True)
class _MovedFromDevice:
    """User customizations of the device a moved entity left, to copy onto the device it joins"""

    device_id: str
    # The old device's `_CUSTOMIZATIONS` the user set, by field
    customizations: Mapping[str, Any]
    # Area set on the entity because it had none of its own and inherited its old device's
    pinned_area: str | None

    @classmethod
    def capture(cls, hass: HomeAssistant, entry: er.RegistryEntry) -> _MovedFromDevice | None:
        """The customizations of the device `entry` (about to move) is on, if any"""
        device = entry.device_id and dr.async_get(hass).async_get(entry.device_id)
        if not device:
            return None
        values = {field: c.capture(getattr(device, field)) for field, c in _CUSTOMIZATIONS.items()}
        return cls(
            device_id=device.id,
            customizations={field: value for field, value in values.items() if _CUSTOMIZATIONS[field].is_set(value)},
            pinned_area=device.area_id if entry.area_id is None else None,
        )

    @callback
    def async_apply(self, hass: HomeAssistant, entity_id: str, device: dr.DeviceEntry) -> None:
        """Copy the customizations the new device hasn't its own of, in one update. Its entities follow a disable;
        the moved entry is disabled by its old device already, so this keeps HA from re-enabling (and reloading) it."""
        changes = {}
        if device.id != self.device_id:
            changes = {
                field: value
                for field, value in self.customizations.items()
                if not _CUSTOMIZATIONS[field].is_set(getattr(device, field))
            }
        if changes:
            device = dr.async_get(hass).async_update_device(device.id, **changes)
        registry = er.async_get(hass)
        entry = registry.async_get(entity_id)
        if self.pinned_area and entry.area_id == self.pinned_area and device.area_id == self.pinned_area:
            # The entity follows its device's area again
            registry.async_update_entity(entity_id, area_id=None)


class _MovedEntities:
    """Moved entities whose new platform hasn't linked them to a device yet, with their old device's customizations"""

    def __init__(self, hass: HomeAssistant) -> None:
        self._hass = hass
        self._moved: dict[str, _MovedFromDevice] = {}

    def add(self, entity_id: str, moved: _MovedFromDevice) -> None:
        self._moved[entity_id] = moved

    @callback
    def async_listen(self) -> Callable[[], None]:
        """Copy a moved entity's customizations once it's linked to a device. Returns the unsubscribe callback."""
        return self._hass.bus.async_listen(er.EVENT_ENTITY_REGISTRY_UPDATED, self._linked, event_filter=self._filter)

    @callback
    def _filter(self, data: er.EventEntityRegistryUpdatedData) -> bool:
        return data["entity_id"] in self._moved and (
            data["action"] == "remove" or (data["action"] == "update" and "device_id" in data["changes"])
        )

    @callback
    def _linked(self, event: Event[er.EventEntityRegistryUpdatedData]) -> None:
        entity_id = event.data["entity_id"]
        if event.data["action"] == "remove":
            self._moved.pop(entity_id, None)
            return
        entry = er.async_get(self._hass).async_get(entity_id)
        device = entry and entry.device_id and dr.async_get(self._hass).async_get(entry.device_id)
        if device:
            self._moved.pop(entity_id).async_apply(self._hass, entity_id, device)


_MOVED_ENTITIES: HassKey[_MovedEntities] = HassKey(f"{DOMAIN}_moved_entities")


@callback
def async_track_moved_entities(hass: HomeAssistant) -> Callable[[], None]:
    """Copy a moved entity's old device customizations once its new platform links it to a device. Returns the
    callback that stops it."""
    tracker = hass.data[_MOVED_ENTITIES] = _MovedEntities(hass)
    unsubscribe = tracker.async_listen()

    @callback
    def _stop() -> None:
        unsubscribe()
        hass.data.pop(_MOVED_ENTITIES, None)

    return _stop
