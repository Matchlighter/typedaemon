"""Buttons created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.button import ButtonDeviceClass, ButtonEntity
from homeassistant.const import Platform

from .entity import bridge_platform

async_setup_entry = bridge_platform(
    Platform.BUTTON,
    ButtonEntity,
    services={"async_press": "pressed"},
    property_types={"device_class": ButtonDeviceClass},
)
