"""Tests for device triggers over the entity bridge (domain `device_automation`)."""

import pytest

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import device_registry as dr
from homeassistant.setup import async_setup_component

from bridge import DEVICE, command, register_entity

DOMAIN = "typedaemon"
UID = "td-app1-device_automation-press"


async def register(ws, **props):
    return await register_entity(ws, "device_automation", UID, {"type": "button_short_press", "subtype": "button_1", **props})


async def device_id(hass: HomeAssistant) -> str:
    entry_id = hass.config_entries.async_entries(DOMAIN)[0].entry_id
    return dr.async_get(hass).async_get_device_by_connection(("td_app", "app1"), entry_id).id


async def listed(ws, device_id: str) -> list[dict]:
    msg = await command(ws, "device_automation/trigger/list", device_id=device_id)
    assert msg["success"], msg
    return [t for t in msg["result"] if t["domain"] == DOMAIN]


async def fire(ws, unique_id=UID):
    return await command(ws, "typedaemon/entity/fire", unique_id=unique_id, domain="device_automation")


@pytest.fixture
async def automation_calls(hass: HomeAssistant, setup):
    assert await async_setup_component(hass, "device_automation", {})
    calls = []

    @callback
    def record(call):
        calls.append(call)

    hass.services.async_register("test", "automation", record)
    return calls


async def attach(hass: HomeAssistant, device_id: str, **trigger):
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "trigger": {"platform": "device", "domain": DOMAIN, "device_id": device_id, "type": "button_short_press", "subtype": "button_1", **trigger},
                "action": {"service": "test.automation", "data_template": {"trigger": "{{ trigger.description }}"}},
            }
        },
    )
    await hass.async_block_till_done()


async def test_register_lists_trigger_on_the_apps_device(hass: HomeAssistant, ws, automation_calls) -> None:
    await register(ws)
    dev = await device_id(hass)
    (trigger,) = await listed(ws, dev)
    assert {k: v for k, v in trigger.items() if k != "metadata"} == {
        "platform": "device", "domain": DOMAIN, "device_id": dev, "type": "button_short_press", "subtype": "button_1",
    }


async def test_subtype_is_optional(hass: HomeAssistant, ws, automation_calls) -> None:
    await register_entity(ws, "device_automation", UID, {"type": "knock"})
    (trigger,) = await listed(ws, await device_id(hass))
    assert trigger["type"] == "knock"
    assert "subtype" not in trigger


async def test_firing_runs_attached_automations(hass: HomeAssistant, ws, automation_calls) -> None:
    await register(ws)
    await attach(hass, await device_id(hass))

    assert (await fire(ws))["success"]
    await hass.async_block_till_done()
    assert len(automation_calls) == 1
    assert automation_calls[0].data["trigger"] == "button_short_press button_1"


async def test_firing_only_runs_matching_type_and_subtype(hass: HomeAssistant, ws, automation_calls) -> None:
    await register(ws)
    await attach(hass, await device_id(hass), subtype="button_2")
    await fire(ws)
    await hass.async_block_till_done()
    assert automation_calls == []


async def test_trigger_survives_disconnect(hass: HomeAssistant, setup, hass_ws_client, automation_calls) -> None:
    first = await hass_ws_client(hass)
    await register(first)
    await first.close()
    await hass.async_block_till_done()

    second = await hass_ws_client(hass)
    assert len(await listed(second, await device_id(hass))) == 1
    # Registering again (reconnect) just keeps it
    await register(second)
    assert len(await listed(second, await device_id(hass))) == 1


async def test_update_changes_type(hass: HomeAssistant, ws, automation_calls) -> None:
    await register(ws)
    msg = await command(ws, "typedaemon/entity/update", unique_id=UID, domain="device_automation", ha_properties={"type": "button_long_press"})
    assert msg["success"], msg
    (trigger,) = await listed(ws, await device_id(hass))
    assert trigger["type"] == "button_long_press"
    assert "subtype" not in trigger


async def test_remove_drops_trigger_and_idle_device(hass: HomeAssistant, ws, automation_calls) -> None:
    await register(ws)
    dev = await device_id(hass)
    await attach(hass, dev)

    assert (await command(ws, "typedaemon/entity/remove", unique_id=UID, domain="device_automation"))["success"]
    assert dr.async_get(hass).async_get(dev) is None
    # Removing again is fine; firing a removed trigger isn't
    assert (await command(ws, "typedaemon/entity/remove", unique_id=UID, domain="device_automation"))["success"]
    assert (await fire(ws))["error"]["code"] == "not_found"
    assert automation_calls == []


async def test_remove_keeps_device_with_entities(hass: HomeAssistant, ws, automation_calls) -> None:
    """The app's device stays while other entities use it; the trigger is gone from its list."""
    await register(ws)
    await register_entity(ws, "switch", "td-app1-switch-pump", {"name": "Pump", "is_on": False})
    dev = await device_id(hass)
    await command(ws, "typedaemon/entity/remove", unique_id=UID, domain="device_automation")
    assert dr.async_get(hass).async_get(dev) is not None
    assert await listed(ws, dev) == []


async def test_invalid_registrations(hass: HomeAssistant, ws, automation_calls) -> None:
    msg = await command(ws, "typedaemon/entity/register", unique_id=UID, domain="device_automation", device=DEVICE, ha_properties={})
    assert msg["error"]["code"] == "invalid_format"
    msg = await command(ws, "typedaemon/entity/register", unique_id=UID, domain="device_automation", device=None, ha_properties={"type": "x"})
    assert msg["error"]["code"] == "invalid_format"
    msg = await command(ws, "typedaemon/entity/update", unique_id="nope", domain="device_automation", ha_properties={"type": "x"})
    assert msg["error"]["code"] == "not_found"


async def test_fire_requires_trigger_domain(ws, setup) -> None:
    msg = await command(ws, "typedaemon/entity/fire", unique_id="x", domain="switch")
    assert msg["error"]["code"] == "not_found"


async def test_same_type_and_subtype_on_a_device_is_refused(hass: HomeAssistant, ws, automation_calls) -> None:
    await register(ws)
    msg = await command(
        ws, "typedaemon/entity/register", unique_id="td-app1-device_automation-other", domain="device_automation",
        device=DEVICE, ha_properties={"type": "button_short_press", "subtype": "button_1"},
    )
    assert not msg["success"]
    assert "clashes" in msg["error"]["message"]
    (trigger,) = await listed(ws, await device_id(hass))
    assert trigger["subtype"] == "button_1"
