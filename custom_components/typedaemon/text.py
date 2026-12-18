"""Texts created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.text import TextEntity, TextMode
from homeassistant.const import Platform

from .entity import bridge_platform

async_setup_entry = bridge_platform(
    Platform.TEXT,
    TextEntity,
    services={"async_set_value": "set_value"},
    property_types={"mode": TextMode},
)
