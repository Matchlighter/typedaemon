"""Fans created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.fan import FanEntity
from homeassistant.const import Platform

from .entity import bridge_platform

async_setup_entry = bridge_platform(
    Platform.FAN,
    FanEntity,
    services={
        "async_turn_on": "turn_on",
        "async_turn_off": "turn_off",
        "async_set_percentage": "set_percentage",
        "async_set_preset_mode": "set_preset_mode",
        "async_oscillate": "set_oscillating",
        "async_set_direction": "set_direction",
    },
    # FanEntity derives is_on from the percentage; on/off-only fans have none
    attr_properties=("is_on",),
)
