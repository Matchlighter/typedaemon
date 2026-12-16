"""Numbers created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.number import NumberDeviceClass, NumberEntity, NumberMode
from homeassistant.const import Platform

from .entity import bridge_platform

async_setup_entry = bridge_platform(
    Platform.NUMBER,
    NumberEntity,
    services={"async_set_native_value": "set_value"},
    property_types={"device_class": NumberDeviceClass, "mode": NumberMode},
)
