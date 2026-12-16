"""Calls forwarded to TypeDaemon and answered with `typedaemon/action/response`."""

from __future__ import annotations

import asyncio
from typing import Any
import uuid

from homeassistant.components import websocket_api
from homeassistant.components.websocket_api.connection import ActiveConnection
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError

from .const import CONF_CALL_ID, DATA_PENDING_CALLS, DOMAIN


class CallForwarder:
    """Sends calls as events on one TypeDaemon subscription and awaits their responses.

    Each call gets a `call_id` registered in the integration's pending calls, which `typedaemon/action/response`
    completes (an `error` is raised to the caller as HomeAssistantError).
    """

    def __init__(self, hass: HomeAssistant, connection: ActiveConnection, msg_id: int) -> None:
        self._hass = hass
        self._connection = connection
        self._msg_id = msg_id
        self._pending: dict[str, asyncio.Future] = hass.data[DOMAIN][DATA_PENDING_CALLS]
        # Calls sent through this forwarder that are awaiting a response
        self._own_calls: set[str] = set()

    async def async_call(self, payload: dict[str, Any]) -> Any:
        """Send `{call_id, **payload}` to TypeDaemon and return its response."""
        call_id = uuid.uuid4().hex
        future = self._hass.loop.create_future()
        self._pending[call_id] = future
        self._own_calls.add(call_id)
        try:
            self._connection.send_message(
                websocket_api.event_message(self._msg_id, {CONF_CALL_ID: call_id, **payload})
            )
            return await future
        finally:
            self._pending.pop(call_id, None)
            self._own_calls.discard(call_id)

    @callback
    def fail_pending(self, message: str) -> None:
        """Fail calls still awaiting a response (the subscription ended)."""
        for call_id in list(self._own_calls):
            future = self._pending.get(call_id)
            if future and not future.done():
                future.set_exception(HomeAssistantError(message))
