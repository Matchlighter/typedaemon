"""Locks through the entity bridge."""

import pytest

from homeassistant.components.lock import LockEntityFeature, LockState
from homeassistant.const import ATTR_SUPPORTED_FEATURES
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError

from bridge import call_service, command, forwarded, register_entity

UID = "td-app1-lock-door"
ENTITY_ID = "lock.app_device_door"

BASE = {"name": "Door", "supported_features": ["open"]}


async def register(hass: HomeAssistant, ws, **props) -> int:
    sub_id = await register_entity(ws, "lock", UID, {**BASE, "is_locked": False, **props})
    await hass.async_block_till_done()
    return sub_id


@pytest.mark.parametrize(
    ("props", "expected"),
    [
        ({"is_locked": True}, LockState.LOCKED),
        ({"is_locked": False}, LockState.UNLOCKED),
        ({"is_locked": None}, "unknown"),
        ({"is_locked": False, "is_locking": True}, LockState.LOCKING),
        ({"is_locked": False, "is_unlocking": True}, LockState.UNLOCKING),
        ({"is_locked": False, "is_jammed": True}, LockState.JAMMED),
        ({"is_locked": False, "is_open": True}, LockState.OPEN),
        ({"is_locked": False, "is_opening": True}, LockState.OPENING),
    ],
)
async def test_state(hass: HomeAssistant, ws, props, expected) -> None:
    await register(hass, ws, **props)
    assert hass.states.get(ENTITY_ID).state == expected


async def test_features(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    assert hass.states.get(ENTITY_ID).attributes[ATTR_SUPPORTED_FEATURES] == LockEntityFeature.OPEN


@pytest.mark.parametrize(
    ("service", "forwarded_as"),
    [("lock", "lock"), ("unlock", "unlock"), ("open", "open")],
)
async def test_services_are_forwarded(hass: HomeAssistant, ws, service, forwarded_as) -> None:
    await register(hass, ws)
    event = await forwarded(hass, ws, "lock", service, ENTITY_ID)
    assert (event["service"], event["data"]) == (forwarded_as, {})


async def test_code_is_forwarded_and_checked_against_code_format(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, code_format=r"^\d{4}$")
    event = await forwarded(hass, ws, "lock", "unlock", ENTITY_ID, code="1234")
    assert event["data"] == {"code": "1234"}
    with pytest.raises(ServiceValidationError):
        await call_service(hass, "lock", "unlock", ENTITY_ID, code="nope")


async def test_open_refused_without_the_feature(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, supported_features=[])
    with pytest.raises(HomeAssistantError):
        await call_service(hass, "lock", "open", ENTITY_ID)


async def test_state_update(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="lock",
        ha_properties={**BASE, "is_locked": True},
    )
    assert msg["success"], msg
    await hass.async_block_till_done()
    assert hass.states.get(ENTITY_ID).state == LockState.LOCKED


async def test_invalid_supported_features_rejected(hass: HomeAssistant, ws) -> None:
    msg = await command(
        ws, "typedaemon/entity/register", unique_id=UID, domain="lock",
        ha_properties={**BASE, "supported_features": ["teleport"]},
    )
    assert msg["error"]["code"] == "invalid_format"
