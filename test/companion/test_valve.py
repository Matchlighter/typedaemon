"""Valves through the entity bridge: HA properties in, HA's valve services forwarded to TypeDaemon."""

import pytest

from homeassistant.components.valve import ValveDeviceClass, ValveEntityFeature, ValveState
from homeassistant.const import ATTR_SUPPORTED_FEATURES
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError

from bridge import call_service, command, forwarded, register_entity

UID = "td-app1-valve-tap"
ENTITY_ID = "valve.app_device_tap"

FULL = {
    "name": "Tap",
    "device_class": "water",
    "reports_position": True,
    "is_closed": False,
    "is_opening": False,
    "is_closing": False,
    "supported_features": ["open", "close", "stop", "set_position"],
    "current_valve_position": 40,
}
ALL_FEATURES = ValveEntityFeature.OPEN | ValveEntityFeature.CLOSE | ValveEntityFeature.STOP | ValveEntityFeature.SET_POSITION
BINARY = {**FULL, "reports_position": False, "supported_features": ["open", "close", "stop"]}
BINARY.pop("current_valve_position")


async def register(hass: HomeAssistant, ws, base=FULL, **props) -> int:
    sub_id = await register_entity(ws, "valve", UID, {**base, **props})
    await hass.async_block_till_done()
    return sub_id


async def test_properties(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    state = hass.states.get(ENTITY_ID)
    assert state.state == ValveState.OPEN
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == ALL_FEATURES
    assert state.attributes["device_class"] == ValveDeviceClass.WATER
    assert state.attributes["current_position"] == 40


@pytest.mark.parametrize(
    ("props", "expected"),
    [
        ({"is_closed": True, "current_valve_position": 0}, ValveState.CLOSED),
        ({"is_opening": True}, ValveState.OPENING),
        ({"is_closing": True}, ValveState.CLOSING),
    ],
)
async def test_state(hass: HomeAssistant, ws, props, expected) -> None:
    await register(hass, ws, **props)
    assert hass.states.get(ENTITY_ID).state == expected


async def test_binary_valve_state(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, BINARY, is_closed=True)
    assert hass.states.get(ENTITY_ID).state == ValveState.CLOSED


@pytest.mark.parametrize(
    ("service", "data", "forwarded_as"),
    [
        # HA turns open/close into a position when the valve supports one
        ("open_valve", {}, ("set_position", {"position": 100})),
        ("close_valve", {}, ("set_position", {"position": 0})),
        ("stop_valve", {}, ("stop", {})),
        ("set_valve_position", {"position": 25}, ("set_position", {"position": 25})),
    ],
)
async def test_services_are_forwarded(hass: HomeAssistant, ws, service, data, forwarded_as) -> None:
    await register(hass, ws)
    event = await forwarded(hass, ws, "valve", service, ENTITY_ID, **data)
    assert (event["service"], event["data"]) == forwarded_as


@pytest.mark.parametrize(("service", "name"), [("open_valve", "open"), ("close_valve", "close")])
async def test_binary_valve_open_close_are_forwarded(hass: HomeAssistant, ws, service, name) -> None:
    await register(hass, ws, BINARY)
    event = await forwarded(hass, ws, "valve", service, ENTITY_ID)
    assert (event["service"], event["data"]) == (name, {})


async def test_unsupported_feature_is_refused_by_ha(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, BINARY)
    with pytest.raises(HomeAssistantError):
        await call_service(hass, "valve", "set_valve_position", ENTITY_ID, position=30)


async def test_update(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="valve",
        ha_properties={**FULL, "is_closed": True, "current_valve_position": 0, "supported_features": ["open", "close"]},
    )
    assert msg["success"], msg
    await hass.async_block_till_done()
    state = hass.states.get(ENTITY_ID)
    assert state.state == ValveState.CLOSED
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == ValveEntityFeature.OPEN | ValveEntityFeature.CLOSE


@pytest.mark.parametrize("props", [{"supported_features": ["fly"]}, {"device_class": "trampoline"}])
async def test_invalid_enum_values_rejected(hass: HomeAssistant, ws, props) -> None:
    msg = await command(ws, "typedaemon/entity/register", unique_id=UID, domain="valve", ha_properties={**FULL, **props})
    assert msg["error"]["code"] == "invalid_format"
    assert hass.states.get(ENTITY_ID) is None

    await register(hass, ws)
    msg = await command(ws, "typedaemon/entity/update", unique_id=UID, domain="valve", ha_properties={**FULL, **props})
    assert msg["error"]["code"] == "invalid_format"
