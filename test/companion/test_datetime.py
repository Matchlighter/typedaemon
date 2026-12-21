"""Datetimes through the entity bridge: native_value in, HA's datetime.set_value forwarded to TypeDaemon."""

from homeassistant.core import HomeAssistant

from bridge import command, forwarded, register_entity

UID = "td-app1-datetime-when"
ENTITY_ID = "datetime.app_device_when"


async def register(hass: HomeAssistant, ws, **props) -> int:
    sub_id = await register_entity(ws, "datetime", UID, {"name": "When", **props})
    await hass.async_block_till_done()
    return sub_id


async def test_value_is_the_state_in_utc(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, native_value="2026-12-16T02:30:00-05:00")
    assert hass.states.get(ENTITY_ID).state == "2026-12-16T07:30:00+00:00"


async def test_no_value_is_unknown(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, native_value=None)
    assert hass.states.get(ENTITY_ID).state == "unknown"


async def test_update(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, native_value="2026-12-16T07:30:00.000Z")
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="datetime",
        ha_properties={"name": "When", "native_value": "2026-12-17T08:00:00.000Z"},
    )
    assert msg["success"], msg
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).state == "2026-12-17T08:00:00+00:00"


async def test_set_value_is_forwarded_as_iso_datetime(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, native_value="2026-12-16T07:30:00.000Z")
    event = await forwarded(hass, ws, "datetime", "set_value", ENTITY_ID, datetime="2026-12-16T07:30:00+00:00")
    assert (event["service"], event["data"]) == ("set_value", {"value": "2026-12-16T07:30:00+00:00"})


async def test_invalid_value_is_rejected(hass: HomeAssistant, ws) -> None:
    for value in ("not a datetime", "2026-13-40T00:00:00Z", 5):
        msg = await command(
            ws, "typedaemon/entity/register", unique_id=UID, domain="datetime",
            ha_properties={"name": "When", "native_value": value},
        )
        assert msg["error"]["code"] == "invalid_format"
