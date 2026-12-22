"""Removal of the devices TypeDaemon's entities and device triggers create.

HA keeps a device after its last entity is removed, so TypeDaemon prunes its own: once nothing is left on a device (no
entity, device trigger or child device), it is removed, then its parent if that is left empty in turn.
"""

from __future__ import annotations

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import device_registry as dr, entity_registry as er

from .compat import device_belongs_to
from .const import DATA_ENTRY, DATA_TRIGGERS, DOMAIN


@callback
def device_in_use(hass: HomeAssistant, device_id: str) -> bool:
    """Whether anything is on the device: an entity (also disabled), a device trigger or a child device."""
    if er.async_entries_for_device(er.async_get(hass), device_id, include_disabled_entities=True):
        return True
    triggers = hass.data[DOMAIN][DATA_TRIGGERS].triggers.values() if DOMAIN in hass.data else ()
    if any(t.device_id == device_id for t in triggers):
        return True
    return any(d.via_device_id == device_id for d in dr.async_get(hass).devices.values())


@callback
def async_prune_device(hass: HomeAssistant, device_id: str | None) -> None:
    """Remove TypeDaemon's device `device_id` if nothing is left on it, then its parent the same way."""
    registry = dr.async_get(hass)
    entry_id = hass.data[DOMAIN][DATA_ENTRY].entry_id
    while device_id and (device := registry.async_get(device_id)) and device_belongs_to(device, entry_id):
        if device_in_use(hass, device_id):
            return
        registry.async_update_device(device_id, remove_config_entry_id=entry_id)
        device_id = device.via_device_id
