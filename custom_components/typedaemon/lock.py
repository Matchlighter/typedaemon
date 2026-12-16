"""Locks created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.lock import LockEntity
from homeassistant.const import Platform

from .entity import bridge_platform

async_setup_entry = bridge_platform(
    Platform.LOCK,
    LockEntity,
    services={"async_lock": "lock", "async_unlock": "unlock", "async_open": "open"},
)
