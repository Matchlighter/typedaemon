"""Climate through the entity bridge: HA properties in, HA's climate services forwarded to TypeDaemon."""

import pytest

from homeassistant.components.climate import ClimateEntityFeature, HVACAction, HVACMode
from homeassistant.const import ATTR_SUPPORTED_FEATURES
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError

from bridge import call_service, command, forwarded, register_entity

UID = "td-app1-climate-hvac"
ENTITY_ID = "climate.app_device_hvac"

FULL = {
    "name": "HVAC",
    "hvac_mode": "heat",
    "hvac_modes": ["off", "heat", "cool", "heat_cool"],
    "hvac_action": "heating",
    "supported_features": [
        "target_temperature", "turn_on", "turn_off", "target_temperature_range", "target_humidity",
        "fan_mode", "swing_mode", "preset_mode",
    ],
    "temperature_unit": "C",
    "min_temp": 10,
    "max_temp": 30,
    "precision": 0.5,
    "target_temperature_step": 0.5,
    "target_temperature": 21,
    "target_temperature_high": 25,
    "target_temperature_low": 18,
    "current_temperature": 20.5,
    "current_humidity": 40,
    "target_humidity": 50,
    "min_humidity": 30,
    "max_humidity": 99,
    "fan_modes": ["auto", "low"],
    "fan_mode": "auto",
    "swing_modes": ["on", "off"],
    "swing_mode": "off",
    "preset_modes": ["eco", "away"],
    "preset_mode": "eco",
}


async def register(hass: HomeAssistant, ws, **props) -> int:
    sub_id = await register_entity(ws, "climate", UID, {**FULL, **props})
    await hass.async_block_till_done()
    return sub_id


async def test_properties_and_features(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    state = hass.states.get(ENTITY_ID)
    assert state.state == HVACMode.HEAT
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == (
        ClimateEntityFeature.TARGET_TEMPERATURE
        | ClimateEntityFeature.TURN_ON
        | ClimateEntityFeature.TURN_OFF
        | ClimateEntityFeature.TARGET_TEMPERATURE_RANGE
        | ClimateEntityFeature.TARGET_HUMIDITY
        | ClimateEntityFeature.FAN_MODE
        | ClimateEntityFeature.SWING_MODE
        | ClimateEntityFeature.PRESET_MODE
    )
    attrs = state.attributes
    assert attrs["hvac_modes"] == ["off", "heat", "cool", "heat_cool"]
    assert attrs["hvac_action"] == HVACAction.HEATING
    assert (attrs["min_temp"], attrs["max_temp"], attrs["target_temp_step"]) == (10, 30, 0.5)
    assert (attrs["temperature"], attrs["target_temp_high"], attrs["target_temp_low"]) == (21, 25, 18)
    assert (attrs["current_temperature"], attrs["current_humidity"], attrs["humidity"]) == (20.5, 40, 50)
    assert (attrs["fan_mode"], attrs["swing_mode"], attrs["preset_mode"]) == ("auto", "off", "eco")
    assert attrs["fan_modes"] == ["auto", "low"]
    assert attrs["preset_modes"] == ["eco", "away"]


async def test_minimal_and_system_temperature_unit(hass: HomeAssistant, ws) -> None:
    await register_entity(ws, "climate", UID, {
        "name": "HVAC", "hvac_mode": None, "hvac_modes": ["off", "heat"],
        "supported_features": ["target_temperature", "turn_on", "turn_off"], "target_temperature": None,
    })
    await hass.async_block_till_done()
    state = hass.states.get(ENTITY_ID)
    assert state.state == "unknown"
    assert state.attributes["temperature"] is None
    assert hass.states.get(ENTITY_ID).attributes["min_temp"] == 7  # HA's default, in the system unit (C)


async def test_fahrenheit(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, temperature_unit="F", min_temp=50, max_temp=86)
    # The system is metric: HA converts for display
    assert hass.states.get(ENTITY_ID).attributes["min_temp"] == 10


@pytest.mark.parametrize(
    ("service", "data", "forwarded_as"),
    [
        ("turn_on", {}, ("turn_on", {})),
        ("turn_off", {}, ("turn_off", {})),
        ("set_hvac_mode", {"hvac_mode": "cool"}, ("set_mode", {"hvac_mode": "cool"})),
        ("set_temperature", {"temperature": 22}, ("set_temperature", {"temperature": 22})),
        (
            "set_temperature",
            {"target_temp_low": 19, "target_temp_high": 26},
            ("set_temperature", {"target_temp_low": 19, "target_temp_high": 26}),
        ),
        (
            "set_temperature",
            {"temperature": 22, "hvac_mode": "heat"},
            ("set_temperature", {"temperature": 22, "hvac_mode": "heat"}),
        ),
        ("set_humidity", {"humidity": 45}, ("set_target_humidity", {"humidity": 45})),
        ("set_fan_mode", {"fan_mode": "low"}, ("set_fan_mode", {"fan_mode": "low"})),
        ("set_swing_mode", {"swing_mode": "on"}, ("set_swing_mode", {"swing_mode": "on"})),
        ("set_preset_mode", {"preset_mode": "away"}, ("set_preset_mode", {"preset_mode": "away"})),
        # HA picks from the mode
        ("toggle", {}, ("turn_off", {})),
    ],
)
async def test_services_are_forwarded(hass: HomeAssistant, ws, service, data, forwarded_as) -> None:
    await register(hass, ws)
    event = await forwarded(hass, ws, "climate", service, ENTITY_ID, **data)
    assert (event["service"], event["data"]) == forwarded_as


async def test_unknown_mode_is_refused_by_ha(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    with pytest.raises(ServiceValidationError):
        await call_service(hass, "climate", "set_fan_mode", ENTITY_ID, fan_mode="turbo")


async def test_unsupported_feature_is_refused_by_ha(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, supported_features=["target_temperature", "turn_on", "turn_off"])
    with pytest.raises(HomeAssistantError):
        await call_service(hass, "climate", "set_preset_mode", ENTITY_ID, preset_mode="eco")


async def test_update(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="climate",
        ha_properties={**FULL, "hvac_mode": "off", "hvac_action": "off", "target_temperature": 19},
    )
    assert msg["success"], msg
    await hass.async_block_till_done()
    state = hass.states.get(ENTITY_ID)
    assert state.state == HVACMode.OFF
    assert state.attributes["temperature"] == 19


@pytest.mark.parametrize(
    "props",
    [
        {"supported_features": ["fly"]},
        {"hvac_mode": "toasty"},
        {"hvac_modes": ["off", "toasty"]},
        {"hvac_modes": "off"},
        {"hvac_action": "toasting"},
        {"temperature_unit": "X"},
    ],
)
async def test_invalid_enum_values_rejected(hass: HomeAssistant, ws, props) -> None:
    msg = await command(ws, "typedaemon/entity/register", unique_id=UID, domain="climate", ha_properties={**FULL, **props})
    assert msg["error"]["code"] == "invalid_format"
    assert hass.states.get(ENTITY_ID) is None

    await register(hass, ws)
    msg = await command(ws, "typedaemon/entity/update", unique_id=UID, domain="climate", ha_properties={**FULL, **props})
    assert msg["error"]["code"] == "invalid_format"

