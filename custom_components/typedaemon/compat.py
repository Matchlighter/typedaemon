"""Shims over differences between the HA versions the integration supports."""

try:
    # HA >= 2026.10 builds its schemas with probatio (voluptuous' successor, same API), which ignores voluptuous'
    # markers: a voluptuous `Required` in a schema extending one of HA's isn't enforced
    import probatio as vol
except ImportError:  # pragma: no cover
    import voluptuous as vol

from homeassistant.helpers.device_registry import DeviceEntry, DeviceInfo

# HA >= 2026.x links a device to its parent by device id (`via_device`, by identifier, is deprecated)
_HAS_VIA_DEVICE_ID = "via_device_id" in DeviceInfo.__annotations__


def set_via_device(info: DeviceInfo, parent: DeviceEntry) -> None:
    """Make `info`'s device connected through `parent`."""
    if _HAS_VIA_DEVICE_ID:
        info["via_device_id"] = parent.id
    else:  # pragma: no cover
        info["via_device"] = next(iter(parent.identifiers))


__all__ = ["set_via_device", "vol"]
