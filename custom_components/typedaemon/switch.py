"""Switches created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.switch import SwitchEntity
from homeassistant.const import Platform

from .entity import bridge_platform

async_setup_entry = bridge_platform(
    Platform.SWITCH,
    SwitchEntity,
    services={"async_turn_on": "turn_on", "async_turn_off": "turn_off"},
)
