"""Tests for the generic entity bridge (typedaemon/entity/* websocket commands), through switch."""

import pytest

from homeassistant.const import ATTR_ICON, STATE_OFF, STATE_ON, STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr, entity_registry as er

DOMAIN = "typedaemon"
UID = "td-app1-switch-pump"
ENTITY_ID = "switch.app_device_pump"
DEVICE = {
    "name": "App Device",
    "manufacturer": "TypeDaemon",
    "connections": [["td_app", "app1"]],
    "identifiers": ["td-app1"],
}


async def command(ws, type_, **data):
    await ws.send_json_auto_id({"type": type_, **data})
    return await ws.receive_json()


async def register(ws, domain="switch", unique_id=UID, device=DEVICE, **extra):
    props = {"name": "Pump", "is_on": False, **extra.pop("ha_properties", {})}
    msg = await command(
        ws,
        "typedaemon/entity/register",
        unique_id=unique_id,
        domain=domain,
        device=device,
        ha_properties=props,
        **extra,
    )
    assert msg["success"], msg
    return msg["id"]


async def update(ws, **data):
    msg = await command(ws, "typedaemon/entity/update", unique_id=UID, domain="switch", **data)
    assert msg["success"], msg


def turn(hass: HomeAssistant, service: str, entity_id=ENTITY_ID):
    return hass.async_create_task(
        hass.services.async_call("switch", service, {"entity_id": entity_id}, blocking=True)
    )


async def respond(ws, call_id, **data):
    msg = await command(ws, "typedaemon/action/response", call_id=call_id, **data)
    assert msg["success"], msg


async def test_register_creates_entity_from_ha_properties(hass: HomeAssistant, ws) -> None:
    await register(
        ws,
        ha_properties={
            "is_on": True,
            "icon": "mdi:pump",
            "device_class": "outlet",
            "entity_category": "config",
            "extra_state_attributes": {"watts": 12},
        },
    )
    await hass.async_block_till_done()

    state = hass.states.get(ENTITY_ID)
    assert state.state == STATE_ON
    assert state.attributes[ATTR_ICON] == "mdi:pump"
    assert state.attributes["device_class"] == "outlet"
    assert state.attributes["watts"] == 12
    entry = er.async_get(hass).async_get(ENTITY_ID)
    assert entry.platform == DOMAIN
    assert entry.unique_id == UID
    assert entry.entity_category == "config"

    config_entry_id = hass.config_entries.async_entries(DOMAIN)[0].entry_id
    device = dr.async_get(hass).async_get_device_by_connection(("td_app", "app1"), config_entry_id)
    assert entry.device_id == device.id


async def test_default_entity_id_names_new_entities(hass: HomeAssistant, ws) -> None:
    await register(ws, default_entity_id="switch.pool_pump")
    await hass.async_block_till_done()
    assert hass.states.get("switch.pool_pump") is not None


async def test_update_replaces_the_property_snapshot(hass: HomeAssistant, ws) -> None:
    await register(ws, ha_properties={"icon": "mdi:pump"})
    await hass.async_block_till_done()

    await update(ws, ha_properties={"name": "Pump", "is_on": True})
    await hass.async_block_till_done()

    state = hass.states.get(ENTITY_ID)
    assert state.state == STATE_ON
    assert ATTR_ICON not in state.attributes  # Dropped from the snapshot


async def test_unknown_state_is_null(hass: HomeAssistant, ws) -> None:
    await register(ws, ha_properties={"is_on": None})
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).state == STATE_UNKNOWN


async def test_service_calls_are_forwarded_to_typedaemon(hass: HomeAssistant, ws) -> None:
    sub_id = await register(ws)
    await hass.async_block_till_done()

    call = turn(hass, "turn_on")
    msg = await ws.receive_json()
    assert msg["id"] == sub_id
    event = msg["event"]
    assert event["service"] == "turn_on"
    assert event["data"] == {}
    assert not call.done()  # Waits for TypeDaemon

    await respond(ws, event["call_id"], response=None)
    await call


async def test_toggle_maps_to_turn_on_off(hass: HomeAssistant, ws) -> None:
    await register(ws, ha_properties={"is_on": True})
    await hass.async_block_till_done()

    call = turn(hass, "toggle")
    event = (await ws.receive_json())["event"]
    assert event["service"] == "turn_off"
    await respond(ws, event["call_id"])
    await call


async def test_handler_error_is_raised_to_the_caller(hass: HomeAssistant, ws) -> None:
    await register(ws)
    await hass.async_block_till_done()

    call = turn(hass, "turn_on")
    event = (await ws.receive_json())["event"]
    await respond(ws, event["call_id"], error="Pump is jammed")
    with pytest.raises(HomeAssistantError, match="Pump is jammed"):
        await call


async def test_unsubscribe_marks_unavailable_until_reregistered(hass: HomeAssistant, ws) -> None:
    sub_id = await register(ws)
    await hass.async_block_till_done()

    assert (await command(ws, "unsubscribe_events", subscription=sub_id))["success"]
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).state == STATE_UNAVAILABLE

    # Re-registering (eg after a reconnect) takes the entity over with the current config
    await register(ws, ha_properties={"is_on": True})
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).state == STATE_ON
    assert len(er.async_entries_for_config_entry(er.async_get(hass), hass.config_entries.async_entries(DOMAIN)[0].entry_id)) == 1


async def test_superseded_registration_ending_keeps_entity_available(hass: HomeAssistant, ws) -> None:
    first = await register(ws)
    await register(ws, ha_properties={"is_on": True})
    await command(ws, "unsubscribe_events", subscription=first)
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).state == STATE_ON


async def test_disconnect_marks_unavailable_and_fails_pending_calls(hass: HomeAssistant, ws) -> None:
    await register(ws)
    await hass.async_block_till_done()

    call = turn(hass, "turn_on")
    await ws.receive_json()
    await ws.close()
    await hass.async_block_till_done()

    assert hass.states.get(ENTITY_ID).state == STATE_UNAVAILABLE
    with pytest.raises(HomeAssistantError, match="TypeDaemon"):
        await call


async def test_typedaemon_can_mark_unavailable(hass: HomeAssistant, ws) -> None:
    await register(ws, available=False)
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).state == STATE_UNAVAILABLE

    await update(ws, available=True)
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).state == STATE_OFF


async def test_update_unknown_entity_errors(hass: HomeAssistant, ws) -> None:
    msg = await command(ws, "typedaemon/entity/update", unique_id="nope", domain="switch", available=True)
    assert msg["error"]["code"] == "not_found"


async def test_remove_deletes_entity_and_registry_entry(hass: HomeAssistant, ws) -> None:
    await register(ws)
    await hass.async_block_till_done()

    assert (await command(ws, "typedaemon/entity/remove", unique_id=UID, domain="switch"))["success"]
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID) is None
    assert er.async_get(hass).async_get(ENTITY_ID) is None

    # The registration ending later is harmless
    await ws.close()
    await hass.async_block_till_done()


async def test_remove_works_for_entities_not_registered_since_startup(hass: HomeAssistant, ws) -> None:
    # Eg autoclean of an entity left over from before HA restarted
    entry = er.async_get(hass).async_get_or_create("switch", DOMAIN, "td-app1-switch-old")
    assert (await command(ws, "typedaemon/entity/remove", unique_id="td-app1-switch-old", domain="switch"))["success"]
    assert er.async_get(hass).async_get(entry.entity_id) is None


async def test_remove_unknown_entity_succeeds(hass: HomeAssistant, ws) -> None:
    assert (await command(ws, "typedaemon/entity/remove", unique_id="nope", domain="switch"))["success"]


async def test_unsupported_domain_errors(hass: HomeAssistant, ws) -> None:
    msg = await command(
        ws, "typedaemon/entity/register", unique_id="x", domain="lawn_mower", ha_properties={}
    )
    assert not msg["success"]
    assert msg["error"]["code"] == "unsupported_domain"
    assert "lawn_mower" in msg["error"]["message"]


@pytest.mark.parametrize("prop", ["unique_id", "available", "device_info", "should_poll", "Not An Identifier"])
async def test_reserved_or_invalid_properties_rejected(hass: HomeAssistant, ws, prop) -> None:
    msg = await command(
        ws, "typedaemon/entity/register", unique_id=UID, domain="switch", ha_properties={prop: 1}
    )
    assert msg["error"]["code"] == "invalid_format"


async def test_invalid_enum_property_rejected(hass: HomeAssistant, ws) -> None:
    msg = await command(
        ws, "typedaemon/entity/register", unique_id=UID, domain="switch", ha_properties={"entity_category": "bogus"}
    )
    assert msg["error"]["code"] == "invalid_format"
    assert hass.states.get(ENTITY_ID) is None


async def test_requires_admin(hass: HomeAssistant, ws, hass_admin_user) -> None:
    hass_admin_user.groups = []
    for type_, extra in (
        ("typedaemon/entity/register", {"ha_properties": {}}),
        ("typedaemon/entity/update", {}),
        ("typedaemon/entity/remove", {}),
    ):
        msg = await command(ws, type_, unique_id=UID, domain="switch", **extra)
        assert msg["error"]["code"] == "unauthorized"


async def test_unload_entry(hass: HomeAssistant, ws, setup) -> None:
    await register(ws)
    await hass.async_block_till_done()
    assert await hass.config_entries.async_unload(setup.entry_id)
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).state == STATE_UNAVAILABLE
