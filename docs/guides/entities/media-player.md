# Media players

`ha.entity.media_player` always uses the integration. Set its `state` (`off`, `on`, `idle`, `playing`, `paused` or `buffering`) and its observable fields: `volume_level` (0 to 1), `is_volume_muted`, `source` and `source_list`, `sound_mode` and `sound_mode_list`, `repeat` (`off`, `all`, `one`), `shuffle`, and what's playing (`media_title`, `media_artist`, `media_album_name`, `media_album_artist`, `media_content_id`, `media_content_type`, `media_image_url`, `media_duration`, `media_position`). `setMedia({...})` replaces what's playing in one update, clearing the fields it leaves out. Setting `media_position` (in seconds) also sets `media_position_updated_at` to now, which HA's frontend uses to advance the position while playing, so set it again on play, pause and seek.

```ts
const tv = new ha.entity.media_player("tv", { name: "TV", device_class: "tv" });
tv.source_list = ["HDMI 1", "HDMI 2"];
tv.on_turn_on = () => remote.send("power_on");
tv.on_turn_off = () => remote.send("power_off");
tv.on_play_media = (type, id, { enqueue, announce }) => player.play(id);
await ha.registerEntity(tv, { auto_clean: true });
tv.state = "idle";
```

HA offers a control when its `on_<service>` handler is set as the player registers. The handlers are named after HA's services: `turn_on`, `turn_off`, `toggle`, `media_play`, `media_pause`, `media_stop`, `media_play_pause`, `media_next_track`, `media_previous_track`, `media_seek(position)`, `volume_set(volume)`, `volume_up`, `volume_down`, `volume_mute(mute)`, `select_source(source)`, `select_sound_mode(sound_mode)`, `play_media(media_type, media_id, { enqueue, announce, extra })`, `repeat_set(repeat)`, `shuffle_set(shuffle)`, `clear_playlist`, `join(group_members)` and `unjoin`. Power, transport, seeking, `play_media` and the playlist fail without a handler. Volume, mute, source, sound mode, repeat and shuffle are also offered once the player reports that value (a non-empty list for sources and sound modes) and apply optimistically without a handler. Without their own handler, `toggle` runs `turn_on` or `turn_off`, `media_play_pause` runs `media_play` or `media_pause`, and `volume_up`/`volume_down` change the volume by the `volume_step` option (default 0.1) through `volume_set`. The reverse holds too: with only `on_toggle`, `turn_on` and `turn_off` toggle unless the player reports it's already in that state, and likewise `media_play` and `media_pause` with only `on_media_play_pause`. A source or sound mode must be in its list when there is one, the volume between 0 and 1, and a seek within `media_duration`. Set the `media_announce` / `media_enqueue` options when `on_play_media` handles those extras, so HA (eg text-to-speech) knows it can ask for them. With a `join` or `unjoin` handler, `group_members` lists the grouped players' entity ids.

HA fetches `media_image_url` itself and serves it to the frontend. Media browsing and search, and images served by TypeDaemon, aren't supported yet.
