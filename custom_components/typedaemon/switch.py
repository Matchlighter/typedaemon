"""Switches created by TypeDaemon through the entity bridge (see entity.py)."""

from __future__ import annotations

from typing import Any

from homeassistant.components.switch import SwitchEntity
from homeassistant.const import Platform

from .entity import TypeDaemonEntity, bridge_platform


class TypeDaemonSwitch(TypeDaemonEntity, SwitchEntity):
    """A switch whose state TypeDaemon pushes and whose turn_on/turn_off TypeDaemon handles."""

    async def async_turn_on(self, **kwargs: Any) -> None:
        """Have TypeDaemon turn the switch on."""
        await self.async_call_td("turn_on", kwargs)

    async def async_turn_off(self, **kwargs: Any) -> None:
        """Have TypeDaemon turn the switch off."""
        await self.async_call_td("turn_off", kwargs)


async_setup_entry = bridge_platform(Platform.SWITCH, TypeDaemonSwitch)
