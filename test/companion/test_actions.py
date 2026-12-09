"""Tests for TypeDaemon action registration (typedaemon/action/* websocket commands)."""

import pytest

from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.service import async_get_all_descriptions
from pytest_homeassistant_custom_component.common import MockConfigEntry

DOMAIN = "typedaemon"


@pytest.fixture
async def setup(hass: HomeAssistant):
    entry = MockConfigEntry(domain=DOMAIN)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


@pytest.fixture
async def ws(hass: HomeAssistant, setup, hass_ws_client):
    return await hass_ws_client(hass)


async def register(ws, service="greet", **extra):
    await ws.send_json_auto_id({"type": "typedaemon/action/register", "service": service, **extra})
    msg = await ws.receive_json()
    assert msg["success"], msg
    return msg["id"]


async def respond(ws, call_id, **data):
    await ws.send_json_auto_id({"type": "typedaemon/action/response", "call_id": call_id, **data})
    return await ws.receive_json()


async def test_register_creates_service(hass: HomeAssistant, ws) -> None:
    await register(ws, name="Greet", description="Say hi", fields={"who": {"required": True}})
    assert hass.services.has_service(DOMAIN, "greet")
    desc = (await async_get_all_descriptions(hass))[DOMAIN]["greet"]
    assert desc["name"] == "Greet"
    assert desc["description"] == "Say hi"
    assert "who" in desc["fields"]


async def test_duplicate_registration_errors(hass: HomeAssistant, ws) -> None:
    await register(ws)
    await ws.send_json_auto_id({"type": "typedaemon/action/register", "service": "greet"})
    msg = await ws.receive_json()
    assert not msg["success"]
    assert msg["error"]["code"] == "already_registered"


async def test_invalid_service_slug_rejected(hass: HomeAssistant, ws) -> None:
    await ws.send_json_auto_id({"type": "typedaemon/action/register", "service": "Not A Slug"})
    msg = await ws.receive_json()
    assert not msg["success"]
    assert msg["error"]["code"] == "invalid_format"


async def test_call_is_forwarded_and_response_returned(hass: HomeAssistant, ws) -> None:
    await register(ws)
    call = hass.async_create_task(
        hass.services.async_call(DOMAIN, "greet", {"who": "bob"}, blocking=True, return_response=True)
    )
    event = (await ws.receive_json())["event"]
    assert event["data"] == {"who": "bob"}
    assert event["return_response"] is True
    assert (await respond(ws, event["call_id"], response={"hi": 1}))["success"]
    assert await call == {"hi": 1}


async def test_call_without_response_returns_none(hass: HomeAssistant, ws) -> None:
    await register(ws)
    call = hass.async_create_task(hass.services.async_call(DOMAIN, "greet", {}, blocking=True))
    event = (await ws.receive_json())["event"]
    assert event["return_response"] is False
    assert (await respond(ws, event["call_id"]))["success"]
    assert await call is None


async def test_error_response_raises(hass: HomeAssistant, ws) -> None:
    await register(ws)
    call = hass.async_create_task(hass.services.async_call(DOMAIN, "greet", {}, blocking=True))
    event = (await ws.receive_json())["event"]
    assert (await respond(ws, event["call_id"], error="boom"))["success"]
    with pytest.raises(HomeAssistantError, match="boom"):
        await call


async def test_response_to_unknown_call_errors(hass: HomeAssistant, ws) -> None:
    msg = await respond(ws, "nope")
    assert not msg["success"]
    assert msg["error"]["code"] == "not_found"


async def test_unsubscribe_removes_service(hass: HomeAssistant, ws) -> None:
    sub_id = await register(ws)
    await ws.send_json_auto_id({"type": "unsubscribe_events", "subscription": sub_id})
    assert (await ws.receive_json())["success"]
    assert not hass.services.has_service(DOMAIN, "greet")
    await register(ws)  # can be re-registered
    assert hass.services.has_service(DOMAIN, "greet")


async def test_connection_close_removes_service(hass: HomeAssistant, ws) -> None:
    await register(ws)
    await ws.close()
    await hass.async_block_till_done()
    assert not hass.services.has_service(DOMAIN, "greet")


async def test_unregister_fails_pending_call(hass: HomeAssistant, ws) -> None:
    sub_id = await register(ws)
    call = hass.async_create_task(hass.services.async_call(DOMAIN, "greet", {}, blocking=True))
    await ws.receive_json()  # event
    await ws.send_json_auto_id({"type": "unsubscribe_events", "subscription": sub_id})
    assert (await ws.receive_json())["success"]
    with pytest.raises(HomeAssistantError, match="unregistered"):
        await call


async def test_unload_entry_removes_actions(hass: HomeAssistant, ws, setup) -> None:
    await register(ws)
    assert await hass.config_entries.async_unload(setup.entry_id)
    await hass.async_block_till_done()
    assert not hass.services.has_service(DOMAIN, "greet")


async def test_register_requires_admin(hass: HomeAssistant, setup, hass_ws_client, hass_read_only_access_token) -> None:
    client = await hass_ws_client(hass, hass_read_only_access_token)
    await client.send_json_auto_id({"type": "typedaemon/action/register", "service": "greet"})
    msg = await client.receive_json()
    assert not msg["success"]
    assert msg["error"]["code"] == "unauthorized"
