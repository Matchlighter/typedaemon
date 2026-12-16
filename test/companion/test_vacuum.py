"""Vacuums through the entity bridge: HA properties in, HA's vacuum services forwarded to TypeDaemon."""

import pytest

from homeassistant.components.vacuum import VacuumActivity, VacuumEntityFeature
from homeassistant.const import ATTR_SUPPORTED_FEATURES
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError

from bridge import call_service, command, forwarded, register_entity

UID = "td-app1-vacuum-vac"
ENTITY_ID = "vacuum.app_device_vac"

FULL = {
    "name": "Vac",
    "activity": "cleaning",
    "fan_speed": "min",
    "fan_speed_list": ["min", "max"],
    "supported_features": ["start", "pause", "stop", "return_home", "clean_spot", "locate", "fan_speed", "send_command"],
}


async def register(hass: HomeAssistant, ws, **props) -> int:
    sub_id = await register_entity(ws, "vacuum", UID, {**FULL, **props})
    await hass.async_block_till_done()
    return sub_id


async def test_properties_and_features(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    state = hass.states.get(ENTITY_ID)
    assert state.state == VacuumActivity.CLEANING
    assert state.attributes["fan_speed"] == "min"
    assert state.attributes["fan_speed_list"] == ["min", "max"]
    features = (
        VacuumEntityFeature.START | VacuumEntityFeature.PAUSE | VacuumEntityFeature.STOP | VacuumEntityFeature.RETURN_HOME
        | VacuumEntityFeature.CLEAN_SPOT | VacuumEntityFeature.LOCATE | VacuumEntityFeature.FAN_SPEED
        | VacuumEntityFeature.SEND_COMMAND
    )
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == features


async def test_minimal(hass: HomeAssistant, ws) -> None:
    await register_entity(ws, "vacuum", UID, {"name": "Vac", "activity": None, "fan_speed_list": [], "supported_features": ["start"]})
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).attributes[ATTR_SUPPORTED_FEATURES] == VacuumEntityFeature.START


@pytest.mark.parametrize(
    ("service", "data", "forwarded_as"),
    [
        ("start", {}, ("start", {})),
        ("pause", {}, ("pause", {})),
        ("stop", {}, ("stop", {})),
        ("return_to_base", {}, ("return_to_base", {})),
        ("clean_spot", {}, ("clean_spot", {})),
        ("locate", {}, ("locate", {})),
        ("set_fan_speed", {"fan_speed": "max"}, ("set_fan_speed", {"fan_speed": "max"})),
        ("send_command", {"command": "go"}, ("send_command", {"command": "go"})),
        (
            "send_command",
            {"command": "go_to", "params": {"x": 1}},
            ("send_command", {"command": "go_to", "params": {"x": 1}}),
        ),
    ],
)
async def test_services_are_forwarded(hass: HomeAssistant, ws, service, data, forwarded_as) -> None:
    await register(hass, ws)
    event = await forwarded(hass, ws, "vacuum", service, ENTITY_ID, **data)
    assert (event["service"], event["data"]) == forwarded_as


async def test_unsupported_features_are_refused(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, supported_features=["start"])
    with pytest.raises(HomeAssistantError):
        await call_service(hass, "vacuum", "locate", ENTITY_ID)


async def test_update(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="vacuum", ha_properties={**FULL, "activity": "docked", "fan_speed": "max"}
    )
    assert msg["success"], msg
    await hass.async_block_till_done()
    state = hass.states.get(ENTITY_ID)
    assert state.state == VacuumActivity.DOCKED
    assert state.attributes["fan_speed"] == "max"


@pytest.mark.parametrize("props", [{"supported_features": ["fly"]}, {"activity": "dancing"}])
async def test_invalid_enum_values_rejected(hass: HomeAssistant, ws, props) -> None:
    msg = await command(ws, "typedaemon/entity/register", unique_id=UID, domain="vacuum", ha_properties={**FULL, **props})
    assert msg["error"]["code"] == "invalid_format"
    assert hass.states.get(ENTITY_ID) is None

    await register(hass, ws)
    msg = await command(ws, "typedaemon/entity/update", unique_id=UID, domain="vacuum", ha_properties={**FULL, **props})
    assert msg["error"]["code"] == "invalid_format"
