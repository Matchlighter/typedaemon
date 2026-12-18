"""Cameras through the entity bridge: image, stream and still image properties in, HA's camera behaviour out."""

import base64
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
import respx

from homeassistant.components.camera import CameraEntityFeature, async_get_image
from homeassistant.const import ATTR_SUPPORTED_FEATURES, STATE_UNAVAILABLE
from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr, entity_registry as er

from bridge import command, register_entity

DOMAIN = "typedaemon"
UID = "td-app1-stream_camera-door"
ENTITY_ID = "camera.app_device_front_door"


def props(**extra):
    return {
        "name": "Front Door",
        "stream_source": "rtsp://cam/stream",
        "still_image_url": None,
        "supported_features": ["stream"],
        "extra_state_attributes": {},
        **extra,
    }


async def register(hass: HomeAssistant, ws, **extra) -> int:
    sub_id = await register_entity(ws, "camera", UID, props(**extra))
    await hass.async_block_till_done()
    return sub_id


async def update(hass: HomeAssistant, ws, **extra) -> None:
    msg = await command(ws, "typedaemon/entity/update", unique_id=UID, domain="camera", ha_properties=props(**extra))
    assert msg["success"], msg
    await hass.async_block_till_done()


def camera_entity(hass: HomeAssistant):
    return hass.data["camera"].get_entity(ENTITY_ID)


async def test_register_creates_streaming_camera(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, extra_state_attributes={"fps": 15})

    state = hass.states.get(ENTITY_ID)
    assert state is not None
    assert state.state != STATE_UNAVAILABLE
    assert state.attributes["fps"] == 15
    assert state.attributes[ATTR_SUPPORTED_FEATURES] == CameraEntityFeature.STREAM
    assert await camera_entity(hass).stream_source() == "rtsp://cam/stream"
    assert camera_entity(hass).use_stream_for_stills


async def test_camera_gets_a_device_mirroring_the_apps(hass: HomeAssistant, ws) -> None:
    # Devices are per config entry, so this is a TypeDaemon-integration twin of the app's MQTT device
    await register(hass, ws)

    entry_id = hass.config_entries.async_entries(DOMAIN)[0].entry_id
    device = dr.async_get(hass).async_get_device_by_connection(("td_app", "app1"), entry_id)
    assert device is not None
    assert device.name == "App Device"
    assert er.async_get(hass).async_get(ENTITY_ID).device_id == device.id


async def test_update_changes_stream_and_attributes(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, stream_source="rtsp://cam/old")
    await update(hass, ws, stream_source="http://cam/live.m3u8", extra_state_attributes={"quality": "hd"})

    assert await camera_entity(hass).stream_source() == "http://cam/live.m3u8"
    assert hass.states.get(ENTITY_ID).attributes["quality"] == "hd"


async def test_clearing_stream_source_drops_stream_feature(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    await update(hass, ws, stream_source=None, supported_features=[])

    assert hass.states.get(ENTITY_ID).attributes[ATTR_SUPPORTED_FEATURES] == 0
    assert await camera_entity(hass).stream_source() is None
    assert not camera_entity(hass).use_stream_for_stills


async def test_source_changes_reach_a_running_stream(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, stream_source="rtsp://cam/old")
    stream = MagicMock(stop=AsyncMock(), available=True)
    camera_entity(hass).stream = stream

    await update(hass, ws, stream_source="rtsp://cam/new")
    stream.update_source.assert_called_once_with("rtsp://cam/new")

    await update(hass, ws, stream_source=None, supported_features=[])
    stream.stop.assert_awaited_once()
    assert camera_entity(hass).stream is None


async def test_unchanged_source_leaves_a_running_stream_alone(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    stream = MagicMock(stop=AsyncMock(), available=True)
    camera_entity(hass).stream = stream

    await update(hass, ws, extra_state_attributes={"fps": 15})
    stream.update_source.assert_not_called()
    stream.stop.assert_not_awaited()


@respx.mock
async def test_still_image_url_is_used_for_snapshots(hass: HomeAssistant, ws) -> None:
    respx.get("http://cam/still.jpg").mock(return_value=httpx.Response(200, content=b"JPEG"))
    await register(hass, ws, still_image_url="http://cam/still.jpg")

    assert not camera_entity(hass).use_stream_for_stills
    assert (await async_get_image(hass, ENTITY_ID)).content == b"JPEG"


@pytest.mark.parametrize("features", [["stream", "warp_speed"], "stream"])
async def test_invalid_supported_features_rejected(hass: HomeAssistant, ws, features) -> None:
    msg = await command(
        ws, "typedaemon/entity/register", unique_id=UID, domain="camera",
        ha_properties=props(supported_features=features),
    )
    assert msg["error"]["code"] == "invalid_format"
    assert hass.states.get(ENTITY_ID) is None



async def test_pushed_image_is_served_as_the_still(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, image=base64.b64encode(b"JPEG1").decode())
    assert (await async_get_image(hass, ENTITY_ID)).content == b"JPEG1"
    # A pushed image beats grabbing stills from the stream
    assert not camera_entity(hass).use_stream_for_stills

    await update(hass, ws, image=base64.b64encode(b"JPEG2").decode())
    assert (await async_get_image(hass, ENTITY_ID)).content == b"JPEG2"


async def test_update_without_image_keeps_it_and_null_clears_it(hass: HomeAssistant, ws) -> None:
    # TypeDaemon sends the image only when it changes
    await register(hass, ws, image=base64.b64encode(b"JPEG1").decode())
    await update(hass, ws, extra_state_attributes={"fps": 15})
    assert (await async_get_image(hass, ENTITY_ID)).content == b"JPEG1"
    assert hass.states.get(ENTITY_ID).attributes["fps"] == 15

    await update(hass, ws, image=None)
    assert camera_entity(hass)._attr_image is None
    assert camera_entity(hass).use_stream_for_stills


async def test_content_type_is_served_with_stills(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, image=base64.b64encode(b"PNG").decode(), content_type="image/png")
    assert (await async_get_image(hass, ENTITY_ID)).content_type == "image/png"

    await update(hass, ws, content_type=None)
    assert camera_entity(hass).content_type == "image/jpeg"


@respx.mock
async def test_pushed_image_beats_the_still_image_url(hass: HomeAssistant, ws) -> None:
    route = respx.get("http://cam/still.jpg").mock(return_value=httpx.Response(200, content=b"URL"))
    await register(hass, ws, image=base64.b64encode(b"PUSHED").decode(), still_image_url="http://cam/still.jpg")
    assert (await async_get_image(hass, ENTITY_ID)).content == b"PUSHED"
    assert not route.called


async def test_snapshot_camera_without_a_stream(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, image=base64.b64encode(b"JPEG").decode(), stream_source=None, supported_features=[])
    assert hass.states.get(ENTITY_ID).attributes[ATTR_SUPPORTED_FEATURES] == 0
    assert (await async_get_image(hass, ENTITY_ID)).content == b"JPEG"


async def test_invalid_image_rejected(hass: HomeAssistant, ws) -> None:
    msg = await command(
        ws, "typedaemon/entity/register", unique_id=UID, domain="camera",
        ha_properties=props(image="not base64!"),
    )
    assert msg["error"]["code"] == "invalid_format"
