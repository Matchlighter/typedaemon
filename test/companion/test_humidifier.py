"""Humidifiers through the entity bridge: HA properties in, HA's humidifier services forwarded to TypeDaemon."""

import pytest

from homeassistant.components.humidifier import HumidifierAction, HumidifierDeviceClass, HumidifierEntityFeature
from homeassistant.const import ATTR_SUPPORTED_FEATURES, STATE_OFF, STATE_ON
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError

from bridge import call_service, command, forwarded, register_entity

UID = "td-app1-humidifier-hum"
ENTITY_ID = "humidifier.app_device_hum"

FULL = {
    "name": "Hum",
    "device_class": "dehumidifier",
    "is_on": True,
    "target_humidity": 45,
    "min_humidity": 20,
    "max_humidity": 80,
    "current_humidity": 52,
    "action": "drying",
    "available_modes": ["auto", "sleep"],
    "mode": "auto",
    "supported_features": ["modes"],
}


async def register(hass: HomeAssistant, ws, **props) -> int:
    sub_id = await register_entity(ws, "humidifier", UID, {**FULL, **props})
    await hass.async_block_till_done()
    return sub_id


async def test_properties_and_features(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    state = hass.states.get(ENTITY_ID)
    assert state.state == STATE_ON
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == HumidifierEntityFeature.MODES
    assert state.attributes["device_class"] == HumidifierDeviceClass.DEHUMIDIFIER
    assert state.attributes["humidity"] == 45
    assert (state.attributes["min_humidity"], state.attributes["max_humidity"]) == (20, 80)
    assert state.attributes["current_humidity"] == 52
    assert state.attributes["action"] == HumidifierAction.DRYING
    assert state.attributes["available_modes"] == ["auto", "sleep"]
    assert state.attributes["mode"] == "auto"


async def test_minimal(hass: HomeAssistant, ws) -> None:
    await register_entity(ws, "humidifier", UID, {"name": "Hum", "is_on": False, "target_humidity": None, "supported_features": []})
    await hass.async_block_till_done()
    state = hass.states.get(ENTITY_ID)
    assert state.state == STATE_OFF
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == 0
    assert (state.attributes["min_humidity"], state.attributes["max_humidity"]) == (0, 100)


@pytest.mark.parametrize(
    ("service", "data", "forwarded_as"),
    [
        ("turn_on", {}, ("turn_on", {})),
        ("turn_off", {}, ("turn_off", {})),
        ("toggle", {}, ("turn_off", {})),
        ("set_humidity", {"humidity": 50}, ("set_target_humidity", {"humidity": 50})),
        ("set_mode", {"mode": "sleep"}, ("set_mode", {"mode": "sleep"})),
    ],
)
async def test_services_are_forwarded(hass: HomeAssistant, ws, service, data, forwarded_as) -> None:
    await register(hass, ws)
    event = await forwarded(hass, ws, "humidifier", service, ENTITY_ID, **data)
    assert (event["service"], event["data"]) == forwarded_as


async def test_modes_are_refused_without_the_feature(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, supported_features=[])
    with pytest.raises(HomeAssistantError):
        await call_service(hass, "humidifier", "set_mode", ENTITY_ID, mode="auto")


async def test_update(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="humidifier",
        ha_properties={**FULL, "is_on": False, "target_humidity": 60},
    )
    assert msg["success"], msg
    await hass.async_block_till_done()
    state = hass.states.get(ENTITY_ID)
    assert state.state == STATE_OFF
    assert state.attributes["humidity"] == 60


@pytest.mark.parametrize(
    "props",
    [{"supported_features": ["fly"]}, {"device_class": "steamer"}, {"action": "toasting"}],
)
async def test_invalid_enum_values_rejected(hass: HomeAssistant, ws, props) -> None:
    msg = await command(ws, "typedaemon/entity/register", unique_id=UID, domain="humidifier", ha_properties={**FULL, **props})
    assert msg["error"]["code"] == "invalid_format"
    assert hass.states.get(ENTITY_ID) is None

    await register(hass, ws)
    msg = await command(ws, "typedaemon/entity/update", unique_id=UID, domain="humidifier", ha_properties={**FULL, **props})
    assert msg["error"]["code"] == "invalid_format"
