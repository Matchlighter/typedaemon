"""Covers through the entity bridge: HA properties in, HA's cover services forwarded to TypeDaemon."""

import pytest

from homeassistant.components.cover import CoverDeviceClass, CoverEntityFeature, CoverState
from homeassistant.const import ATTR_SUPPORTED_FEATURES
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError

from bridge import call_service, command, forwarded, register_entity

UID = "td-app1-cover-blind"
ENTITY_ID = "cover.app_device_blind"

FULL = {
    "name": "Blind",
    "device_class": "blind",
    "is_closed": False,
    "is_opening": False,
    "is_closing": False,
    "supported_features": ["open", "close", "stop", "set_position", "open_tilt", "close_tilt", "stop_tilt", "set_tilt_position"],
    "current_cover_position": 40,
    "current_cover_tilt_position": 70,
}
ALL_FEATURES = (
    CoverEntityFeature.OPEN
    | CoverEntityFeature.CLOSE
    | CoverEntityFeature.STOP
    | CoverEntityFeature.SET_POSITION
    | CoverEntityFeature.OPEN_TILT
    | CoverEntityFeature.CLOSE_TILT
    | CoverEntityFeature.STOP_TILT
    | CoverEntityFeature.SET_TILT_POSITION
)


async def register(hass: HomeAssistant, ws, **props) -> int:
    sub_id = await register_entity(ws, "cover", UID, {**FULL, **props})
    await hass.async_block_till_done()
    return sub_id


async def test_properties(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    state = hass.states.get(ENTITY_ID)
    assert state.state == CoverState.OPEN
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == ALL_FEATURES
    assert state.attributes["device_class"] == CoverDeviceClass.BLIND
    assert state.attributes["current_position"] == 40
    assert state.attributes["current_tilt_position"] == 70


@pytest.mark.parametrize(
    ("props", "expected"),
    [
        ({"is_closed": True}, CoverState.CLOSED),
        ({"is_opening": True}, CoverState.OPENING),
        ({"is_closing": True}, CoverState.CLOSING),
    ],
)
async def test_state(hass: HomeAssistant, ws, props, expected) -> None:
    await register(hass, ws, **props)
    assert hass.states.get(ENTITY_ID).state == expected


@pytest.mark.parametrize(
    ("service", "data", "forwarded_as"),
    [
        ("open_cover", {}, ("open", {})),
        ("close_cover", {}, ("close", {})),
        ("stop_cover", {}, ("stop", {})),
        ("set_cover_position", {"position": 25}, ("set_position", {"position": 25})),
        ("open_cover_tilt", {}, ("open_tilt", {})),
        ("close_cover_tilt", {}, ("close_tilt", {})),
        ("set_cover_tilt_position", {"tilt_position": 30}, ("set_tilt", {"tilt_position": 30})),
        ("stop_cover_tilt", {}, ("stop_tilt", {})),
        # HA picks the direction from the state
        ("toggle", {}, ("close", {})),
    ],
)
async def test_services_are_forwarded(hass: HomeAssistant, ws, service, data, forwarded_as) -> None:
    await register(hass, ws)
    event = await forwarded(hass, ws, "cover", service, ENTITY_ID, **data)
    assert (event["service"], event["data"]) == forwarded_as


async def test_unsupported_feature_is_refused_by_ha(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, supported_features=["open", "close", "stop"])
    with pytest.raises(HomeAssistantError):
        await call_service(hass, "cover", "set_cover_position", ENTITY_ID, position=30)


async def test_update(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="cover",
        ha_properties={**FULL, "is_closed": True, "current_cover_position": 0, "supported_features": ["open", "close"]},
    )
    assert msg["success"], msg
    await hass.async_block_till_done()
    state = hass.states.get(ENTITY_ID)
    assert state.state == CoverState.CLOSED
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == CoverEntityFeature.OPEN | CoverEntityFeature.CLOSE


@pytest.mark.parametrize("props", [{"supported_features": ["fly"]}, {"device_class": "trampoline"}])
async def test_invalid_enum_values_rejected(hass: HomeAssistant, ws, props) -> None:
    msg = await command(ws, "typedaemon/entity/register", unique_id=UID, domain="cover", ha_properties={**FULL, **props})
    assert msg["error"]["code"] == "invalid_format"
    assert hass.states.get(ENTITY_ID) is None

    await register(hass, ws)
    msg = await command(ws, "typedaemon/entity/update", unique_id=UID, domain="cover", ha_properties={**FULL, **props})
    assert msg["error"]["code"] == "invalid_format"
