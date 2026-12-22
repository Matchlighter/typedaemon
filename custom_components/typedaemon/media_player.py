"""Media players created by TypeDaemon through the entity bridge (see entity.py).

Transport, volume, sources, sound modes, repeat/shuffle, play_media and grouping. Media browsing/search and images
served by TypeDaemon itself aren't supported (HA still proxies `media_image_url`).
"""

from homeassistant.components.media_player import MediaPlayerEntity, MediaPlayerState, RepeatMode
from homeassistant.const import Platform

from .convert import datetime_type
from .entity import bridge_platform

async_setup_entry = bridge_platform(
    Platform.MEDIA_PLAYER,
    MediaPlayerEntity,
    services={
        "async_turn_on": "turn_on",
        "async_turn_off": "turn_off",
        # Forwarded rather than left to HA's defaults (via turn_on/turn_off, play/pause, volume_set), so a device with
        # only a toggle or volume step can handle them; TypeDaemon falls back to the same defaults
        "async_toggle": "toggle",
        "async_media_play_pause": "media_play_pause",
        "async_volume_up": "volume_up",
        "async_volume_down": "volume_down",
        "async_media_play": "media_play",
        "async_media_pause": "media_pause",
        "async_media_stop": "media_stop",
        "async_media_next_track": "media_next_track",
        "async_media_previous_track": "media_previous_track",
        "async_media_seek": "media_seek",
        "async_set_volume_level": "volume_set",
        "async_mute_volume": "volume_mute",
        "async_select_source": "select_source",
        "async_select_sound_mode": "select_sound_mode",
        "async_play_media": "play_media",
        "async_set_repeat": "repeat_set",
        "async_set_shuffle": "shuffle_set",
        "async_clear_playlist": "clear_playlist",
        "async_join_players": "join",
        "async_unjoin_player": "unjoin",
    },
    property_types={
        "state": MediaPlayerState,
        "repeat": RepeatMode,
        "media_position_updated_at": datetime_type,
    },
)
