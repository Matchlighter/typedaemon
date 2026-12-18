"""Sirens through the entity bridge."""

import pytest

from homeassistant.components.siren import SirenEntityFeature
from homeassistant.const import ATTR_SUPPORTED_FEATURES, STATE_OFF, STATE_ON
from homeassistant.core import HomeAssistant

from bridge import call_service, command, forwarded, register_entity

UID = "td-app1-siren-alarm"
ENTITY_ID = "siren.app_device_alarm"

FULL = {
    "name": "Alarm",
    "is_on": False,
    "available_tones": ["bell", "siren"],
    "supported_features": ["turn_on", "turn_off", "tones", "volume_set", "duration"],
}


async def register(hass: HomeAssistant, ws, **props) -> int:
    sub_id = await register_entity(ws, "siren", UID, {**FULL, **props})
    await hass.async_block_till_done()
    return sub_id


async def test_properties(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, is_on=True)
    state = hass.states.get(ENTITY_ID)
    assert state.state == STATE_ON
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == (
        SirenEntityFeature.TURN_ON
        | SirenEntityFeature.TURN_OFF
        | SirenEntityFeature.TONES
        | SirenEntityFeature.VOLUME_SET
        | SirenEntityFeature.DURATION
    )
    assert state.attributes["available_tones"] == ["bell", "siren"]


@pytest.mark.parametrize(
    ("service", "data", "forwarded_as"),
    [
        ("turn_on", {}, ("turn_on", {})),
        (
            "turn_on",
            {"tone": "bell", "duration": 10, "volume_level": 0.5},
            ("turn_on", {"tone": "bell", "duration": 10, "volume_level": 0.5}),
        ),
        ("turn_off", {}, ("turn_off", {})),
        ("toggle", {}, ("turn_on", {})),
    ],
)
async def test_services_are_forwarded(hass: HomeAssistant, ws, service, data, forwarded_as) -> None:
    await register(hass, ws)
    event = await forwarded(hass, ws, "siren", service, ENTITY_ID, **data)
    assert (event["service"], event["data"]) == forwarded_as


async def test_unknown_tone_is_refused_by_ha(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    with pytest.raises(ValueError, match="Invalid tone"):
        await call_service(hass, "siren", "turn_on", ENTITY_ID, tone="buzz")


async def test_state_update(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, is_on=True)
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="siren",
        ha_properties={**FULL, "is_on": False},
    )
    assert msg["success"], msg
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).state == STATE_OFF


async def test_invalid_supported_features_rejected(hass: HomeAssistant, ws) -> None:
    msg = await command(
        ws, "typedaemon/entity/register", unique_id=UID, domain="siren",
        ha_properties={**FULL, "supported_features": ["whisper"]},
    )
    assert msg["error"]["code"] == "invalid_format"
