"""Water heaters through the entity bridge: HA properties in, HA's water heater services forwarded to TypeDaemon."""

import pytest

from homeassistant.components.water_heater import WaterHeaterEntityFeature
from homeassistant.const import ATTR_SUPPORTED_FEATURES
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError

from bridge import call_service, command, forwarded, register_entity

UID = "td-app1-water_heater-boiler"
ENTITY_ID = "water_heater.app_device_boiler"

FEATURES = ["target_temperature", "operation_mode", "on_off"]
FULL = {
    "name": "Boiler",
    "current_operation": "eco",
    "operation_list": ["off", "eco", "electric"],
    "supported_features": FEATURES,
    "temperature_unit": "C",
    "min_temp": 40,
    "max_temp": 65,
    "precision": 1,
    "target_temperature": 55,
    "current_temperature": 48,
}


async def register(hass: HomeAssistant, ws, **props) -> int:
    sub_id = await register_entity(ws, "water_heater", UID, {**FULL, **props})
    await hass.async_block_till_done()
    return sub_id


async def test_properties_and_features(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    state = hass.states.get(ENTITY_ID)
    assert state.state == "eco"
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == (
        WaterHeaterEntityFeature.TARGET_TEMPERATURE
        | WaterHeaterEntityFeature.OPERATION_MODE
        | WaterHeaterEntityFeature.ON_OFF
    )
    attrs = state.attributes
    assert attrs["operation_list"] == ["off", "eco", "electric"]
    assert (attrs["min_temp"], attrs["max_temp"]) == (40, 65)
    assert (attrs["temperature"], attrs["current_temperature"]) == (55, 48)


async def test_system_temperature_unit_by_default(hass: HomeAssistant, ws) -> None:
    props = {k: v for k, v in FULL.items() if k not in ("temperature_unit", "min_temp", "max_temp")}
    await register_entity(ws, "water_heater", UID, props)
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).attributes["min_temp"] == 43


@pytest.mark.parametrize(
    ("service", "data", "forwarded_as"),
    [
        ("turn_on", {}, ("turn_on", {})),
        ("turn_off", {}, ("turn_off", {})),
        ("set_operation_mode", {"operation_mode": "electric"}, ("set_mode", {"operation_mode": "electric"})),
        ("set_temperature", {"temperature": 50}, ("set_temperature", {"temperature": 50})),
        (
            "set_temperature",
            {"temperature": 50, "operation_mode": "eco"},
            ("set_temperature", {"temperature": 50, "operation_mode": "eco"}),
        ),
    ],
)
async def test_services_are_forwarded(hass: HomeAssistant, ws, service, data, forwarded_as) -> None:
    await register(hass, ws)
    event = await forwarded(hass, ws, "water_heater", service, ENTITY_ID, **data)
    assert (event["service"], event["data"]) == forwarded_as


async def test_away_mode_is_not_offered(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    with pytest.raises(HomeAssistantError):
        await call_service(hass, "water_heater", "set_away_mode", ENTITY_ID, away_mode=True)


async def test_unsupported_feature_is_refused_by_ha(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, supported_features=["target_temperature"])
    with pytest.raises(HomeAssistantError):
        await call_service(hass, "water_heater", "set_operation_mode", ENTITY_ID, operation_mode="eco")


async def test_update(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="water_heater",
        ha_properties={**FULL, "current_operation": "off", "target_temperature": 45},
    )
    assert msg["success"], msg
    await hass.async_block_till_done()
    state = hass.states.get(ENTITY_ID)
    assert state.state == "off"
    assert state.attributes["temperature"] == 45


@pytest.mark.parametrize("props", [{"supported_features": ["fly"]}, {"temperature_unit": "X"}])
async def test_invalid_enum_values_rejected(hass: HomeAssistant, ws, props) -> None:
    msg = await command(ws, "typedaemon/entity/register", unique_id=UID, domain="water_heater", ha_properties={**FULL, **props})
    assert msg["error"]["code"] == "invalid_format"
    assert hass.states.get(ENTITY_ID) is None

    await register(hass, ws)
    msg = await command(ws, "typedaemon/entity/update", unique_id=UID, domain="water_heater", ha_properties={**FULL, **props})
    assert msg["error"]["code"] == "invalid_format"
