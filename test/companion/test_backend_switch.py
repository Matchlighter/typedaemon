"""Switching an entity between TypeDaemon's MQTT and integration backends keeps its HA identity (entity_id, user
customizations, history)."""

import json
from unittest.mock import patch

import pytest

from homeassistant.const import STATE_ON
from homeassistant.core import HomeAssistant
from homeassistant.helpers import area_registry as ar, device_registry as dr, entity_registry as er
from homeassistant.setup import async_setup_component
from pytest_homeassistant_custom_component.common import async_fire_mqtt_message

from bridge import DEVICE, command, register_entity

DOMAIN = "typedaemon"
UID = "td-app1-switch-pump"
ENTITY_ID = "switch.app_device_pump"
DISCOVERY_TOPIC = f"homeassistant/switch/{UID}/config"


@pytest.fixture
def expected_lingering_timers() -> bool:
    """MQTT's client leaves its periodic timer behind; HA's own MQTT tests allow lingering timers too (the plugin's
    default for `tests/components/mqtt`)."""
    return True


@pytest.fixture
async def mqtt(hass: HomeAssistant, mqtt_mock):
    return mqtt_mock


def discover_mqtt(hass: HomeAssistant) -> None:
    """Publish the discovery TypeDaemon's MQTT backend sends for the pump"""
    payload = {
        "name": "Pump",
        "unique_id": UID,
        "command_topic": f"td/{UID}/cmd",
        "state_topic": f"td/{UID}/state",
        "device": {"name": DEVICE["name"], "identifiers": DEVICE["identifiers"]},
    }
    async_fire_mqtt_message(hass, DISCOVERY_TOPIC, json.dumps(payload), retain=True)


def customize(hass: HomeAssistant, **extra) -> str:
    """User customizations of the entity; returns the area id. The area is set on the entity's device."""
    registry = er.async_get(hass)
    area = ar.async_get(hass).async_create("Pool house")
    entry = registry.async_get(ENTITY_ID)
    dr.async_get(hass).async_update_device(entry.device_id, area_id=area.id)
    registry.async_update_entity(ENTITY_ID, name="My pump", labels={"pool"}, **extra)
    return area.id


def assert_customized(entry: er.RegistryEntry, area_id: str) -> None:
    assert entry.entity_id == ENTITY_ID
    assert entry.name == "My pump"
    assert entry.labels == {"pool"}
    assert entry.area_id == area_id  # Kept on the entity: it moves to another device


def entity_ids(hass: HomeAssistant) -> list[str]:
    return [e.entity_id for e in er.async_get(hass).entities.values() if e.unique_id == UID]


async def test_mqtt_entity_moves_to_the_integration(hass: HomeAssistant, mqtt, ws) -> None:
    discover_mqtt(hass)
    await hass.async_block_till_done()
    old_device_id = er.async_get(hass).async_get(ENTITY_ID).device_id
    area_id = customize(hass)

    await register_entity(ws, "switch", UID, {"name": "Pump", "is_on": True})
    await hass.async_block_till_done()

    entry = er.async_get(hass).async_get(ENTITY_ID)
    assert entry.platform == DOMAIN
    assert entry.config_entry_id == hass.config_entries.async_entries(DOMAIN)[0].entry_id
    assert_customized(entry, area_id)
    assert hass.states.get(ENTITY_ID).state == STATE_ON
    assert entity_ids(hass) == [ENTITY_ID]
    # The emptied MQTT device is gone; the entity is on the integration's
    assert dr.async_get(hass).async_get(old_device_id) is None
    assert entry.device_id is not None

    # TypeDaemon then clears the MQTT discovery topic: the moved entity stays
    async_fire_mqtt_message(hass, DISCOVERY_TOPIC, "", retain=True)
    await hass.async_block_till_done()
    assert er.async_get(hass).async_get(ENTITY_ID).platform == DOMAIN
    assert hass.states.get(ENTITY_ID).state == STATE_ON
    assert entity_ids(hass) == [ENTITY_ID]  # No switch.app_device_pump_2


async def test_disabled_mqtt_entity_moves_disabled(hass: HomeAssistant, mqtt, ws) -> None:
    discover_mqtt(hass)
    await hass.async_block_till_done()
    area_id = customize(hass, disabled_by=er.RegistryEntryDisabler.USER)
    await hass.async_block_till_done()

    await register_entity(ws, "switch", UID, {"name": "Pump", "is_on": True})
    await hass.async_block_till_done()

    entry = er.async_get(hass).async_get(ENTITY_ID)
    assert entry.platform == DOMAIN
    assert entry.disabled_by is er.RegistryEntryDisabler.USER
    assert_customized(entry, area_id)
    assert hass.states.get(ENTITY_ID) is None
    assert entity_ids(hass) == [ENTITY_ID]

    async_fire_mqtt_message(hass, DISCOVERY_TOPIC, "", retain=True)
    await hass.async_block_till_done()
    assert er.async_get(hass).async_get(ENTITY_ID).platform == DOMAIN


async def test_integration_entity_released_to_mqtt(hass: HomeAssistant, mqtt, ws) -> None:
    sub = await register_entity(ws, "switch", UID, {"name": "Pump", "is_on": True})
    await hass.async_block_till_done()
    area_id = customize(hass)
    # TypeDaemon re-registers the entity over MQTT: it ends the registration, then releases the entity
    await command(ws, "unsubscribe_events", subscription=sub)

    msg = await command(ws, "typedaemon/entity/release", unique_id=UID, domain="switch", to="mqtt")
    assert msg["success"], msg
    discover_mqtt(hass)
    await hass.async_block_till_done()

    entry = er.async_get(hass).async_get(ENTITY_ID)
    assert entry.platform == "mqtt"
    assert_customized(entry, area_id)
    assert entity_ids(hass) == [ENTITY_ID]

    # Autoclean of the old integration entity then leaves the MQTT one alone
    msg = await command(ws, "typedaemon/entity/remove", unique_id=UID, domain="switch")
    assert msg["success"], msg
    await hass.async_block_till_done()
    assert er.async_get(hass).async_get(ENTITY_ID).platform == "mqtt"


async def test_release_without_an_integration_entity_does_nothing(hass: HomeAssistant, mqtt, ws) -> None:
    msg = await command(ws, "typedaemon/entity/release", unique_id=UID, domain="switch", to="mqtt")
    assert msg["success"], msg


async def test_release_without_mqtt_fails(hass: HomeAssistant, ws) -> None:
    await register_entity(ws, "switch", UID, {"name": "Pump"})
    await hass.async_block_till_done()
    msg = await command(ws, "typedaemon/entity/release", unique_id=UID, domain="switch", to="mqtt")
    assert not msg["success"]
    assert msg["error"]["code"] == "not_found"
    assert er.async_get(hass).async_get(ENTITY_ID).platform == DOMAIN


async def test_move_fails_if_the_loaded_entity_cant_be_unloaded(hass: HomeAssistant, mqtt, ws) -> None:
    discover_mqtt(hass)
    await hass.async_block_till_done()

    with patch("custom_components.typedaemon.backend_switch.async_get_platforms", return_value=[]):
        msg = await command(ws, "typedaemon/entity/register", unique_id=UID, domain="switch", device=DEVICE, ha_properties={})
    assert not msg["success"]
    assert "Can't unload" in msg["error"]["message"]
    assert er.async_get(hass).async_get(ENTITY_ID).platform == "mqtt"


async def test_mqtt_device_trigger_switched_to_the_integration(hass: HomeAssistant, mqtt, ws) -> None:
    """A device trigger has no registry entry to move: the integration's lists on its own device, and TypeDaemon then
    clears the MQTT one's discovery. (HA's MQTT keeps listing a removed trigger on its device until restarted.)"""
    assert await async_setup_component(hass, "device_automation", {})
    topic = "homeassistant/device_automation/td-app1-press/config"
    payload = {
        "automation_type": "trigger", "topic": "td/press", "type": "button_short_press", "subtype": "button_1",
        "device": {"name": DEVICE["name"], "identifiers": DEVICE["identifiers"]},
    }
    async_fire_mqtt_message(hass, topic, json.dumps(payload), retain=True)
    await hass.async_block_till_done()
    devices = dr.async_get(hass)

    await register_entity(ws, "device_automation", "td-app1-press", {"type": "button_short_press", "subtype": "button_1"})
    async_fire_mqtt_message(hass, topic, "", retain=True)
    await hass.async_block_till_done()

    (device,) = devices.async_get_devices(identifiers={(DOMAIN, "td-app1")})
    msg = await command(ws, "device_automation/trigger/list", device_id=device.id)
    assert msg["success"], msg
    assert [(t["domain"], t["type"]) for t in msg["result"]] == [(DOMAIN, "button_short_press")]
