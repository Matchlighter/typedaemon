"""Vacuums created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.vacuum import StateVacuumEntity, VacuumActivity, VacuumEntityFeature
from homeassistant.const import Platform

from .entity import bridge_platform, flags

async_setup_entry = bridge_platform(
    Platform.VACUUM,
    StateVacuumEntity,
    services={
        "async_start": "start",
        "async_pause": "pause",
        "async_stop": "stop",
        "async_return_to_base": "return_to_base",
        "async_clean_spot": "clean_spot",
        "async_locate": "locate",
        "async_set_fan_speed": "set_fan_speed",
        "async_send_command": "send_command",
    },
    property_types={
        "supported_features": flags(VacuumEntityFeature),
        "activity": VacuumActivity,
    },
)
