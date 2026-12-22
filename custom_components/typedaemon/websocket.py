"""Websocket API for TypeDaemon."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
import json
import logging
from typing import Any

from aiohttp.web import Request

from homeassistant.components import tag, webhook, websocket_api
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
from homeassistant.loader import async_get_integration

from .backend_switch import MQTT_DOMAIN, NoTargetPlatform, async_release_entity
from .calls import CallForwarder, pending_call
from .compat import vol
from .const import (
    CONF_ALLOWED_METHODS,
    CONF_AVAILABLE,
    CONF_CALL_ID,
    CONF_DEFAULT_ENTITY_ID,
    CONF_DEVICE,
    CONF_DOMAIN,
    CONF_ERROR,
    CONF_FIELDS,
    CONF_HA_PROPERTIES,
    CONF_LOCAL_ONLY,
    CONF_OWNER_KEY,
    CONF_RESPONSE,
    CONF_SERVICE,
    CONF_SERVICES,
    CONF_UNIQUE_ID,
    CONF_WEBHOOK_ID,
    DATA_ENTITIES,
    DATA_ENTRY,
    DATA_ENTITY_LOCKS,
    DATA_PENDING_CALLS,
    DATA_SERVICES,
    DATA_WEBHOOKS,
    DOMAIN,
    MIN_PROTOCOL_VERSION,
    PROTOCOL_VERSION,
)
from .device_trigger import (
    DEVICE_TRIGGER_DOMAIN,
    async_fire_trigger,
    async_remove_trigger,
    async_update_trigger,
    async_upsert_trigger,
    get_trigger,
)
from .entity import (
    IDENTIFIER,
    InvalidProperties,
    InvalidServices,
    Registration,
    UnsupportedDomain,
    async_ensure_device,
    async_resolve_parent_device,
    async_remove_entity,
    async_update_entity,
    async_upsert_entity,
    get_entity,
    managed_by,
    valid_property_name,
)

_LOGGER = logging.getLogger(__name__)


@callback
def register_websocket_handlers(hass: HomeAssistant) -> None:
    """Register the websocket handlers."""
    websocket_api.async_register_command(hass, websocket_info)
    websocket_api.async_register_command(hass, websocket_register_action)
    websocket_api.async_register_command(hass, websocket_action_response)
    websocket_api.async_register_command(hass, websocket_register_webhook)
    websocket_api.async_register_command(hass, websocket_register_entity)
    websocket_api.async_register_command(hass, websocket_update_entity)
    websocket_api.async_register_command(hass, websocket_remove_entity)
    websocket_api.async_register_command(hass, websocket_release_entity)
    websocket_api.async_register_command(hass, websocket_fire_entity)
    websocket_api.async_register_command(hass, websocket_scan_tag)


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


@websocket_api.require_admin
@websocket_api.websocket_command({vol.Required(CONF_TYPE): "typedaemon/info"})
@websocket_api.async_response
async def websocket_info(
    hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
) -> None:
    """What this integration speaks, so TypeDaemon can tell whether either side needs updating.

    `protocol` is the websocket protocol it speaks and `min_protocol` the oldest TypeDaemon protocol it still serves
    (see const.py); `version` is its release, for display only. Answers whether or not the integration is set up.
    """
    integration = await async_get_integration(hass, DOMAIN)
    connection.send_result(
        msg[CONF_ID],
        {
            "protocol": PROTOCOL_VERSION,
            "min_protocol": MIN_PROTOCOL_VERSION,
            "version": str(integration.version) if integration.version else None,
            "loaded": _domain_data(hass, DATA_ENTRY) is not None,
        },
    )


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
    if hass.services.has_service(DOMAIN, service):
        connection.send_error(
            msg[CONF_ID],
            "already_registered",
            f"Action {DOMAIN}.{service} is already registered",
        )
        return

    forwarder = CallForwarder(hass, connection, msg[CONF_ID])

    async def handle_call(call: ServiceCall) -> ServiceResponse:
        response = await forwarder.async_call(
            {
                "data": dict(call.data),
                "context": call.context.as_dict(),
                "return_response": call.return_response,
            }
        )
        if not call.return_response:
            return None
        if response is not None and not isinstance(response, dict):
            raise HomeAssistantError(f"{DOMAIN}.{service} responded with {type(response).__name__}, not an object")
        return response or {}

    @callback
    def remove_action() -> None:
        hass.services.async_remove(DOMAIN, service)
        forwarder.fail_pending(f"TypeDaemon unregistered {DOMAIN}.{service} before responding")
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
        # An action's response is an object; an entity method's result (eg a calendar's events) any JSON
        vol.Optional(CONF_RESPONSE): vol.Any(dict, list, str, int, float, bool, None),
        vol.Optional(CONF_ERROR): cv.string,
    }
)
@callback
def websocket_action_response(
    hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
) -> None:
    """Complete a pending call sent on this connection (an action's or an entity's)."""
    if _require_loaded(hass, connection, msg, DATA_PENDING_CALLS) is None:
        return
    future = pending_call(hass, connection, msg[CONF_CALL_ID])
    if future is None:
        connection.send_error(
            msg[CONF_ID], "not_found", f"No pending call {msg[CONF_CALL_ID]}"
        )
        return

    if CONF_ERROR in msg:
        future.set_exception(HomeAssistantError(msg[CONF_ERROR]))
    else:
        future.set_result(msg.get(CONF_RESPONSE))

    connection.send_result(msg[CONF_ID])


def _message_config(msg: dict[str, Any]) -> dict[str, Any]:
    """The message without its websocket envelope (`id`, `type`) and the sender's `owner_key`."""
    return {k: v for k, v in msg.items() if k not in (CONF_ID, CONF_TYPE, CONF_OWNER_KEY)}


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


def _property_name(value: Any) -> str:
    if not isinstance(value, str) or not valid_property_name(value):
        raise vol.Invalid(f"'{value}' is not a property TypeDaemon may set")
    return value


# HA entity properties (`name`, `is_on`, ...) applied as the entity's `_attr_<property>`. Values are converted to the
# types HA wants (enums, ...) by the domain's entity class (`TypeDaemonEntity.coerce_properties`).
HA_PROPERTIES = vol.Schema({_property_name: object})

ENTITY_IDENT = {
    vol.Required(CONF_UNIQUE_ID): cv.string,
    vol.Required(CONF_DOMAIN): cv.string,
    # The TypeDaemon instance's key, the same in each of its sessions (see `managed_by`)
    vol.Optional(CONF_OWNER_KEY): vol.All(cv.string, vol.Length(min=1)),
}


@dataclass(frozen=True)
class _Kind:
    """What the `typedaemon/entity/*` commands register under a `domain`: an entity, or a device trigger."""

    # The registration owning it (None while TypeDaemon is disconnected or if it doesn't exist): (hass, domain, unique_id)
    owner: Callable[[HomeAssistant, str, str], Registration | None]
    # Create or take over: (hass, domain, config, owner). Raises InvalidProperties, InvalidServices, UnsupportedDomain
    upsert: Callable[[HomeAssistant, str, dict[str, Any], Registration], Awaitable[Any]]
    # (hass, domain, unique_id, changes: ha_properties?/available?) -> whether it exists. Raises InvalidProperties
    update: Callable[[HomeAssistant, str, str, dict[str, Any]], bool]
    # (hass, domain, unique_id); succeeds if it doesn't exist
    remove: Callable[[HomeAssistant, str, str], Awaitable[None]]


def _entity_owner(hass: HomeAssistant, domain: str, unique_id: str) -> Registration | None:
    entity = get_entity(hass, domain, unique_id)
    return entity.owner if entity is not None else None


def _trigger_owner(hass: HomeAssistant, domain: str, unique_id: str) -> Registration | None:
    trigger = get_trigger(hass, unique_id)
    return trigger.owner if trigger is not None else None


async def _async_upsert_trigger(hass: HomeAssistant, domain: str, config: dict[str, Any], owner: Registration) -> None:
    async_upsert_trigger(hass, config, owner)


def _update_trigger(hass: HomeAssistant, domain: str, unique_id: str, changes: dict[str, Any]) -> bool:
    # No availability: a trigger isn't an entity
    if CONF_HA_PROPERTIES not in changes:
        return get_trigger(hass, unique_id) is not None
    return async_update_trigger(hass, unique_id, changes[CONF_HA_PROPERTIES])


async def _async_remove_trigger(hass: HomeAssistant, domain: str, unique_id: str) -> None:
    async_remove_trigger(hass, unique_id)


_ENTITY = _Kind(_entity_owner, async_upsert_entity, async_update_entity, async_remove_entity)
# A device trigger isn't an entity: HA lists it among the triggers of the app's device. Kept when its registration
# ends, so automations using it stay editable, until TypeDaemon removes it (autoclean)
_KINDS = {
    DEVICE_TRIGGER_DOMAIN: _Kind(_trigger_owner, _async_upsert_trigger, _update_trigger, _async_remove_trigger),
}


def _kind(domain: str) -> _Kind:
    return _KINDS.get(domain, _ENTITY)


def _require_manager(hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]) -> bool:
    """Whether `connection` may manage the entity or trigger `msg` names (see `managed_by`); replies `unauthorized` if
    not. Also replies `not_loaded` (False) if the integration isn't loaded."""
    if _require_loaded(hass, connection, msg, DATA_ENTITIES) is None:
        return False
    domain, unique_id = msg[CONF_DOMAIN], msg[CONF_UNIQUE_ID]
    if managed_by(_kind(domain).owner(hass, domain, unique_id), connection, msg.get(CONF_OWNER_KEY)):
        return True
    connection.send_error(
        msg[CONF_ID],
        websocket_api.ERR_UNAUTHORIZED,
        f"{domain} {unique_id} is registered by another TypeDaemon connection",
    )
    return False


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        vol.Required(CONF_TYPE): "typedaemon/entity/register",
        **ENTITY_IDENT,
        vol.Required(CONF_HA_PROPERTIES): HA_PROPERTIES,
        vol.Optional(CONF_DEVICE): vol.Any(dict, None),
        vol.Optional(CONF_DEFAULT_ENTITY_ID): cv.entity_id,
        vol.Optional(CONF_AVAILABLE, default=True): cv.boolean,
        # Custom entity: HA entity services (method names without `async_`) TypeDaemon handles (see entity.py)
        vol.Optional(CONF_SERVICES): [vol.Match(IDENTIFIER)],
    }
)
@websocket_api.async_response
async def websocket_register_entity(
    hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
) -> None:
    """Create or take over a bridge entity (or a device trigger, domain `device_automation`). The entity is available
    while this subscription is open.

    HA's service calls on the entity are sent as `{call_id, service, data}` events, answered with
    `typedaemon/action/response`. Re-registering an existing entity (eg after a reconnect) replaces its properties
    and moves ownership to the new registration, also from another connection. `owner_key` lets the instance's later
    sessions manage (eg autoclean) what this registers while this connection lingers (see `managed_by`).

    The domain's platform is set up first if needed; `unsupported_domain` when it can't be.
    """
    if _require_loaded(hass, connection, msg, DATA_ENTITIES) is None:
        return

    owner = Registration(connection, CallForwarder(hass, connection, msg[CONF_ID]), msg.get(CONF_OWNER_KEY))
    # Before awaiting: the connection may close meanwhile
    connection.subscriptions[msg[CONF_ID]] = owner.end
    config = _message_config(msg)
    try:
        # Parents first: HA links a new entity's device to its parent only if that exists
        config[CONF_DEVICE] = async_resolve_parent_device(hass, config.get(CONF_DEVICE))
        await _kind(msg[CONF_DOMAIN]).upsert(hass, msg[CONF_DOMAIN], config, owner)
        # HA applies an entity's device only when it adds the entity: update it for one taken over (eg its kind changed)
        async_ensure_device(hass, config.get(CONF_DEVICE))
    except (UnsupportedDomain, InvalidProperties, InvalidServices) as err:
        connection.subscriptions.pop(msg[CONF_ID], None)
        owner.end()
        code = "unsupported_domain" if isinstance(err, UnsupportedDomain) else websocket_api.ERR_INVALID_FORMAT
        connection.send_error(msg[CONF_ID], code, str(err))
        return
    connection.send_result(msg[CONF_ID])


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        vol.Required(CONF_TYPE): "typedaemon/entity/update",
        **ENTITY_IDENT,
        vol.Optional(CONF_HA_PROPERTIES): HA_PROPERTIES,
        vol.Optional(CONF_AVAILABLE): cv.boolean,
    }
)
@callback
def websocket_update_entity(
    hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
) -> None:
    """Replace a bridge entity's property snapshot and/or set TypeDaemon's availability flag."""
    if not _require_manager(hass, connection, msg):
        return
    domain, unique_id = msg[CONF_DOMAIN], msg[CONF_UNIQUE_ID]
    try:
        found = _kind(domain).update(hass, domain, unique_id, _message_config(msg))
    except InvalidProperties as err:
        connection.send_error(msg[CONF_ID], websocket_api.ERR_INVALID_FORMAT, str(err))
        return
    if not found:
        connection.send_error(msg[CONF_ID], websocket_api.ERR_NOT_FOUND, f"No {domain} {unique_id}")
        return
    connection.send_result(msg[CONF_ID])


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        vol.Required(CONF_TYPE): "typedaemon/entity/remove",
        **ENTITY_IDENT,
    }
)
@websocket_api.async_response
async def websocket_remove_entity(
    hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
) -> None:
    """Remove a bridge entity and its entity registry entry (or a device trigger). Succeeds if it doesn't exist."""
    if not _require_manager(hass, connection, msg):
        return
    await _kind(msg[CONF_DOMAIN]).remove(hass, msg[CONF_DOMAIN], msg[CONF_UNIQUE_ID])
    connection.send_result(msg[CONF_ID])


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        vol.Required(CONF_TYPE): "typedaemon/entity/release",
        **ENTITY_IDENT,
        vol.Required("to"): vol.In([MQTT_DOMAIN]),
    }
)
@websocket_api.async_response
async def websocket_release_entity(
    hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
) -> None:
    """Hand a bridge entity's registry entry (entity_id, customizations) over to the platform TypeDaemon creates it with
    next (`to`: the app switched it to the MQTT backend). Succeeds if there's nothing to hand over; `not_found` if the
    platform isn't set up. See backend_switch.py."""
    if not _require_manager(hass, connection, msg):
        return
    domain, unique_id = msg[CONF_DOMAIN], msg[CONF_UNIQUE_ID]
    try:
        async with hass.data[DOMAIN][DATA_ENTITY_LOCKS].hold((domain, unique_id)):
            await async_release_entity(hass, domain, unique_id, msg["to"])
    except NoTargetPlatform as err:
        connection.send_error(msg[CONF_ID], websocket_api.ERR_NOT_FOUND, str(err))
        return
    connection.send_result(msg[CONF_ID])


def _fire_entity(hass: HomeAssistant, unique_id: str, msg: dict[str, Any]) -> bool:
    """Fire the bridge entity (see `TypeDaemonEntity.async_fire`); False if there's none or it isn't fired so."""
    entity = get_entity(hass, msg[CONF_DOMAIN], unique_id)
    return entity is not None and entity.async_fire(msg)


# What `typedaemon/entity/fire` does per domain: (hass, unique_id, msg) -> whether it exists. Entities handle it
# themselves (`_fire_entity`); a device trigger isn't one: run the automations attached to it
_FIRE: dict[str, Callable[[HomeAssistant, str, dict[str, Any]], bool]] = {
    DEVICE_TRIGGER_DOMAIN: lambda hass, unique_id, msg: async_fire_trigger(hass, unique_id),
}


def strict_int(value: Any) -> int:
    """`value` if it is an int, but not a bool (which `int` alone takes: bools are ints in Python)."""
    if type(value) is not int:
        raise vol.Invalid(f"expected an integer, got {value!r}")
    return value


# A received infrared signal (see infrared.py)
SIGNAL = vol.Schema(
    {
        vol.Required("timings"): vol.All([strict_int], vol.Length(min=1)),
        vol.Optional("modulation"): vol.Any(None, vol.All(strict_int, vol.Range(min=1))),
    }
)


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        vol.Required(CONF_TYPE): "typedaemon/entity/fire",
        **ENTITY_IDENT,
        # For event entities
        vol.Optional("event_type"): cv.string,
        vol.Optional("event_attributes"): dict,
        # For infrared receivers
        vol.Optional("signal"): SIGNAL,
        # For weather entities
        vol.Optional("forecast_types"): [vol.In(["daily", "hourly", "twice_daily"])],
    }
)
@callback
def websocket_fire_entity(
    hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
) -> None:
    """Fire a device trigger (domain `device_automation`: run the automations attached to it), an event entity (record
    the event given as `event_type`/`event_attributes`), an infrared receiver (report the received `signal`) or a weather
    entity (push the forecasts of `forecast_types`, all if left out, to HA's forecast subscribers)."""
    if not _require_manager(hass, connection, msg):
        return
    unique_id = msg[CONF_UNIQUE_ID]
    fire = _FIRE.get(msg[CONF_DOMAIN], _fire_entity)
    try:
        fired = fire(hass, unique_id, msg)
    except HomeAssistantError as err:
        connection.send_error(msg[CONF_ID], websocket_api.ERR_HOME_ASSISTANT_ERROR, str(err))
        return
    if not fired:
        connection.send_error(msg[CONF_ID], websocket_api.ERR_NOT_FOUND, f"No trigger or entity {unique_id} this fires")
        return
    connection.send_result(msg[CONF_ID])


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        vol.Required(CONF_TYPE): "typedaemon/tag/scan",
        vol.Required("tag_id"): cv.string,
        vol.Optional(CONF_DEVICE): dict,
    }
)
@websocket_api.async_response
async def websocket_scan_tag(
    hass: HomeAssistant, connection: ActiveConnection, msg: dict[str, Any]
) -> None:
    """Report a tag scan to HA's tag component (it fires `tag_scanned` and keeps the tag's last scan), by the app's device."""
    if _require_loaded(hass, connection, msg, DATA_ENTITIES) is None:
        return
    try:
        device = async_ensure_device(hass, msg.get(CONF_DEVICE))
    except InvalidProperties as err:
        connection.send_error(msg[CONF_ID], websocket_api.ERR_INVALID_FORMAT, str(err))
        return
    device_id = device.id if device else None
    try:
        await tag.async_scan_tag(hass, msg["tag_id"], device_id, connection.context(msg))
    except HomeAssistantError as err:
        connection.send_error(msg[CONF_ID], websocket_api.ERR_HOME_ASSISTANT_ERROR, str(err))
        return
    connection.send_result(msg[CONF_ID])
