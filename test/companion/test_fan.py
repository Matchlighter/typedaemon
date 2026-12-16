"""Fans through the entity bridge: HA properties in, HA's fan services forwarded to TypeDaemon."""

import pytest

from homeassistant.components.fan import FanEntityFeature
from homeassistant.const import ATTR_SUPPORTED_FEATURES, STATE_OFF, STATE_ON
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError

from bridge import call_service, command, forwarded, register_entity

UID = "td-app1-fan-vent"
ENTITY_ID = "fan.app_device_vent"

FULL = {
    "name": "Vent",
    "is_on": True,
    "supported_features": ["turn_on", "turn_off", "set_speed", "preset_mode", "oscillate", "direction"],
    "percentage": 50,
    "speed_count": 6,
    "preset_mode": None,
    "preset_modes": ["auto", "eco"],
    "oscillating": False,
    "current_direction": "forward",
}


async def register(hass: HomeAssistant, ws, **props) -> int:
    sub_id = await register_entity(ws, "fan", UID, {**FULL, **props})
    await hass.async_block_till_done()
    return sub_id


async def test_properties_and_features(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    state = hass.states.get(ENTITY_ID)
    assert state.state == STATE_ON
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == (
        FanEntityFeature.TURN_ON
        | FanEntityFeature.TURN_OFF
        | FanEntityFeature.SET_SPEED
        | FanEntityFeature.PRESET_MODE
        | FanEntityFeature.OSCILLATE
        | FanEntityFeature.DIRECTION
    )
    assert state.attributes["percentage"] == 50
    assert state.attributes["percentage_step"] == pytest.approx(100 / 6)
    assert state.attributes["preset_modes"] == ["auto", "eco"]
    assert state.attributes["oscillating"] is False
    assert state.attributes["direction"] == "forward"


async def test_is_on_comes_from_typedaemon_not_percentage(hass: HomeAssistant, ws) -> None:
    # HA's FanEntity derives is_on from the percentage; an on/off-only fan has none
    await register_entity(ws, "fan", UID, {"name": "Vent", "is_on": True, "supported_features": ["turn_on", "turn_off"]})
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).state == STATE_ON


@pytest.mark.parametrize(
    ("service", "data", "forwarded_as"),
    [
        ("turn_on", {}, ("turn_on", {})),
        ("turn_on", {"percentage": 30, "preset_mode": "eco"}, ("turn_on", {"percentage": 30, "preset_mode": "eco"})),
        ("turn_off", {}, ("turn_off", {})),
        ("set_percentage", {"percentage": 30}, ("set_percentage", {"percentage": 30})),
        ("set_preset_mode", {"preset_mode": "auto"}, ("set_preset_mode", {"preset_mode": "auto"})),
        ("oscillate", {"oscillating": True}, ("set_oscillating", {"oscillating": True})),
        ("set_direction", {"direction": "reverse"}, ("set_direction", {"direction": "reverse"})),
        # HA's own speed helpers end in set_percentage
        ("increase_speed", {}, ("set_percentage", {"percentage": 66})),
        ("toggle", {}, ("turn_off", {})),
    ],
)
async def test_services_are_forwarded(hass: HomeAssistant, ws, service, data, forwarded_as) -> None:
    await register(hass, ws)
    event = await forwarded(hass, ws, "fan", service, ENTITY_ID, **data)
    assert (event["service"], event["data"]) == forwarded_as


async def test_unknown_preset_mode_is_refused_by_ha(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    with pytest.raises(ServiceValidationError):
        await call_service(hass, "fan", "set_preset_mode", ENTITY_ID, preset_mode="turbo")


async def test_unsupported_feature_is_refused_by_ha(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, supported_features=["turn_on", "turn_off"])
    with pytest.raises(HomeAssistantError):
        await call_service(hass, "fan", "oscillate", ENTITY_ID, oscillating=True)


async def test_supported_features_update(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, supported_features=["turn_on", "turn_off"], is_on=False)
    assert hass.states.get(ENTITY_ID).state == STATE_OFF
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="fan",
        ha_properties={**FULL, "supported_features": ["turn_on", "turn_off", "oscillate"]},
    )
    assert msg["success"], msg
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).attributes[ATTR_SUPPORTED_FEATURES] == (
        FanEntityFeature.TURN_ON | FanEntityFeature.TURN_OFF | FanEntityFeature.OSCILLATE
    )


@pytest.mark.parametrize("features", [["turn_on", "warp_speed"], "oscillate"])
async def test_invalid_supported_features_rejected(hass: HomeAssistant, ws, features) -> None:
    msg = await command(
        ws, "typedaemon/entity/register", unique_id=UID, domain="fan",
        ha_properties={**FULL, "supported_features": features},
    )
    assert msg["error"]["code"] == "invalid_format"
    assert hass.states.get(ENTITY_ID) is None

    await register(hass, ws)
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="fan",
        ha_properties={**FULL, "supported_features": features},
    )
    assert msg["error"]["code"] == "invalid_format"
