"""Custom entities through the entity bridge: domains TypeDaemon has no encoding for, services forwarded by name."""

import pytest

from homeassistant.components.lawn_mower import LawnMowerEntityFeature
from homeassistant.const import ATTR_SUPPORTED_FEATURES, STATE_OFF, STATE_ON
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError, ServiceNotSupported
from homeassistant.helpers import entity_registry as er

from bridge import call_service, command, forwarded, register_entity

UID = "td-app1-lawn_mower-mower"
ENTITY_ID = "lawn_mower.app_device_mower"

MOWER = {
    "name": "Mower",
    "activity": "docked",
    "supported_features": ["start_mowing", "dock", "pause"],
}


async def register_mower(hass: HomeAssistant, ws, services=("start_mowing", "dock"), **props) -> int:
    sub_id = await register_entity(ws, "lawn_mower", UID, {**MOWER, **props}, services=list(services))
    await hass.async_block_till_done()
    return sub_id


async def test_unmodelled_domain_is_created_from_raw_properties(hass: HomeAssistant, ws) -> None:
    await register_mower(hass, ws, extra_state_attributes={"battery": 80})
    state = hass.states.get(ENTITY_ID)
    assert state.state == "docked"
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == (
        LawnMowerEntityFeature.START_MOWING | LawnMowerEntityFeature.DOCK | LawnMowerEntityFeature.PAUSE
    )
    assert state.attributes["battery"] == 80
    assert er.async_get(hass).async_get(ENTITY_ID).platform == "typedaemon"


async def test_update_changes_state(hass: HomeAssistant, ws) -> None:
    await register_mower(hass, ws)
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="lawn_mower", ha_properties={**MOWER, "activity": "mowing"}
    )
    assert msg["success"], msg
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).state == "mowing"


@pytest.mark.parametrize("service", ["start_mowing", "dock"])
async def test_listed_services_are_forwarded_by_name(hass: HomeAssistant, ws, service) -> None:
    await register_mower(hass, ws)
    event = await forwarded(hass, ws, "lawn_mower", service, ENTITY_ID)
    assert (event["service"], event["data"]) == (service, {})


async def test_service_arguments_are_passed_raw(hass: HomeAssistant, ws) -> None:
    await register_entity(
        ws,
        "valve",
        "td-app1-valve-tap",
        {"name": "Tap", "reports_position": True, "current_valve_position": 0, "supported_features": ["set_position"]},
        services=["set_valve_position"],
    )
    await hass.async_block_till_done()
    event = await forwarded(hass, ws, "valve", "set_valve_position", "valve.app_device_tap", position=40)
    assert (event["service"], event["data"]) == ("set_valve_position", {"position": 40})


async def test_unlisted_service_falls_back_to_ha(hass: HomeAssistant, ws) -> None:
    # pause is a supported feature but the app doesn't handle it: HA's own (unimplemented) method runs
    await register_mower(hass, ws)
    with pytest.raises(NotImplementedError):
        await call_service(hass, "lawn_mower", "pause", ENTITY_ID)


async def test_ha_refuses_services_of_unsupported_features(hass: HomeAssistant, ws) -> None:
    await register_mower(hass, ws, services=("start_mowing", "dock", "pause"), supported_features=["start_mowing"])
    with pytest.raises(ServiceNotSupported):
        await call_service(hass, "lawn_mower", "pause", ENTITY_ID)


async def test_handler_error_is_raised_to_the_caller(hass: HomeAssistant, ws) -> None:
    await register_mower(hass, ws)
    call = call_service(hass, "lawn_mower", "dock", ENTITY_ID)
    event = (await ws.receive_json())["event"]
    assert (await command(ws, "typedaemon/action/response", call_id=event["call_id"], error="stuck"))["success"]
    with pytest.raises(HomeAssistantError, match="stuck"):
        await call


async def test_custom_entity_of_a_ported_domain_forwards_ha_method_names(hass: HomeAssistant, ws) -> None:
    # A custom switch uses the generic class, not TypeDaemon's switch encoding; unlisted toggle runs HA's default,
    # which calls the listed turn_on
    await register_entity(
        ws, "switch", "td-app1-switch-relay", {"name": "Relay", "is_on": False}, services=["turn_on", "turn_off"]
    )
    await hass.async_block_till_done()
    assert hass.states.get("switch.app_device_relay").state == STATE_OFF
    event = await forwarded(hass, ws, "switch", "toggle", "switch.app_device_relay")
    assert (event["service"], event["data"]) == ("turn_on", {})


async def test_switching_between_custom_and_domain_entity_replaces_it(hass: HomeAssistant, ws) -> None:
    uid, entity_id = "td-app1-switch-relay", "switch.app_device_relay"
    await register_entity(ws, "switch", uid, {"name": "Relay", "is_on": True}, services=[])
    await hass.async_block_till_done()
    await register_entity(ws, "switch", uid, {"name": "Relay", "is_on": True})
    await hass.async_block_till_done()
    assert hass.states.get(entity_id).state == STATE_ON
    event = await forwarded(hass, ws, "switch", "turn_off", entity_id)
    assert event["service"] == "turn_off"
    assert len(er.async_get(hass).entities.get_entries_for_config_entry_id(
        hass.config_entries.async_entries("typedaemon")[0].entry_id
    )) == 1


async def test_unknown_service_is_rejected(hass: HomeAssistant, ws) -> None:
    msg = await command(
        ws, "typedaemon/entity/register", unique_id=UID, domain="lawn_mower", ha_properties=MOWER, services=["fly"]
    )
    assert msg["error"]["code"] == "invalid_format"
    assert "fly" in msg["error"]["message"]
    assert "start_mowing" in msg["error"]["message"]
    assert hass.states.get(ENTITY_ID) is None


async def test_invalid_feature_is_rejected(hass: HomeAssistant, ws) -> None:
    msg = await command(
        ws,
        "typedaemon/entity/register",
        unique_id=UID,
        domain="lawn_mower",
        ha_properties={**MOWER, "supported_features": ["fly"]},
        services=[],
    )
    assert msg["error"]["code"] == "invalid_format"


@pytest.mark.parametrize(
    ("domain", "value", "state"),
    [
        ("date", "2026-12-16", "2026-12-16"),
        ("time", "07:30:00", "07:30:00"),
        ("datetime", "2026-12-16T07:30:00+00:00", "2026-12-16T07:30:00+00:00"),
    ],
)
async def test_date_and_time_values_are_parsed(hass: HomeAssistant, ws, domain, value, state) -> None:
    await register_entity(ws, domain, f"td-app1-{domain}-when", {"name": "When", "native_value": value}, services=["set_value"])
    await hass.async_block_till_done()
    assert hass.states.get(f"{domain}.app_device_when").state == state
    # The entity method's `value` (a date/time object) reaches TypeDaemon as ISO 8601 again
    event = await forwarded(hass, ws, domain, "set_value", f"{domain}.app_device_when", **{domain: value})
    assert (event["service"], event["data"]) == ("set_value", {"value": value})


async def test_invalid_date_value_is_rejected(hass: HomeAssistant, ws) -> None:
    msg = await command(
        ws, "typedaemon/entity/register", unique_id="td-app1-date-when", domain="date",
        ha_properties={"name": "When", "native_value": "not a date"}, services=[],
    )
    assert msg["error"]["code"] == "invalid_format"


@pytest.mark.parametrize("domain", ["not_a_domain", "entity", "todo"])
async def test_unsupported_domain_errors(hass: HomeAssistant, ws, domain) -> None:
    # Not an HA entity platform; a module of the integration that's no platform; no bridge platform
    msg = await command(
        ws, "typedaemon/entity/register", unique_id="x", domain=domain, ha_properties={}, services=[]
    )
    assert msg["error"]["code"] == "unsupported_domain"
    assert domain in msg["error"]["message"]


async def test_domain_without_encoding_needs_custom_entity(hass: HomeAssistant, ws) -> None:
    msg = await command(ws, "typedaemon/entity/register", unique_id=UID, domain="lawn_mower", ha_properties=MOWER)
    assert msg["error"]["code"] == "unsupported_domain"
    assert "custom" in msg["error"]["message"]


async def test_platform_is_unloaded_with_the_entry(hass: HomeAssistant, ws, setup) -> None:
    await register_mower(hass, ws)
    assert await hass.config_entries.async_unload(setup.entry_id)
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).state == "unavailable"
