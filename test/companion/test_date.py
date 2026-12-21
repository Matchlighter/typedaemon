"""Dates through the entity bridge: native_value in, HA's date.set_value forwarded to TypeDaemon."""

from homeassistant.core import HomeAssistant

from bridge import command, forwarded, register_entity

UID = "td-app1-date-when"
ENTITY_ID = "date.app_device_when"


async def register(hass: HomeAssistant, ws, **props) -> int:
    sub_id = await register_entity(ws, "date", UID, {"name": "When", **props})
    await hass.async_block_till_done()
    return sub_id


async def test_value_is_the_state(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, native_value="2026-12-16")
    assert hass.states.get(ENTITY_ID).state == "2026-12-16"


async def test_no_value_is_unknown(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, native_value=None)
    assert hass.states.get(ENTITY_ID).state == "unknown"


async def test_update(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, native_value="2026-12-16")
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="date",
        ha_properties={"name": "When", "native_value": "2027-01-01"},
    )
    assert msg["success"], msg
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).state == "2027-01-01"


async def test_set_value_is_forwarded_as_iso_date(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, native_value="2026-12-16")
    event = await forwarded(hass, ws, "date", "set_value", ENTITY_ID, date="2027-02-28")
    assert (event["service"], event["data"]) == ("set_value", {"value": "2027-02-28"})


async def test_invalid_value_is_rejected(hass: HomeAssistant, ws) -> None:
    for value in ("not a date", "2026-12-16T07:30:00+00:00"):
        msg = await command(
            ws, "typedaemon/entity/register", unique_id=UID, domain="date",
            ha_properties={"name": "When", "native_value": value},
        )
        assert msg["error"]["code"] == "invalid_format"
