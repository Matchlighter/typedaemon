"""Tag scans through the integration: `typedaemon/tag/scan` reports to HA's tag component."""

from homeassistant.components.tag import DOMAIN as TAG_DOMAIN, TAG_ID
from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.helpers import device_registry as dr
from homeassistant.setup import async_setup_component

from bridge import DEVICE, command


def scanned_events(hass: HomeAssistant) -> list[Event]:
    events: list[Event] = []

    @callback
    def record(event: Event) -> None:
        events.append(event)

    hass.bus.async_listen("tag_scanned", record)
    return events


async def test_scan_fires_tag_scanned(hass: HomeAssistant, ws) -> None:
    assert await async_setup_component(hass, TAG_DOMAIN, {})
    events = scanned_events(hass)

    msg = await command(ws, "typedaemon/tag/scan", tag_id="04A1B2", device=DEVICE)
    assert msg["success"], msg
    await hass.async_block_till_done()

    (device,) = list(dr.async_get(hass).devices)
    assert device.identifiers == {("typedaemon", "td-app1")}
    assert [e.data for e in events] == [{TAG_ID: "04A1B2", "name": None, "device_id": device.id}]


async def test_scan_without_device(hass: HomeAssistant, ws) -> None:
    assert await async_setup_component(hass, TAG_DOMAIN, {})
    events = scanned_events(hass)
    msg = await command(ws, "typedaemon/tag/scan", tag_id="04A1B2")
    assert msg["success"], msg
    await hass.async_block_till_done()
    assert [e.data["device_id"] for e in events] == [None]


async def test_scan_fails_without_the_tag_component(hass: HomeAssistant, ws) -> None:
    msg = await command(ws, "typedaemon/tag/scan", tag_id="04A1B2", device=DEVICE)
    assert msg["error"]["code"] == "home_assistant_error"
