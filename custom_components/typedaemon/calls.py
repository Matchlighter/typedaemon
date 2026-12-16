"""Calls forwarded to TypeDaemon and answered with `typedaemon/action/response`."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import Any
import uuid

from homeassistant.components import websocket_api
from homeassistant.components.websocket_api.connection import ActiveConnection
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError

from .const import CONF_CALL_ID, DATA_PENDING_CALLS, DOMAIN


@dataclass
class PendingCall:
    """A call awaiting TypeDaemon's response; only the connection it was sent on may answer it."""

    future: asyncio.Future
    connection: ActiveConnection


def pending_call(hass: HomeAssistant, connection: ActiveConnection, call_id: str) -> asyncio.Future | None:
    """The future of a call sent on `connection` that awaits a response, if any."""
    call: PendingCall | None = hass.data[DOMAIN][DATA_PENDING_CALLS].get(call_id)
    if call is None or call.connection is not connection or call.future.done():
        return None
    return call.future


class CallForwarder:
    """Sends calls as events on one TypeDaemon subscription and awaits their responses.

    Each call gets a `call_id` registered in the integration's pending calls, which `typedaemon/action/response`
    completes (an `error` is raised to the caller as HomeAssistantError).
    """

    def __init__(self, hass: HomeAssistant, connection: ActiveConnection, msg_id: int) -> None:
        self._hass = hass
        self._connection = connection
        self._msg_id = msg_id
        self._pending: dict[str, PendingCall] = hass.data[DOMAIN][DATA_PENDING_CALLS]
        # Calls sent through this forwarder that are awaiting a response
        self._own_calls: set[str] = set()

    async def async_call(self, payload: dict[str, Any], timeout: float | None = None) -> Any:
        """Send `{call_id, **payload}` to TypeDaemon and return its response. Raises HomeAssistantError if TypeDaemon
        doesn't respond within `timeout` seconds (None: waits until the subscription ends)."""
        call_id = uuid.uuid4().hex
        future = self._hass.loop.create_future()
        self._pending[call_id] = PendingCall(future, self._connection)
        self._own_calls.add(call_id)
        try:
            self._connection.send_message(
                websocket_api.event_message(self._msg_id, {CONF_CALL_ID: call_id, **payload})
            )
            async with asyncio.timeout(timeout):
                return await future
        except TimeoutError:
            raise HomeAssistantError(f"TypeDaemon didn't respond within {timeout} s") from None
        finally:
            self._pending.pop(call_id, None)
            self._own_calls.discard(call_id)

    @callback
    def fail_pending(self, message: str) -> None:
        """Fail calls still awaiting a response (the subscription ended)."""
        for call_id in list(self._own_calls):
            call = self._pending.get(call_id)
            if call and not call.future.done():
                call.future.set_exception(HomeAssistantError(message))
