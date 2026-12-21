"""Remotes through the entity bridge."""

import pytest

from homeassistant.components.remote import RemoteEntityFeature
from homeassistant.const import ATTR_SUPPORTED_FEATURES, STATE_OFF, STATE_ON
from homeassistant.core import HomeAssistant

from bridge import command, forwarded, register_entity

UID = "td-app1-remote-tv"
ENTITY_ID = "remote.app_device_tv"

BASE = {
    "name": "TV",
    "is_on": False,
    "activity_list": ["Watch TV", "Listen"],
    "current_activity": "Listen",
    "supported_features": ["activity", "learn_command", "delete_command"],
}


async def register(hass: HomeAssistant, ws, **props) -> int:
    sub_id = await register_entity(ws, "remote", UID, {**BASE, **props})
    await hass.async_block_till_done()
    return sub_id


async def test_state_and_activities(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, is_on=True)
    state = hass.states.get(ENTITY_ID)
    assert state.state == STATE_ON
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == (
        RemoteEntityFeature.ACTIVITY | RemoteEntityFeature.LEARN_COMMAND | RemoteEntityFeature.DELETE_COMMAND
    )
    assert state.attributes["activity_list"] == ["Watch TV", "Listen"]
    assert state.attributes["current_activity"] == "Listen"


async def test_state_update(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    assert hass.states.get(ENTITY_ID).state == STATE_OFF
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="remote",
        ha_properties={**BASE, "is_on": True, "current_activity": "Watch TV"},
    )
    assert msg["success"], msg
    await hass.async_block_till_done()
    state = hass.states.get(ENTITY_ID)
    assert (state.state, state.attributes["current_activity"]) == (STATE_ON, "Watch TV")


async def test_no_features_without_properties(hass: HomeAssistant, ws) -> None:
    sub_id = await register_entity(ws, "remote", UID, {"name": "TV", "is_on": None, "supported_features": []})
    assert sub_id
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).state == "unknown"


@pytest.mark.parametrize(
    ("service", "data", "forwarded_as"),
    [
        ("turn_on", {}, ("turn_on", {})),
        ("turn_on", {"activity": "Watch TV"}, ("turn_on", {"activity": "Watch TV"})),
        ("turn_off", {}, ("turn_off", {})),
        ("toggle", {}, ("turn_on", {})),
        (
            "send_command",
            {"command": ["power", "mute"], "device": "tv", "num_repeats": 2, "delay_secs": 0.5, "hold_secs": 1},
            ("send_command", {"command": ["power", "mute"], "device": "tv", "num_repeats": 2, "delay_secs": 0.5, "hold_secs": 1}),
        ),
        ("learn_command", {"device": "tv", "command": ["power"]}, ("learn_command", {"device": "tv", "command": ["power"]})),
        ("delete_command", {"device": "tv", "command": ["power"]}, ("delete_command", {"device": "tv", "command": ["power"]})),
    ],
)
async def test_services_are_forwarded(hass: HomeAssistant, ws, service, data, forwarded_as) -> None:
    await register(hass, ws)
    event = await forwarded(hass, ws, "remote", service, ENTITY_ID, **data)
    assert (event["service"], event["data"]) == forwarded_as
