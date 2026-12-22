"""Geolocation events through the entity bridge."""

from homeassistant.core import HomeAssistant

from bridge import command, register_entity

UID = "td-app1-geo_location-quake"
ENTITY_ID = "geo_location.app_device_quake"
PROPS = {"name": "Quake", "source": "my_feed", "unit_of_measurement": "km", "distance": 12.34, "latitude": 1.5, "longitude": 2.5}


async def test_distance_is_the_state(hass: HomeAssistant, ws) -> None:
    await register_entity(ws, "geo_location", UID, PROPS)
    await hass.async_block_till_done()
    state = hass.states.get(ENTITY_ID)
    assert state.state == "12.3"
    attrs = state.attributes
    assert (attrs["source"], attrs["latitude"], attrs["longitude"], attrs["unit_of_measurement"]) == ("my_feed", 1.5, 2.5, "km")


async def test_unknown_distance_and_updates(hass: HomeAssistant, ws) -> None:
    await register_entity(ws, "geo_location", UID, {**PROPS, "distance": None, "latitude": None, "longitude": None})
    await hass.async_block_till_done()
    state = hass.states.get(ENTITY_ID)
    assert state.state == "unknown"
    assert "latitude" not in state.attributes

    msg = await command(ws, "typedaemon/entity/update", unique_id=UID, domain="geo_location", ha_properties=PROPS)
    assert msg["success"], msg
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).state == "12.3"
