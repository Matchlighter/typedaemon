"""Tests for which connection may manage a bridge entity, trigger or pending call, and for registration races."""

import asyncio
from unittest.mock import patch

import pytest

from homeassistant.const import STATE_OFF, STATE_ON, STATE_UNAVAILABLE
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er

from bridge import DEVICE, command, register_entity, respond

DOMAIN = "typedaemon"
UID = "td-app1-switch-pump"
ENTITY_ID = "switch.app_device_pump"
TRIGGER = "td-app1-device_automation-press"
EVENT = "td-app1-event-doorbell"
IDENT = {"unique_id": UID, "domain": "switch"}


async def register(ws, owner_key: str | None = None, **props):
    extra = {"owner_key": owner_key} if owner_key else {}
    return await register_entity(ws, "switch", UID, {"name": "Pump", "is_on": False, **props}, **extra)


def turn_on(hass: HomeAssistant):
    return hass.async_create_task(
        hass.services.async_call("switch", "turn_on", {"entity_id": ENTITY_ID}, blocking=True)
    )


@pytest.fixture
async def other(hass: HomeAssistant, setup, hass_ws_client):
    """A second TypeDaemon connection."""
    return await hass_ws_client(hass)


async def test_other_connection_cant_update_remove_or_release_an_owned_entity(
    hass: HomeAssistant, ws, other
) -> None:
    await register(ws)
    await hass.async_block_till_done()

    for type_, extra in (
        ("typedaemon/entity/update", {"ha_properties": {"is_on": True}}),
        ("typedaemon/entity/remove", {}),
        ("typedaemon/entity/release", {"to": "mqtt"}),
    ):
        msg = await command(other, type_, **IDENT, **extra)
        assert msg["error"]["code"] == "unauthorized", (type_, msg)

    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).state == STATE_OFF
    assert er.async_get(hass).async_get(ENTITY_ID) is not None


async def test_other_connection_cant_fire_an_owned_event(hass: HomeAssistant, ws, other) -> None:
    await register_entity(ws, "event", EVENT, {"name": "Doorbell", "event_types": ["ring"]})
    msg = await command(other, "typedaemon/entity/fire", unique_id=EVENT, domain="event", event_type="ring")
    assert msg["error"]["code"] == "unauthorized"


async def test_entity_of_a_disconnected_session_can_be_removed(hass: HomeAssistant, ws, other) -> None:
    # Autoclean in a new TypeDaemon session
    await register(ws)
    await hass.async_block_till_done()
    await ws.close()
    await hass.async_block_till_done()

    assert (await command(other, "typedaemon/entity/remove", **IDENT))["success"]
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID) is None


async def test_same_owner_key_manages_while_its_old_connection_lingers(hass: HomeAssistant, ws, other) -> None:
    # A new session of the same app (autoclean) before HA noticed the old socket died
    await register(ws, owner_key="instance-key")
    await hass.async_block_till_done()

    msg = await command(other, "typedaemon/entity/update", **IDENT, owner_key="instance-key", available=True)
    assert msg["success"], msg
    assert (await command(other, "typedaemon/entity/remove", **IDENT, owner_key="instance-key"))["success"]
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID) is None
    assert er.async_get(hass).async_get(ENTITY_ID) is None


async def test_same_owner_key_manages_a_lingering_trigger(hass: HomeAssistant, ws, other) -> None:
    await register_entity(ws, "device_automation", TRIGGER, {"type": "press"}, owner_key="instance-key")
    ident = {"unique_id": TRIGGER, "domain": "device_automation"}
    assert (await command(other, "typedaemon/entity/remove", **ident, owner_key="instance-key"))["success"]


async def test_other_owner_key_cant_manage_an_owned_entity(hass: HomeAssistant, ws, other) -> None:
    await register(ws, owner_key="instance-key")
    await hass.async_block_till_done()

    for key in ("app2-key", None):
        extra = {"owner_key": key} if key else {}
        msg = await command(other, "typedaemon/entity/remove", **IDENT, **extra)
        assert msg["error"]["code"] == "unauthorized", (key, msg)
    assert hass.states.get(ENTITY_ID).state == STATE_OFF


async def test_owner_key_doesnt_match_a_registration_without_one(hass: HomeAssistant, ws, other) -> None:
    await register(ws)
    msg = await command(other, "typedaemon/entity/remove", **IDENT, owner_key="instance-key")
    assert msg["error"]["code"] == "unauthorized"


async def test_reregistering_takes_over_from_a_lingering_connection(hass: HomeAssistant, ws, other) -> None:
    # TypeDaemon reconnected before HA noticed the old socket died
    await register(ws)
    await register(other, is_on=True)
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).state == STATE_ON

    msg = await command(ws, "typedaemon/entity/update", **IDENT, ha_properties={"is_on": False})
    assert msg["error"]["code"] == "unauthorized"

    # Calls go to the new owner
    call = turn_on(hass)
    event = (await other.receive_json())["event"]
    await respond(other, event["call_id"], response=None)
    await call


async def test_only_the_calling_connection_answers_a_call(hass: HomeAssistant, ws, other) -> None:
    await register(ws)
    await hass.async_block_till_done()

    call = turn_on(hass)
    event = (await ws.receive_json())["event"]
    msg = await command(other, "typedaemon/action/response", call_id=event["call_id"], error="hijacked")
    assert msg["error"]["code"] == "not_found"
    assert not call.done()

    await respond(ws, event["call_id"], response=None)
    await call


async def test_other_connection_cant_manage_an_owned_trigger(hass: HomeAssistant, ws, other) -> None:
    await register_entity(ws, "device_automation", TRIGGER, {"type": "press"})
    ident = {"unique_id": TRIGGER, "domain": "device_automation"}
    for type_, extra in (
        ("typedaemon/entity/update", {"ha_properties": {"type": "hold"}}),
        ("typedaemon/entity/fire", {}),
        ("typedaemon/entity/remove", {}),
    ):
        msg = await command(other, type_, **ident, **extra)
        assert msg["error"]["code"] == "unauthorized", (type_, msg)

    # Kept after its connection closes, then anyone may manage it (autoclean)
    await ws.close()
    await hass.async_block_till_done()
    assert (await command(other, "typedaemon/entity/fire", **ident))["success"]
    assert (await command(other, "typedaemon/entity/remove", **ident))["success"]


async def test_connection_closing_while_registering_leaves_entity_unavailable(hass: HomeAssistant, ws) -> None:
    proceed = asyncio.Event()

    async def slow_adopt(*args):
        await proceed.wait()

    with patch("custom_components.typedaemon.entity.async_adopt_mqtt_entity", slow_adopt):
        await ws.send_json_auto_id(
            {"type": "typedaemon/entity/register", **IDENT, "device": DEVICE, "ha_properties": {"name": "Pump", "is_on": True}}
        )
        await hass.async_block_till_done(wait_background_tasks=False)
        await ws.close()
        await hass.async_block_till_done(wait_background_tasks=False)
        proceed.set()
        await hass.async_block_till_done()

    assert hass.states.get(ENTITY_ID).state == STATE_UNAVAILABLE


async def test_concurrent_registrations_of_one_entity_create_it_once(hass: HomeAssistant, ws, other) -> None:
    async def slow_adopt(*args):
        for _ in range(5):
            await asyncio.sleep(0)

    with patch("custom_components.typedaemon.entity.async_adopt_mqtt_entity", slow_adopt):
        for conn, on in ((ws, False), (other, True)):
            await conn.send_json_auto_id(
                {"type": "typedaemon/entity/register", **IDENT, "device": DEVICE, "ha_properties": {"name": "Pump", "is_on": on}}
            )
        assert (await ws.receive_json())["success"]
        assert (await other.receive_json())["success"]
        await hass.async_block_till_done()

    assert [e.entity_id for e in er.async_get(hass).entities.values() if e.platform == DOMAIN] == [ENTITY_ID]
    assert hass.states.get(ENTITY_ID).state == STATE_ON


async def test_unanswered_call_times_out(hass: HomeAssistant, ws) -> None:
    await register(ws)
    await hass.async_block_till_done()

    with patch("custom_components.typedaemon.entity.ENTITY_CALL_TIMEOUT", 0.01):
        call = turn_on(hass)
        await ws.receive_json()
        with pytest.raises(HomeAssistantError, match="didn't respond"):
            await call


async def test_commands_after_unload_fail_cleanly(hass: HomeAssistant, ws, setup) -> None:
    await register(ws)
    await hass.async_block_till_done()
    assert await hass.config_entries.async_unload(setup.entry_id)

    for type_, extra in (
        ("typedaemon/entity/update", {**IDENT, "available": True}),
        ("typedaemon/entity/update", {"unique_id": TRIGGER, "domain": "device_automation", "ha_properties": {"type": "x"}}),
        ("typedaemon/action/response", {"call_id": "x", "response": None}),
    ):
        msg = await command(ws, type_, **extra)
        assert msg["error"]["code"] == "not_loaded", (type_, msg)


async def test_failed_unload_keeps_the_integration(hass: HomeAssistant, ws, setup) -> None:
    await register(ws)
    await hass.async_block_till_done()

    with patch.object(hass.config_entries, "async_unload_platforms", return_value=False):
        from custom_components.typedaemon import async_unload_entry

        assert not await async_unload_entry(hass, setup)
    assert DOMAIN in hass.data
    assert (await command(ws, "typedaemon/entity/update", **IDENT, available=True))["success"]
