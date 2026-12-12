"""Websocket API for TypeDaemon."""

import asyncio
import json
import logging
from collections.abc import Callable
from typing import Any
import uuid

from aiohttp.web import Request
import voluptuous as vol

from homeassistant.components import webhook, websocket_api
from homeassistant.components.websocket_api.connection import ActiveConnection
from homeassistant.const import CONF_DESCRIPTION, CONF_ID, CONF_NAME, CONF_TYPE
from homeassistant.core import (
    HomeAssistant,
    ServiceCall,
    ServiceResponse,
    SupportsResponse,
    callback,
)
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.service import async_set_service_schema

from .camera import async_remove_camera, async_upsert_camera
from .const import (
    CONF_ALLOWED_METHODS,
    CONF_ATTRIBUTES,
    CONF_CALL_ID,
    CONF_DEVICE,
    CONF_ERROR,
    CONF_FIELDS,
    CONF_LOCAL_ONLY,
    CONF_RESPONSE,
    CONF_SERVICE,
    CONF_STILL_IMAGE_URL,
    CONF_STREAM_SOURCE,
    CONF_UNIQUE_ID,
    CONF_WEBHOOK_ID,
    DATA_CAMERAS,
    DATA_PENDING_CALLS,
    DATA_SERVICES,
    DATA_WEBHOOKS,
    DOMAIN,
)

_LOGGER = logging.getLogger(__name__)


@callback
def register_websocket_handlers(hass: HomeAssistant) -> None:
    """Register the websocket handlers."""
    websocket_api.async_register_command(hass, websocket_register_action)
    websocket_api.async_register_command(hass, websocket_action_response)
    websocket_api.async_register_command(hass, websocket_register_camera)
    websocket_api.async_register_command(hass, websocket_update_camera)
    websocket_api.async_register_command(hass, websocket_remove_camera)
    websocket_api.async_register_command(hass, websocket_register_webhook)


@callback
def unregister_all(hass: HomeAssistant) -> None:
    """Remove all actions and webhooks registered by TypeDaemon connections."""
    for key in (DATA_SERVICES, DATA_WEBHOOKS):
        for remove in list(hass.data[DOMAIN][key].values()):
            remove()


def _domain_data(hass: HomeAssistant, key: str) -> dict | None:
    """One of the integration's registries, or None if it isn't loaded."""
    return hass.data.get(DOMAIN, {}).get(key)


def _require_loaded(
    hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any], key: str
) -> dict | None:
    """Like `_domain_data`, but replies with a `not_loaded` error if the integration isn't loaded."""
    data = _domain_data(hass, key)
    if data is None:
        connection.send_error(msg[CONF_ID], "not_loaded", f"{DOMAIN} is not loaded")
    return data


@callback
def _bind_to_subscription(
    connection: ActiveConnection,
    msg: dict[str, Any],
    registry: dict[str, Callable[[], None]],
    key: str,
    teardown: Callable[[], None],
) -> None:
    """Keep a registration in `registry` until its subscription ends, the connection closes or the integration unloads; then `teardown`. Sends the result."""

    @callback
    def remove() -> None:
        # May be called both on integration unload and on connection close
        if registry.get(key) is not remove:
            return
        del registry[key]
        teardown()

    registry[key] = remove
    connection.subscriptions[msg[CONF_ID]] = remove
    connection.send_result(msg[CONF_ID])


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        vol.Required(CONF_TYPE): "typedaemon/action/register",
        vol.Required(CONF_SERVICE): cv.slug,
        vol.Optional(CONF_NAME): cv.string,
        vol.Optional(CONF_DESCRIPTION): cv.string,
        vol.Optional(CONF_FIELDS, default={}): dict,
    }
)
@callback
def websocket_register_action(
    hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
) -> None:
    """Register an action and forward calls to this connection until unsubscribed."""
    service = msg[CONF_SERVICE]
    services = _require_loaded(hass, connection, msg, DATA_SERVICES)
    if services is None:
        return
    pending_calls: dict[str, asyncio.Future] = hass.data[DOMAIN][DATA_PENDING_CALLS]

    if hass.services.has_service(DOMAIN, service):
        connection.send_error(
            msg[CONF_ID],
            "already_registered",
            f"Action {DOMAIN}.{service} is already registered",
        )
        return

    # Calls dispatched through this registration that are awaiting a response
    own_calls: set[str] = set()

    async def handle_call(call: ServiceCall) -> ServiceResponse:
        call_id = uuid.uuid4().hex
        future = hass.loop.create_future()
        pending_calls[call_id] = future
        own_calls.add(call_id)

        try:
            connection.send_message(
                websocket_api.event_message(
                    msg[CONF_ID],
                    {
                        CONF_CALL_ID: call_id,
                        "data": dict(call.data),
                        "context": call.context.as_dict(),
                        "return_response": call.return_response,
                    },
                )
            )
            response = await future
        finally:
            pending_calls.pop(call_id, None)
            own_calls.discard(call_id)

        if not call.return_response:
            return None
        return response or {}

    @callback
    def remove_action() -> None:
        hass.services.async_remove(DOMAIN, service)

        for call_id in list(own_calls):
            future = pending_calls.get(call_id)
            if future and not future.done():
                future.set_exception(
                    HomeAssistantError(
                        f"TypeDaemon unregistered {DOMAIN}.{service} before responding"
                    )
                )

        _LOGGER.info("Action removed: %s.%s", DOMAIN, service)

    hass.services.async_register(
        DOMAIN,
        service,
        handle_call,
        supports_response=SupportsResponse.OPTIONAL,
    )
    async_set_service_schema(
        hass,
        DOMAIN,
        service,
        {
            CONF_NAME: msg.get(CONF_NAME, service),
            CONF_DESCRIPTION: msg.get(CONF_DESCRIPTION, ""),
            CONF_FIELDS: msg[CONF_FIELDS],
        },
    )
    _LOGGER.info("Action registered: %s.%s", DOMAIN, service)
    _bind_to_subscription(connection, msg, services, service, remove_action)


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        vol.Required(CONF_TYPE): "typedaemon/action/response",
        vol.Required(CONF_CALL_ID): cv.string,
        vol.Optional(CONF_RESPONSE): vol.Any(dict, None),
        vol.Optional(CONF_ERROR): cv.string,
    }
)
@callback
def websocket_action_response(
    hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
) -> None:
    """Complete a pending action call."""
    future = hass.data[DOMAIN][DATA_PENDING_CALLS].get(msg[CONF_CALL_ID])
    if future is None or future.done():
        connection.send_error(
            msg[CONF_ID], "not_found", f"No pending call {msg[CONF_CALL_ID]}"
        )
        return

    if CONF_ERROR in msg:
        future.set_exception(HomeAssistantError(msg[CONF_ERROR]))
    else:
        future.set_result(msg.get(CONF_RESPONSE))

    connection.send_result(msg[CONF_ID])


# Camera config fields; omitted fields are left unchanged by `typedaemon/camera/update`
CAMERA_FIELDS = {
    vol.Optional(CONF_NAME): vol.Any(cv.string, None),
    vol.Optional(CONF_STREAM_SOURCE): vol.Any(cv.string, None),
    vol.Optional(CONF_STILL_IMAGE_URL): vol.Any(cv.url, None),
    vol.Optional(CONF_ATTRIBUTES): vol.Any(dict, None),
    vol.Optional(CONF_DEVICE): vol.Any(dict, None),
}


def _camera_config(msg: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in msg.items() if k not in (CONF_ID, CONF_TYPE)}


def _cameras(hass: HomeAssistant) -> dict | None:
    return _domain_data(hass, DATA_CAMERAS)


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        vol.Required(CONF_TYPE): "typedaemon/camera/register",
        vol.Required(CONF_UNIQUE_ID): cv.string,
        **CAMERA_FIELDS,
    }
)
@callback
def websocket_register_camera(
    hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
) -> None:
    """Create or take over a stream camera. It's available until this subscription ends (or the connection closes).

    Re-registering an existing unique_id (e.g. after a reconnect) updates it and moves ownership to the new registration.
    """
    if _require_loaded(hass, connection, msg, DATA_CAMERAS) is None:
        return

    unique_id = msg[CONF_UNIQUE_ID]
    owner = object()
    async_upsert_camera(hass, _camera_config(msg), owner)

    @callback
    def unregister() -> None:
        # Leave the entity (TypeDaemon may come back); just mark it unavailable if still ours
        cameras = _cameras(hass) or {}
        camera = cameras.get(unique_id)
        if camera is not None and camera.owner is owner:
            camera.set_owner(None)

    connection.subscriptions[msg[CONF_ID]] = unregister
    connection.send_result(msg[CONF_ID])


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        vol.Required(CONF_TYPE): "typedaemon/camera/update",
        vol.Required(CONF_UNIQUE_ID): cv.string,
        **CAMERA_FIELDS,
    }
)
@callback
def websocket_update_camera(
    hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
) -> None:
    """Update a registered stream camera."""
    camera = (_cameras(hass) or {}).get(msg[CONF_UNIQUE_ID])
    if camera is None:
        connection.send_error(
            msg[CONF_ID], "not_found", f"No camera {msg[CONF_UNIQUE_ID]}"
        )
        return

    config = _camera_config(msg)
    # Device is only applied when the entity is added
    config.pop(CONF_DEVICE, None)
    camera.async_update_config(config)
    connection.send_result(msg[CONF_ID])


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        vol.Required(CONF_TYPE): "typedaemon/camera/remove",
        vol.Required(CONF_UNIQUE_ID): cv.string,
    }
)
@websocket_api.async_response
async def websocket_remove_camera(
    hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
) -> None:
    """Remove a stream camera and its entity registry entry. Succeeds if it doesn't exist."""
    if _require_loaded(hass, connection, msg, DATA_CAMERAS) is None:
        return
    await async_remove_camera(hass, msg[CONF_UNIQUE_ID])
    connection.send_result(msg[CONF_ID])


WEBHOOK_METHODS = ("GET", "HEAD", "POST", "PUT")


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        vol.Required(CONF_TYPE): "typedaemon/webhook/register",
        vol.Required(CONF_WEBHOOK_ID): cv.string,
        vol.Optional(CONF_NAME): cv.string,
        vol.Optional(CONF_ALLOWED_METHODS): vol.All(
            cv.ensure_list,
            [vol.All(vol.Upper, vol.In(WEBHOOK_METHODS))],
            vol.Unique(),
        ),
        vol.Optional(CONF_LOCAL_ONLY, default=False): cv.boolean,
    }
)
@callback
def websocket_register_webhook(
    hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
) -> None:
    """Register an HA webhook and forward its requests to this connection until unsubscribed.

    Each request is sent as an event `{payload, headers, params}`; `payload` is the body parsed as JSON, else the raw text.
    """
    webhooks = _require_loaded(hass, connection, msg, DATA_WEBHOOKS)
    if webhooks is None:
        return

    webhook_id = msg[CONF_WEBHOOK_ID]

    async def handle_webhook(
        hass: HomeAssistant, webhook_id: str, request: Request
    ) -> None:
        body = await request.text()
        try:
            payload = json.loads(body) if body else {}
        except ValueError:
            payload = body

        connection.send_message(
            websocket_api.event_message(
                msg[CONF_ID],
                {
                    "payload": payload,
                    "headers": dict(request.headers),
                    "params": dict(request.query),
                },
            )
        )

    try:
        webhook.async_register(
            hass,
            DOMAIN,
            msg.get(CONF_NAME, webhook_id),
            webhook_id,
            handle_webhook,
            local_only=msg[CONF_LOCAL_ONLY],
            allowed_methods=msg.get(CONF_ALLOWED_METHODS),
        )
    except ValueError as err:
        connection.send_error(msg[CONF_ID], "already_registered", str(err))
        return

    @callback
    def remove_webhook() -> None:
        webhook.async_unregister(hass, webhook_id)
        _LOGGER.info("Webhook removed: %s", webhook_id)

    _LOGGER.info("Webhook registered: %s", webhook_id)
    _bind_to_subscription(connection, msg, webhooks, webhook_id, remove_webhook)
