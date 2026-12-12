"""Tests for TypeDaemon webhook registration (typedaemon/webhook/register websocket command)."""

import pytest

from homeassistant.components import webhook
from homeassistant.core import HomeAssistant

DOMAIN = "typedaemon"


@pytest.fixture
async def http(hass: HomeAssistant, setup, hass_client_no_auth):
    return await hass_client_no_auth()


async def register(ws, webhook_id="hook", **extra):
    await ws.send_json_auto_id({"type": "typedaemon/webhook/register", "webhook_id": webhook_id, **extra})
    msg = await ws.receive_json()
    assert msg["success"], msg
    return msg["id"]


def registered(hass: HomeAssistant, webhook_id="hook") -> bool:
    return webhook_id in hass.data.get(webhook.DOMAIN, {})


async def test_json_request_is_forwarded(hass: HomeAssistant, ws, http) -> None:
    sub_id = await register(ws, allowed_methods=["POST"])
    resp = await http.post("/api/webhook/hook?a=1", json={"x": 2}, headers={"X-Test": "yes"})
    assert resp.status == 200

    msg = await ws.receive_json()
    assert msg["id"] == sub_id
    assert msg["type"] == "event"
    event = msg["event"]
    assert event["payload"] == {"x": 2}
    assert event["params"] == {"a": "1"}
    assert event["headers"]["X-Test"] == "yes"


async def test_non_json_body_is_forwarded_as_text(hass: HomeAssistant, ws, http) -> None:
    await register(ws, allowed_methods=["POST"])
    await http.post("/api/webhook/hook", data="plain text")
    assert (await ws.receive_json())["event"]["payload"] == "plain text"


async def test_empty_get_is_forwarded(hass: HomeAssistant, ws, http) -> None:
    await register(ws, allowed_methods=["GET"])
    await http.get("/api/webhook/hook")
    assert (await ws.receive_json())["event"]["payload"] == {}


async def test_disallowed_method_is_not_forwarded(hass: HomeAssistant, ws, http) -> None:
    await register(ws, allowed_methods=["POST"])
    resp = await http.get("/api/webhook/hook")
    assert resp.status == 405  # HA rejects with 405 and doesn't call the handler


async def test_local_only_defaults_off(hass: HomeAssistant, ws) -> None:
    await register(ws)
    assert hass.data[webhook.DOMAIN]["hook"].local_only is False


async def test_local_only_is_passed(hass: HomeAssistant, ws) -> None:
    await register(ws, local_only=True)
    assert hass.data[webhook.DOMAIN]["hook"].local_only is True


async def test_invalid_method_rejected(hass: HomeAssistant, ws) -> None:
    await ws.send_json_auto_id({"type": "typedaemon/webhook/register", "webhook_id": "hook", "allowed_methods": ["DELETE"]})
    msg = await ws.receive_json()
    assert not msg["success"]
    assert msg["error"]["code"] == "invalid_format"


async def test_duplicate_registration_errors(hass: HomeAssistant, ws) -> None:
    await register(ws)
    await ws.send_json_auto_id({"type": "typedaemon/webhook/register", "webhook_id": "hook"})
    msg = await ws.receive_json()
    assert not msg["success"]
    assert msg["error"]["code"] == "already_registered"


async def test_unsubscribe_removes_webhook(hass: HomeAssistant, ws) -> None:
    sub_id = await register(ws)
    await ws.send_json_auto_id({"type": "unsubscribe_events", "subscription": sub_id})
    assert (await ws.receive_json())["success"]
    assert not registered(hass)
    await register(ws)  # can be re-registered
    assert registered(hass)


async def test_connection_close_removes_webhook(hass: HomeAssistant, ws) -> None:
    await register(ws)
    await ws.close()
    await hass.async_block_till_done()
    assert not registered(hass)


async def test_unload_entry_removes_webhooks(hass: HomeAssistant, ws, setup) -> None:
    await register(ws)
    assert await hass.config_entries.async_unload(setup.entry_id)
    await hass.async_block_till_done()
    assert not registered(hass)


async def test_register_requires_admin(hass: HomeAssistant, setup, hass_ws_client, hass_read_only_access_token) -> None:
    client = await hass_ws_client(hass, hass_read_only_access_token)
    await client.send_json_auto_id({"type": "typedaemon/webhook/register", "webhook_id": "hook"})
    msg = await client.receive_json()
    assert not msg["success"]
    assert msg["error"]["code"] == "unauthorized"
