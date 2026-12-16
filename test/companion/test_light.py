"""Lights through the entity bridge: HA's own color/brightness properties in, HA's light services forwarded."""

import pytest

from homeassistant.components.light import ColorMode, LightEntityFeature
from homeassistant.const import ATTR_SUPPORTED_FEATURES, STATE_OFF, STATE_ON
from homeassistant.core import HomeAssistant

from bridge import command, forwarded, register_entity

UID = "td-app1-light-lamp"
ENTITY_ID = "light.app_device_lamp"

FULL = {
    "name": "Lamp",
    "is_on": True,
    "supported_color_modes": ["color_temp", "rgb", "hs"],
    "color_mode": "rgb",
    "supported_features": ["effect", "flash", "transition"],
    "brightness": 200,
    "rgb_color": [255, 128, 0],
    "min_color_temp_kelvin": 2200,
    "max_color_temp_kelvin": 6000,
    "effect_list": ["rainbow", "pulse"],
    "effect": "pulse",
}


async def register(hass: HomeAssistant, ws, **props) -> int:
    sub_id = await register_entity(ws, "light", UID, {**FULL, **props})
    await hass.async_block_till_done()
    return sub_id


async def test_properties(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    state = hass.states.get(ENTITY_ID)
    assert state.state == STATE_ON
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == (
        LightEntityFeature.EFFECT | LightEntityFeature.FLASH | LightEntityFeature.TRANSITION
    )
    assert state.attributes["supported_color_modes"] == ["color_temp", "hs", "rgb"]
    assert state.attributes["color_mode"] == ColorMode.RGB
    assert state.attributes["brightness"] == 200
    assert state.attributes["rgb_color"] == (255, 128, 0)
    assert state.attributes["effect"] == "pulse"
    assert state.attributes["effect_list"] == ["rainbow", "pulse"]
    assert state.attributes["min_color_temp_kelvin"] == 2200
    assert state.attributes["max_color_temp_kelvin"] == 6000


async def test_color_temperature(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, color_mode="color_temp", color_temp_kelvin=4000, rgb_color=None)
    state = hass.states.get(ENTITY_ID)
    assert state.attributes["color_mode"] == ColorMode.COLOR_TEMP
    assert state.attributes["color_temp_kelvin"] == 4000


async def test_basic_on_off_light(hass: HomeAssistant, ws) -> None:
    await register_entity(
        ws, "light", UID,
        {"name": "Lamp", "is_on": False, "supported_color_modes": ["onoff"], "color_mode": "onoff", "supported_features": []},
    )
    await hass.async_block_till_done()
    state = hass.states.get(ENTITY_ID)
    assert state.state == STATE_OFF
    assert state.attributes["supported_color_modes"] == ["onoff"]


@pytest.mark.parametrize(
    ("service", "data", "forwarded_as"),
    [
        ("turn_on", {}, ("turn_on", {})),
        ("turn_on", {"brightness": 100, "transition": 2}, ("turn_on", {"brightness": 100, "transition": 2})),
        ("turn_on", {"rgb_color": [1, 2, 3]}, ("turn_on", {"rgb_color": [1, 2, 3]})),
        ("turn_on", {"hs_color": [10, 20]}, ("turn_on", {"hs_color": [10, 20]})),
        ("turn_on", {"color_temp_kelvin": 3000}, ("turn_on", {"color_temp_kelvin": 3000})),
        ("turn_on", {"effect": "rainbow", "flash": "short"}, ("turn_on", {"effect": "rainbow", "flash": "short"})),
        ("turn_off", {}, ("turn_off", {})),
        ("turn_off", {"transition": 4}, ("turn_off", {"transition": 4})),
        # HA's toggle ends in turn_off for a light that is on
        ("toggle", {}, ("turn_off", {})),
    ],
)
async def test_services_are_forwarded(hass: HomeAssistant, ws, service, data, forwarded_as) -> None:
    await register(hass, ws)
    event = await forwarded(hass, ws, "light", service, ENTITY_ID, **data)
    assert (event["service"], event["data"]) == forwarded_as


async def test_color_the_light_lacks_is_dropped_by_ha(hass: HomeAssistant, ws) -> None:
    # HA filters turn-on parameters to the light's color modes, so an xy color arrives converted (or not at all)
    await register(hass, ws)
    event = await forwarded(hass, ws, "light", "turn_on", ENTITY_ID, xy_color=[0.3, 0.3])
    assert "xy_color" not in event["data"]


async def test_features_update(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="light",
        ha_properties={**FULL, "supported_features": ["flash"], "is_on": False},
    )
    assert msg["success"], msg
    await hass.async_block_till_done()
    state = hass.states.get(ENTITY_ID)
    assert state.state == STATE_OFF
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == LightEntityFeature.FLASH


@pytest.mark.parametrize(
    "props",
    [
        {"supported_features": ["warp_speed"]},
        {"supported_color_modes": ["ultraviolet"]},
        {"supported_color_modes": "rgb"},
        {"color_mode": "ultraviolet"},
    ],
)
async def test_invalid_enum_values_rejected(hass: HomeAssistant, ws, props) -> None:
    msg = await command(ws, "typedaemon/entity/register", unique_id=UID, domain="light", ha_properties={**FULL, **props})
    assert msg["error"]["code"] == "invalid_format"
    assert hass.states.get(ENTITY_ID) is None

    await register(hass, ws)
    msg = await command(ws, "typedaemon/entity/update", unique_id=UID, domain="light", ha_properties={**FULL, **props})
    assert msg["error"]["code"] == "invalid_format"
