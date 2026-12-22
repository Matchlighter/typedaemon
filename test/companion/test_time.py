"""Times through the entity bridge: native_value in, HA's time.set_value forwarded to TypeDaemon."""

from homeassistant.core import HomeAssistant

from bridge import command, forwarded, register_entity

UID = "td-app1-time-when"
ENTITY_ID = "time.app_device_when"


async def register(hass: HomeAssistant, ws, **props) -> int:
    sub_id = await register_entity(ws, "time", UID, {"name": "When", **props})
    await hass.async_block_till_done()
    return sub_id


async def test_value_is_the_state(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, native_value="07:30:00")
    assert hass.states.get(ENTITY_ID).state == "07:30:00"


async def test_no_value_is_unknown(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, native_value=None)
    assert hass.states.get(ENTITY_ID).state == "unknown"


async def test_update(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, native_value="07:30:00")
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="time",
        ha_properties={"name": "When", "native_value": "08:00:00"},
    )
    assert msg["success"], msg
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).state == "08:00:00"


async def test_set_value_is_forwarded_as_iso_time(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, native_value="07:30:00")
    event = await forwarded(hass, ws, "time", "set_value", ENTITY_ID, time="21:15:00")
    assert (event["service"], event["data"]) == ("set_value", {"value": "21:15:00"})


async def test_invalid_value_is_rejected(hass: HomeAssistant, ws) -> None:
    for value in ("not a time", "25:99:00"):
        msg = await command(
            ws, "typedaemon/entity/register", unique_id=UID, domain="time",
            ha_properties={"name": "When", "native_value": value},
        )
        assert msg["error"]["code"] == "invalid_format"
