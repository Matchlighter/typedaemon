"""Tests for TypeDaemon's device descriptions: kind (`entry_type`) and parent (`via_device`)."""

import importlib

from homeassistant.components.tag import DOMAIN as TAG_DOMAIN
from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.setup import async_setup_component

from bridge import DEVICE, command, register_entity

DOMAIN = "typedaemon"
SERVICE = {**DEVICE, "entry_type": "service"}
PUMP = {"name": "Pump", "identifiers": ["td-app1-dev-pump"], "entry_type": "device", "via_device": SERVICE}


def device_of(hass: HomeAssistant, entity_id: str) -> dr.DeviceEntry:
    return dr.async_get(hass).async_get(er.async_get(hass).async_get(entity_id).device_id)


async def test_service_device(hass: HomeAssistant, ws) -> None:
    await register_entity(ws, "switch", "td-app1-switch-a", {"name": "A", "is_on": False}, device=SERVICE)
    await hass.async_block_till_done()
    device = device_of(hass, "switch.app_device_a")
    assert device.entry_type is dr.DeviceEntryType.SERVICE
    assert (DOMAIN, "td-app1") in device.identifiers


async def test_device_flips_between_kinds_in_place(hass: HomeAssistant, ws) -> None:
    await register_entity(ws, "switch", "td-app1-switch-a", {"name": "A", "is_on": False}, device={**DEVICE, "entry_type": "device"})
    await hass.async_block_till_done()
    before = device_of(hass, "switch.app_device_a")
    assert before.entry_type is None

    await register_entity(ws, "switch", "td-app1-switch-a", {"name": "A", "is_on": False}, device=SERVICE)
    await hass.async_block_till_done()
    after = dr.async_get(hass).async_get(before.id)
    assert after.entry_type is dr.DeviceEntryType.SERVICE


async def test_device_without_entry_type_keeps_its_kind(hass: HomeAssistant, ws) -> None:
    await register_entity(ws, "switch", "td-app1-switch-a", {"name": "A", "is_on": False}, device=SERVICE)
    await register_entity(ws, "switch", "td-app1-switch-b", {"name": "B", "is_on": False}, device=DEVICE)
    await hass.async_block_till_done()
    assert device_of(hass, "switch.app_device_b").entry_type is dr.DeviceEntryType.SERVICE


async def test_parent_is_created_and_linked(hass: HomeAssistant, ws) -> None:
    await register_entity(ws, "switch", "td-app1-switch-a", {"name": "A", "is_on": False}, device=PUMP)
    await hass.async_block_till_done()
    pump = device_of(hass, "switch.pump_a")
    parent = dr.async_get(hass).async_get(pump.via_device_id)
    assert (DOMAIN, "td-app1") in parent.identifiers
    assert parent.entry_type is dr.DeviceEntryType.SERVICE
    assert pump.entry_type is None


async def test_parent_chain_is_created_outermost_first(hass: HomeAssistant, ws) -> None:
    leaf = {"name": "Leaf", "identifiers": ["td-app1-dev-leaf"], "entry_type": "device", "via_device": PUMP}
    await register_entity(ws, "switch", "td-app1-switch-a", {"name": "A", "is_on": False}, device=leaf)
    await hass.async_block_till_done()
    registry = dr.async_get(hass)
    leaf_dev = device_of(hass, "switch.leaf_a")
    pump = registry.async_get(leaf_dev.via_device_id)
    assert (DOMAIN, "td-app1-dev-pump") in pump.identifiers
    assert (DOMAIN, "td-app1") in registry.async_get(pump.via_device_id).identifiers


async def test_plain_via_device_identifier_is_ignored(hass: HomeAssistant, ws) -> None:
    # MQTT-schema via_device names any device: only TypeDaemon's own parent descriptions are linked
    plain = {"name": "Pump", "identifiers": ["pump-1"], "via_device": "zigbee-hub"}
    await register_entity(ws, "switch", "td-app1-switch-b", {"name": "B", "is_on": False}, device=plain)
    await hass.async_block_till_done()
    assert device_of(hass, "switch.pump_b").via_device_id is None


async def test_invalid_parent_fails_the_registration(hass: HomeAssistant, ws) -> None:
    bad = {**PUMP, "via_device": {**SERVICE, "configuration_url": "not a url"}}
    msg = await command(ws, "typedaemon/entity/register", unique_id="td-app1-switch-a", domain="switch", device=bad, ha_properties={"name": "A", "is_on": False})
    assert not msg["success"]
    assert msg["error"]["code"] == "invalid_format"
    assert hass.states.get("switch.pump_a") is None


async def test_tag_scan_creates_the_parent(hass: HomeAssistant, ws) -> None:
    assert await async_setup_component(hass, TAG_DOMAIN, {})
    msg = await command(ws, "typedaemon/tag/scan", tag_id="04A1", device=PUMP)
    assert msg["success"], msg
    entry_id = hass.config_entries.async_entries(DOMAIN)[0].entry_id
    pump = dr.async_get(hass).async_get_device_by_identifier((DOMAIN, "td-app1-dev-pump"), entry_id)
    assert pump.via_device_id is not None


async def remove_entity(ws, unique_id: str, domain: str = "switch") -> None:
    assert (await command(ws, "typedaemon/entity/remove", unique_id=unique_id, domain=domain))["success"]


def device_by_identifier(hass: HomeAssistant, identifier: str) -> dr.DeviceEntry | None:
    entry_id = hass.config_entries.async_entries(DOMAIN)[0].entry_id
    return dr.async_get(hass).async_get_device_by_identifier((DOMAIN, identifier), entry_id)


async def test_removing_the_last_entity_removes_the_device_and_empty_parents(hass: HomeAssistant, ws) -> None:
    leaf = {"name": "Leaf", "identifiers": ["td-app1-dev-leaf"], "entry_type": "device", "via_device": PUMP}
    await register_entity(ws, "switch", "td-app1-switch-a", {"name": "A", "is_on": False}, device=leaf)
    await hass.async_block_till_done()
    await remove_entity(ws, "td-app1-switch-a")
    await hass.async_block_till_done()
    for identifier in ("td-app1-dev-leaf", "td-app1-dev-pump", "td-app1"):
        assert device_by_identifier(hass, identifier) is None, identifier


async def test_a_device_with_entities_or_children_stays(hass: HomeAssistant, ws) -> None:
    await register_entity(ws, "switch", "td-app1-switch-a", {"name": "A", "is_on": False}, device=PUMP)
    await register_entity(ws, "switch", "td-app1-switch-b", {"name": "B", "is_on": False}, device=PUMP)
    await register_entity(ws, "switch", "td-app1-switch-c", {"name": "C", "is_on": False}, device=SERVICE)
    await hass.async_block_till_done()

    await remove_entity(ws, "td-app1-switch-a")
    assert device_by_identifier(hass, "td-app1-dev-pump") is not None
    await remove_entity(ws, "td-app1-switch-c")
    # The service device has no entity left, but the pump is still connected through it
    assert device_by_identifier(hass, "td-app1") is not None

    await remove_entity(ws, "td-app1-switch-b")
    assert device_by_identifier(hass, "td-app1-dev-pump") is None
    assert device_by_identifier(hass, "td-app1") is None


async def test_removing_a_trigger_removes_its_empty_parents(hass: HomeAssistant, ws) -> None:
    await register_entity(ws, "device_automation", "td-app1-device_automation-t", {"type": "pressed"}, device=PUMP)
    await remove_entity(ws, "td-app1-device_automation-t", "device_automation")
    assert device_by_identifier(hass, "td-app1-dev-pump") is None
    assert device_by_identifier(hass, "td-app1") is None


async def test_the_user_can_delete_only_an_empty_device(hass: HomeAssistant, ws) -> None:
    await register_entity(ws, "switch", "td-app1-switch-a", {"name": "A", "is_on": False}, device=PUMP)
    await hass.async_block_till_done()
    entry = hass.config_entries.async_entries(DOMAIN)[0]
    component = importlib.import_module("custom_components.typedaemon")
    pump = device_by_identifier(hass, "td-app1-dev-pump")
    assert not await component.async_remove_config_entry_device(hass, entry, pump)

    # Left empty before TypeDaemon pruned devices
    er.async_get(hass).async_update_entity("switch.pump_a", device_id=None)
    assert await component.async_remove_config_entry_device(hass, entry, pump)
