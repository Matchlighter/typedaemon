"""Locks created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.lock import LockEntity, LockEntityFeature
from homeassistant.const import Platform

from .entity import bridge_platform, flags

async_setup_entry = bridge_platform(
    Platform.LOCK,
    LockEntity,
    services={"async_lock": "lock", "async_unlock": "unlock", "async_open": "open"},
    property_types={"supported_features": flags(LockEntityFeature)},
)
