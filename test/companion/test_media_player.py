"""Media players through the entity bridge."""

from datetime import datetime, timezone

import pytest

from homeassistant.components.media_player import MediaPlayerEntityFeature as F, MediaPlayerState
from homeassistant.const import ATTR_SUPPORTED_FEATURES
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError

from bridge import call_service, command, forwarded, register_entity

UID = "td-app1-media_player-tv"
ENTITY_ID = "media_player.app_device_tv"

ALL_FEATURES = [
    "turn_on", "turn_off", "play", "pause", "stop", "next_track", "previous_track", "seek",
    "volume_set", "volume_step", "volume_mute", "select_source", "select_sound_mode",
    "play_media", "repeat_set", "shuffle_set", "clear_playlist", "grouping",
]

BASE = {
    "name": "TV",
    "state": "playing",
    "volume_level": 0.5,
    "is_volume_muted": False,
    "source": "HDMI 1",
    "source_list": ["HDMI 1", "HDMI 2"],
    "sound_mode": "movie",
    "sound_mode_list": ["movie", "music"],
    "media_content_id": "spotify:track:1",
    "media_content_type": "music",
    "media_title": "Song",
    "media_artist": "Artist",
    "media_album_name": "Album",
    "media_album_artist": "Album Artist",
    "media_image_url": "http://img/cover.jpg",
    "media_duration": 240,
    "media_position": 30,
    "media_position_updated_at": "2026-12-20T10:00:00.000Z",
    "repeat": "all",
    "shuffle": True,
    "group_members": ["media_player.app_device_tv"],
    "supported_features": ALL_FEATURES,
}


async def register(hass: HomeAssistant, ws, **props) -> int:
    sub_id = await register_entity(ws, "media_player", UID, {**BASE, **props})
    await hass.async_block_till_done()
    return sub_id


async def test_state_and_attributes(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    state = hass.states.get(ENTITY_ID)
    assert state.state == MediaPlayerState.PLAYING
    a = state.attributes
    assert a["volume_level"] == 0.5
    assert a["is_volume_muted"] is False
    assert (a["source"], a["source_list"]) == ("HDMI 1", ["HDMI 1", "HDMI 2"])
    assert (a["sound_mode"], a["sound_mode_list"]) == ("movie", ["movie", "music"])
    assert a["media_content_id"] == "spotify:track:1"
    assert a["media_content_type"] == "music"
    assert (a["media_title"], a["media_artist"]) == ("Song", "Artist")
    assert (a["media_album_name"], a["media_album_artist"]) == ("Album", "Album Artist")
    assert (a["media_duration"], a["media_position"]) == (240, 30)
    assert a["media_position_updated_at"] == datetime(2026, 12, 20, 10, tzinfo=timezone.utc)
    assert (a["repeat"], a["shuffle"]) == ("all", True)
    assert a["group_members"] == ["media_player.app_device_tv"]
    # HA proxies the image URL through its own media_player_proxy
    assert a["entity_picture"].startswith(f"/api/media_player_proxy/{ENTITY_ID}")
    assert a[ATTR_SUPPORTED_FEATURES] == (
        F.TURN_ON | F.TURN_OFF | F.PLAY | F.PAUSE | F.STOP | F.NEXT_TRACK | F.PREVIOUS_TRACK | F.SEEK
        | F.VOLUME_SET | F.VOLUME_STEP | F.VOLUME_MUTE | F.SELECT_SOURCE | F.SELECT_SOUND_MODE | F.PLAY_MEDIA
        | F.REPEAT_SET | F.SHUFFLE_SET | F.CLEAR_PLAYLIST | F.GROUPING
    )


async def test_off_hides_media_attributes(hass: HomeAssistant, ws) -> None:
    await register(hass, ws, state="off")
    state = hass.states.get(ENTITY_ID)
    assert state.state == MediaPlayerState.OFF
    assert "media_title" not in state.attributes


@pytest.mark.parametrize(
    ("service", "data", "forwarded_as", "forwarded_data"),
    [
        ("turn_on", {}, "turn_on", {}),
        ("turn_off", {}, "turn_off", {}),
        ("toggle", {}, "toggle", {}),
        ("media_play", {}, "media_play", {}),
        ("media_pause", {}, "media_pause", {}),
        ("media_stop", {}, "media_stop", {}),
        ("media_play_pause", {}, "media_play_pause", {}),
        ("media_next_track", {}, "media_next_track", {}),
        ("media_previous_track", {}, "media_previous_track", {}),
        ("media_seek", {"seek_position": 42}, "media_seek", {"position": 42}),
        ("volume_set", {"volume_level": 0.3}, "volume_set", {"volume": 0.3}),
        ("volume_up", {}, "volume_up", {}),
        ("volume_down", {}, "volume_down", {}),
        ("volume_mute", {"is_volume_muted": True}, "volume_mute", {"mute": True}),
        ("select_source", {"source": "HDMI 2"}, "select_source", {"source": "HDMI 2"}),
        ("select_sound_mode", {"sound_mode": "music"}, "select_sound_mode", {"sound_mode": "music"}),
        (
            "play_media",
            {"media_content_type": "music", "media_content_id": "http://x/a.mp3"},
            "play_media",
            {"media_type": "music", "media_id": "http://x/a.mp3", "extra": {}},
        ),
        (
            "play_media",
            {"media_content_type": "music", "media_content_id": "a", "enqueue": "next"},
            "play_media",
            {"media_type": "music", "media_id": "a", "enqueue": "next", "extra": {}},
        ),
        (
            "play_media",
            {"media_content_type": "music", "media_content_id": "a", "announce": True, "extra": {"k": 1}},
            "play_media",
            {"media_type": "music", "media_id": "a", "announce": True, "extra": {"k": 1}},
        ),
        ("repeat_set", {"repeat": "one"}, "repeat_set", {"repeat": "one"}),
        ("shuffle_set", {"shuffle": False}, "shuffle_set", {"shuffle": False}),
        ("clear_playlist", {}, "clear_playlist", {}),
        ("join", {"group_members": ["media_player.other"]}, "join", {"group_members": ["media_player.other"]}),
        ("unjoin", {}, "unjoin", {}),
    ],
)
async def test_services_are_forwarded(hass: HomeAssistant, ws, service, data, forwarded_as, forwarded_data) -> None:
    await register(hass, ws)
    event = await forwarded(hass, ws, "media_player", service, ENTITY_ID, **data)
    assert (event["service"], event["data"]) == (forwarded_as, forwarded_data)


@pytest.mark.parametrize(
    ("service", "data"),
    [("media_play", {}), ("play_media", {"media_content_type": "music", "media_content_id": "a"}), ("volume_up", {})],
)
async def test_services_refused_without_their_feature(hass: HomeAssistant, ws, service, data) -> None:
    await register(hass, ws, supported_features=[])
    with pytest.raises(HomeAssistantError):
        await call_service(hass, "media_player", service, ENTITY_ID, **data)


async def test_state_update(hass: HomeAssistant, ws) -> None:
    await register(hass, ws)
    msg = await command(
        ws, "typedaemon/entity/update", unique_id=UID, domain="media_player",
        ha_properties={**BASE, "state": "paused", "media_position": 31},
    )
    assert msg["success"], msg
    await hass.async_block_till_done()
    state = hass.states.get(ENTITY_ID)
    assert state.state == MediaPlayerState.PAUSED
    assert state.attributes["media_position"] == 31


@pytest.mark.parametrize(
    "props",
    [{"state": "dancing"}, {"repeat": "twice"}, {"supported_features": ["fly"]}, {"device_class": "toaster"},
     {"media_position_updated_at": "yesterday"}],
)
async def test_invalid_values_rejected(hass: HomeAssistant, ws, props) -> None:
    msg = await command(
        ws, "typedaemon/entity/register", unique_id=UID, domain="media_player", ha_properties={**BASE, **props}
    )
    assert msg["error"]["code"] == "invalid_format"
    assert hass.states.get(ENTITY_ID) is None
