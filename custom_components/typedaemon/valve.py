"""Valves created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.valve import ValveEntity
from homeassistant.const import Platform

from .entity import bridge_platform

async_setup_entry = bridge_platform(
    Platform.VALVE,
    ValveEntity,
    services={
        "async_open_valve": "open",
        "async_close_valve": "close",
        "async_stop_valve": "stop",
        "async_set_valve_position": "set_position",
    },
)
