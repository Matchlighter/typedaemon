"""Event entities through the entity bridge: fired with typedaemon/entity/fire."""

import pytest

from homeassistant.core import HomeAssistant

from bridge import command, register_entity

UID = "td-app1-event-doorbell"
ENTITY_ID = "event.app_device_doorbell"
PROPS = {"name": "Doorbell", "event_types": ["press", "hold"], "device_class": "doorbell"}


async def register(hass: HomeAssistant, ws, **props) -> None:
    await register_entity(ws, "event", UID, {**PROPS, **props})
    await hass.async_block_till_done()


async def fire(hass: HomeAssistant, ws, **data):
    msg = await command(ws, "typedaemon/entity/fire", unique_id=UID, domain="event", **data)
    await hass.async_block_till_done()
    return msg


async def test_properties(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    state = hass.states.get(ENTITY_ID)
    assert state.state == "unknown"
    assert state.attributes["event_types"] == ["press", "hold"]
    assert state.attributes["device_class"] == "doorbell"


async def test_fire_triggers_the_event(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    assert (await fire(hass, ws, event_type="press"))["success"]
    state = hass.states.get(ENTITY_ID)
    assert state.state != "unknown"
    assert state.attributes["event_type"] == "press"


async def test_fire_with_attributes(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    assert (await fire(hass, ws, event_type="hold", event_attributes={"seconds": 3}))["success"]
    assert hass.states.get(ENTITY_ID).attributes["seconds"] == 3


async def test_unknown_event_type_refused(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    msg = await fire(hass, ws, event_type="kick")
    assert msg["error"]["code"] == "home_assistant_error"
    assert hass.states.get(ENTITY_ID).state == "unknown"


@pytest.mark.parametrize("data", [{}, {"event_type": "press"}])
async def test_fire_unregistered_or_without_type(hass: HomeAssistant, ws, data) -> None:
    if data:
        msg = await fire(hass, ws, **data)
    else:
        await register(hass, ws)
        msg = await fire(hass, ws)
    assert msg["error"]["code"] == "not_found"


async def test_event_types_follow_updates(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="event",
        ha_properties={**PROPS, "event_types": ["press", "kick"]},
    )
    assert msg["success"]
    assert (await fire(hass, ws, event_type="kick"))["success"]
