"""Lawn mowers created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.lawn_mower import LawnMowerActivity, LawnMowerEntity
from homeassistant.const import Platform

from .entity import bridge_platform

async_setup_entry = bridge_platform(
    Platform.LAWN_MOWER,
    LawnMowerEntity,
    services={
        "async_start_mowing": "start_mowing",
        "async_pause": "pause",
        "async_dock": "dock",
        "async_stop": "stop",
    },
    property_types={
        "activity": LawnMowerActivity,
    },
)
