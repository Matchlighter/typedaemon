"""Humidifiers created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.humidifier import (
    HumidifierAction,
    HumidifierDeviceClass,
    HumidifierEntity,
    HumidifierEntityFeature,
)
from homeassistant.const import Platform

from .entity import bridge_platform, flags

async_setup_entry = bridge_platform(
    Platform.HUMIDIFIER,
    HumidifierEntity,
    services={
        "async_turn_on": "turn_on",
        "async_turn_off": "turn_off",
        "async_set_humidity": "set_target_humidity",
        "async_set_mode": "set_mode",
    },
    property_types={
        "supported_features": flags(HumidifierEntityFeature),
        "device_class": HumidifierDeviceClass,
        "action": HumidifierAction,
    },
)
