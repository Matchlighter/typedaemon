"""Notify entities created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.notify import NotifyEntity
from homeassistant.const import Platform

from .entity import bridge_platform

async_setup_entry = bridge_platform(
    Platform.NOTIFY,
    NotifyEntity,
    services={"async_send_message": "send_message"},
)
