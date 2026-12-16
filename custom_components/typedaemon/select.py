"""Selects created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.select import SelectEntity
from homeassistant.const import Platform

from .entity import bridge_platform

async_setup_entry = bridge_platform(
    Platform.SELECT,
    SelectEntity,
    services={"async_select_option": "select_option"},
)
