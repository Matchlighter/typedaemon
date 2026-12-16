"""Helpers for entity bridge tests: drive the typedaemon/entity/* websocket commands as TypeDaemon does."""

from typing import Any

from homeassistant.core import HomeAssistant

DEVICE = {
    "name": "App Device",
    "manufacturer": "TypeDaemon",
    "connections": [["td_app", "app1"]],
    "identifiers": ["td-app1"],
}


async def command(ws, type_: str, **data: Any) -> dict[str, Any]:
    """Send a websocket command; returns HA's reply."""
    await ws.send_json_auto_id({"type": type_, **data})
    return await ws.receive_json()


async def register_entity(ws, domain: str, unique_id: str, ha_properties: dict[str, Any], **extra: Any) -> int:
    """Register a bridge entity; returns the subscription id its service calls arrive on."""
    msg = await command(
        ws,
        "typedaemon/entity/register",
        unique_id=unique_id,
        domain=domain,
        device=extra.pop("device", DEVICE),
        ha_properties=ha_properties,
        **extra,
    )
    assert msg["success"], msg
    return msg["id"]


async def respond(ws, call_id: str, **data: Any) -> None:
    """Answer a forwarded service call (`response=` or `error=`)."""
    msg = await command(ws, "typedaemon/action/response", call_id=call_id, **data)
    assert msg["success"], msg


def call_service(hass: HomeAssistant, domain: str, service: str, entity_id: str, **data: Any):
    """Start a blocking HA service call on the entity; returns its task (it waits for TypeDaemon's answer)."""
    return hass.async_create_task(
        hass.services.async_call(domain, service, {"entity_id": entity_id, **data}, blocking=True)
    )


async def forwarded(hass: HomeAssistant, ws, domain: str, service: str, entity_id: str, **data: Any) -> dict[str, Any]:
    """Call an HA service on the entity, answer TypeDaemon's side with success; returns the forwarded event
    (`{call_id, service, data}`)."""
    call = call_service(hass, domain, service, entity_id, **data)
    event = (await ws.receive_json())["event"]
    await respond(ws, event["call_id"], response=None)
    await call
    return event
