"""Lawn mowers through the entity bridge: HA properties in, HA's lawn mower services forwarded to TypeDaemon."""

import pytest

from homeassistant.components.lawn_mower import LawnMowerActivity, LawnMowerEntityFeature
from homeassistant.const import ATTR_SUPPORTED_FEATURES
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ServiceNotSupported

from bridge import call_service, command, forwarded, register_entity

UID = "td-app1-lawn_mower-mower"
ENTITY_ID = "lawn_mower.app_device_mower"

BASE = {"name": "Mower", "activity": "docked", "supported_features": ["start_mowing", "pause", "dock"]}
ALL_FEATURES = LawnMowerEntityFeature.START_MOWING | LawnMowerEntityFeature.PAUSE | LawnMowerEntityFeature.DOCK


async def register(hass: HomeAssistant, ws, **props) -> int:
    sub_id = await register_entity(ws, "lawn_mower", UID, {**BASE, **props})
    await hass.async_block_till_done()
    return sub_id


async def test_properties(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, activity="mowing")
    state = hass.states.get(ENTITY_ID)
    assert state.state == LawnMowerActivity.MOWING
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == ALL_FEATURES


@pytest.mark.parametrize("activity", list(LawnMowerActivity))
async def test_every_activity(hass: HomeAssistant, ws, activity) -> None:
    await register(hass, ws, activity=activity.value)
    assert hass.states.get(ENTITY_ID).state == activity


async def test_unknown_activity(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, activity=None)
    assert hass.states.get(ENTITY_ID).state == "unknown"


@pytest.mark.parametrize("service", ["start_mowing", "pause", "dock"])
async def test_services_are_forwarded(hass: HomeAssistant, ws, service) -> None:
    await register(hass, ws)
    event = await forwarded(hass, ws, "lawn_mower", service, ENTITY_ID)
    assert (event["service"], event["data"]) == (service, {})


async def test_stop_is_forwarded(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, supported_features=["start_mowing", "pause", "dock", "stop"])
    assert hass.states.get(ENTITY_ID).attributes[ATTR_SUPPORTED_FEATURES] & LawnMowerEntityFeature.STOP
    event = await forwarded(hass, ws, "lawn_mower", "stop", ENTITY_ID)
    assert (event["service"], event["data"]) == ("stop", {})


async def test_unsupported_feature_is_refused_by_ha(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    with pytest.raises(ServiceNotSupported):
        await call_service(hass, "lawn_mower", "stop", ENTITY_ID)


async def test_update(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="lawn_mower",
        ha_properties={**BASE, "activity": "returning", "supported_features": ["dock"]},
    )
    assert msg["success"], msg
    await hass.async_block_till_done()
    state = hass.states.get(ENTITY_ID)
    assert state.state == LawnMowerActivity.RETURNING
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == LawnMowerEntityFeature.DOCK


@pytest.mark.parametrize("props", [{"supported_features": ["fly"]}, {"activity": "flying"}])
async def test_invalid_enum_values_rejected(hass: HomeAssistant, ws, props) -> None:
    msg = await command(ws, "typedaemon/entity/register", unique_id=UID, domain="lawn_mower", ha_properties={**BASE, **props})
    assert msg["error"]["code"] == "invalid_format"
    assert hass.states.get(ENTITY_ID) is None

    await register(hass, ws)
    msg = await command(ws, "typedaemon/entity/update", unique_id=UID, domain="lawn_mower", ha_properties={**BASE, **props})
    assert msg["error"]["code"] == "invalid_format"
