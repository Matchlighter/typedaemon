"""Shims over differences between the HA versions the integration supports."""

try:
    # HA >= 2026.10 builds its schemas with probatio (voluptuous' successor, same API), which ignores voluptuous'
    # markers: a voluptuous `Required` in a schema extending one of HA's isn't enforced
    import probatio as vol
except ImportError:  # pragma: no cover
    import voluptuous as vol

from homeassistant.helpers.device_registry import DeviceEntry, DeviceInfo, DeviceRegistry

# HA >= 2026.x links a device to its parent by device id (`via_device`, by identifier, is deprecated)
_HAS_VIA_DEVICE_ID = "via_device_id" in DeviceInfo.__annotations__


def set_via_device(info: DeviceInfo, parent: DeviceEntry) -> None:
    """Make `info`'s device connected through `parent`."""
    if _HAS_VIA_DEVICE_ID:
        info["via_device_id"] = parent.id
    else:  # pragma: no cover
        info["via_device"] = next(iter(parent.identifiers))


def device_belongs_to(device: DeviceEntry, config_entry_id: str) -> bool:
    """Whether `device` belongs to the config entry (one entry per device on HA >= 2026.x, a set before)."""
    if hasattr(device, "config_entry_id"):
        return device.config_entry_id == config_entry_id
    return config_entry_id in device.config_entries  # pragma: no cover


def find_device(registry: DeviceRegistry, info: DeviceInfo, config_entry_id: str) -> DeviceEntry | None:
    """The config entry's device that `info`'s identifiers or connections name, if any. HA >= 2026.x deprecates the
    registry-wide `async_get_device`: identifiers and connections are only unique within a config entry."""
    identifiers, connections = info.get("identifiers"), info.get("connections")
    if hasattr(registry, "async_get_devices"):
        devices = registry.async_get_devices(identifiers=identifiers, connections=connections, config_entry_id=config_entry_id)
        return devices[0] if devices else None
    return registry.async_get_device(identifiers=identifiers, connections=connections)  # pragma: no cover


__all__ = ["device_belongs_to", "find_device", "set_via_device", "vol"]
