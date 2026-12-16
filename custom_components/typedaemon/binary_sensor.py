"""Binary sensors created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.binary_sensor import BinarySensorDeviceClass, BinarySensorEntity
from homeassistant.const import Platform

from .entity import bridge_platform

async_setup_entry = bridge_platform(
    Platform.BINARY_SENSOR,
    BinarySensorEntity,
    services={},
    property_types={"device_class": BinarySensorDeviceClass},
)
