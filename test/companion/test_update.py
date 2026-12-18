"""Update entities through the entity bridge: HA properties in, HA's install service forwarded to TypeDaemon."""

import pytest

from homeassistant.components.update import UpdateDeviceClass, UpdateEntityFeature
from homeassistant.const import ATTR_SUPPORTED_FEATURES, STATE_OFF, STATE_ON
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError

from bridge import call_service, command, forwarded, register_entity

UID = "td-app1-update-fw"
ENTITY_ID = "update.app_device_fw"

FULL = {
    "name": "Fw",
    "device_class": "firmware",
    "installed_version": "1.0",
    "latest_version": "1.1",
    "title": "Firmware",
    "release_summary": "Fixes",
    "release_url": "http://x",
    "entity_picture": "http://p",
    "update_percentage": None,
    "in_progress": False,
    "display_precision": 1,
    "supported_features": ["progress", "install"],
}


async def register(hass: HomeAssistant, ws, **props) -> int:
    sub_id = await register_entity(ws, "update", UID, {**FULL, **props})
    await hass.async_block_till_done()
    return sub_id


async def test_properties_and_features(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    state = hass.states.get(ENTITY_ID)
    assert state.state == STATE_ON
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == UpdateEntityFeature.PROGRESS | UpdateEntityFeature.INSTALL
    assert state.attributes["device_class"] == UpdateDeviceClass.FIRMWARE
    assert (state.attributes["installed_version"], state.attributes["latest_version"]) == ("1.0", "1.1")
    assert state.attributes["title"] == "Firmware"
    assert state.attributes["release_url"] == "http://x"
    assert state.attributes["entity_picture"] == "http://p"
    assert state.attributes["display_precision"] == 1


async def test_minimal(hass: HomeAssistant, ws) -> None:
    await register_entity(
        ws, "update", UID,
        {"name": "Fw", "installed_version": "1.0", "latest_version": "1.0", "in_progress": False, "supported_features": ["progress"]},
    )
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).state == STATE_OFF


async def test_install_is_forwarded(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    event = await forwarded(hass, ws, "update", "install", ENTITY_ID)
    assert event["service"] == "install"


async def test_install_is_refused_without_the_feature(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, supported_features=["progress"])
    with pytest.raises(HomeAssistantError):
        await call_service(hass, "update", "install", ENTITY_ID)


async def test_update(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="update",
        ha_properties={**FULL, "installed_version": "1.1", "in_progress": True, "update_percentage": 30},
    )
    assert msg["success"], msg
    await hass.async_block_till_done()
    state = hass.states.get(ENTITY_ID)
    assert state.state == STATE_OFF
    assert state.attributes["update_percentage"] == 30


@pytest.mark.parametrize("props", [{"supported_features": ["fly"]}, {"device_class": "toaster"}])
async def test_invalid_enum_values_rejected(hass: HomeAssistant, ws, props) -> None:
    msg = await command(ws, "typedaemon/entity/register", unique_id=UID, domain="update", ha_properties={**FULL, **props})
    assert msg["error"]["code"] == "invalid_format"
    assert hass.states.get(ENTITY_ID) is None

    await register(hass, ws)
    msg = await command(ws, "typedaemon/entity/update", unique_id=UID, domain="update", ha_properties={**FULL, **props})
    assert msg["error"]["code"] == "invalid_format"


async def test_version_and_backup_are_forwarded_with_the_features(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, supported_features=["progress", "install", "specific_version", "backup"])
    state = hass.states.get(ENTITY_ID)
    features = UpdateEntityFeature.PROGRESS | UpdateEntityFeature.INSTALL | UpdateEntityFeature.SPECIFIC_VERSION | UpdateEntityFeature.BACKUP
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == features
    event = await forwarded(hass, ws, "update", "install", ENTITY_ID, version="1.0.5", backup=True)
    assert event["data"] == {"version": "1.0.5", "backup": True}
