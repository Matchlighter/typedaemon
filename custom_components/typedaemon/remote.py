"""Remotes created by TypeDaemon through the entity bridge (see entity.py)."""

from homeassistant.components.remote import RemoteEntity
from homeassistant.const import Platform

from .entity import bridge_platform

async_setup_entry = bridge_platform(
    Platform.REMOTE,
    RemoteEntity,
    services={
        "async_turn_on": "turn_on",
        "async_turn_off": "turn_off",
        "async_send_command": "send_command",
        "async_learn_command": "learn_command",
        "async_delete_command": "delete_command",
    },
)
