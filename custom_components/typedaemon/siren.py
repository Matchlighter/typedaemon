"""Sirens created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.siren import SirenEntity, SirenEntityFeature
from homeassistant.const import Platform

from .entity import bridge_platform, flags

async_setup_entry = bridge_platform(
    Platform.SIREN,
    SirenEntity,
    services={"async_turn_on": "turn_on", "async_turn_off": "turn_off"},
    property_types={"supported_features": flags(SirenEntityFeature)},
)
