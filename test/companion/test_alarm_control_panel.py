"""Alarm control panels through the entity bridge: HA properties in, HA's alarm services forwarded to TypeDaemon."""

import pytest

from homeassistant.components.alarm_control_panel import AlarmControlPanelEntityFeature, AlarmControlPanelState, CodeFormat
from homeassistant.const import ATTR_SUPPORTED_FEATURES
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError

from bridge import call_service, command, forwarded, register_entity

UID = "td-app1-alarm_control_panel-alarm"
ENTITY_ID = "alarm_control_panel.app_device_alarm"

ALL_FEATURES = ["arm_home", "arm_away", "arm_night", "arm_vacation", "arm_custom_bypass", "trigger"]
FULL = {
    "name": "Alarm",
    "alarm_state": "disarmed",
    "code_format": "number",
    "code_arm_required": False,
    "supported_features": ALL_FEATURES,
}


async def register(hass: HomeAssistant, ws, **props) -> int:
    sub_id = await register_entity(ws, "alarm_control_panel", UID, {**FULL, **props})
    await hass.async_block_till_done()
    return sub_id


async def test_properties_and_features(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    state = hass.states.get(ENTITY_ID)
    assert state.state == AlarmControlPanelState.DISARMED
    assert state.attributes["code_format"] == CodeFormat.NUMBER
    assert state.attributes["code_arm_required"] is False
    features = (
        AlarmControlPanelEntityFeature.ARM_HOME | AlarmControlPanelEntityFeature.ARM_AWAY
        | AlarmControlPanelEntityFeature.ARM_NIGHT | AlarmControlPanelEntityFeature.ARM_VACATION
        | AlarmControlPanelEntityFeature.ARM_CUSTOM_BYPASS | AlarmControlPanelEntityFeature.TRIGGER
    )
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == features


async def test_no_code(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, code_format=None, alarm_state=None, supported_features=["arm_home"])
    state = hass.states.get(ENTITY_ID)
    assert state.attributes["code_format"] is None
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == AlarmControlPanelEntityFeature.ARM_HOME


@pytest.mark.parametrize(
    ("service", "data", "forwarded_as"),
    [
        ("alarm_arm_home", {}, ("arm_home", {})),
        ("alarm_arm_away", {"code": "1234"}, ("arm_away", {"code": "1234"})),
        ("alarm_arm_night", {}, ("arm_night", {})),
        ("alarm_arm_vacation", {}, ("arm_vacation", {})),
        ("alarm_arm_custom_bypass", {}, ("arm_custom_bypass", {})),
        ("alarm_disarm", {"code": "1234"}, ("disarm", {"code": "1234"})),
        ("alarm_trigger", {}, ("trigger", {})),
    ],
)
async def test_services_are_forwarded(hass: HomeAssistant, ws, service, data, forwarded_as) -> None:
    await register(hass, ws)
    event = await forwarded(hass, ws, "alarm_control_panel", service, ENTITY_ID, **data)
    assert (event["service"], event["data"]) == forwarded_as


async def test_code_is_required_for_arming_when_asked(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, code_arm_required=True)
    with pytest.raises(HomeAssistantError):
        await call_service(hass, "alarm_control_panel", "alarm_arm_home", ENTITY_ID)


async def test_unsupported_features_are_refused(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, supported_features=["arm_home"])
    with pytest.raises(HomeAssistantError):
        await call_service(hass, "alarm_control_panel", "alarm_trigger", ENTITY_ID)


async def test_update(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="alarm_control_panel",
        ha_properties={**FULL, "alarm_state": "armed_away"},
    )
    assert msg["success"], msg
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).state == AlarmControlPanelState.ARMED_AWAY


@pytest.mark.parametrize(
    "props", [{"supported_features": ["fly"]}, {"alarm_state": "partying"}, {"code_format": "emoji"}]
)
async def test_invalid_enum_values_rejected(hass: HomeAssistant, ws, props) -> None:
    msg = await command(ws, "typedaemon/entity/register", unique_id=UID, domain="alarm_control_panel", ha_properties={**FULL, **props})
    assert msg["error"]["code"] == "invalid_format"
    assert hass.states.get(ENTITY_ID) is None

    await register(hass, ws)
    msg = await command(ws, "typedaemon/entity/update", unique_id=UID, domain="alarm_control_panel", ha_properties={**FULL, **props})
    assert msg["error"]["code"] == "invalid_format"
