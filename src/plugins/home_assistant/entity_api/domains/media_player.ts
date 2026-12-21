import { action, observable } from "mobx";
import type { EntityBackendKind } from "../backends";
import { CommandHandlers, EntityOptionsCommon, EnumEntityClass, InvalidServiceCall, OptimisticUpdates, ServiceValidators, WsServiceDecoders, definedProperties, requireInRange, requireOneOf } from "./base";

/** State of a `media_player` */
export type MediaPlayerState = "off" | "on" | "idle" | "playing" | "paused" | "buffering";

const STATES: MediaPlayerState[] = ["off", "on", "idle", "playing", "paused", "buffering"];

/** Repeat mode of a `media_player` */
export type MediaPlayerRepeat = "off" | "all" | "one";

const REPEAT_MODES: MediaPlayerRepeat[] = ["off", "all", "one"];

const DEVICE_CLASSES = ["tv", "speaker", "receiver", "projector"] as const;

/** Device class of a `media_player` */
export type MediaPlayerDeviceClass = typeof DEVICE_CLASSES[number];

/** Options of `ha.entity.media_player` */
export interface MediaPlayerOptions extends Pick<EntityOptionsCommon, "icon" | "entity_category" | "enabled_by_default"> {
    device_class?: MediaPlayerDeviceClass;
    /** How much `volume_up`/`volume_down` change the volume, in (0, 1]. HA default: 0.1 */
    volume_step?: number;
    /** `on_play_media` handles `announce` (play over the current media, then resume). Tells HA (eg TTS) it can ask for it */
    media_announce?: boolean;
    /** `on_play_media` handles `enqueue`. Tells HA it can ask for it */
    media_enqueue?: boolean;
}

/** Extras HA may pass to `play_media` */
export interface PlayMediaOptions {
    /** Where the media goes: `add` to the end of the queue, play `next`, `play` now keeping the queue, or `replace` it */
    enqueue?: "add" | "next" | "play" | "replace";
    /** Play over the current media (eg a TTS announcement), then resume it */
    announce?: boolean;
    /** Integration-specific extras (`extra` in the service call) */
    extra?: Record<string, any>;
}

type MediaPlayerServices = {
    turn_on: [];
    turn_off: [];
    toggle: [];
    media_play: [];
    media_pause: [];
    media_stop: [];
    media_play_pause: [];
    media_next_track: [];
    media_previous_track: [];
    media_seek: [position: number];
    volume_set: [volume: number];
    volume_up: [];
    volume_down: [];
    volume_mute: [mute: boolean];
    select_source: [source: string];
    select_sound_mode: [sound_mode: string];
    play_media: [media_type: string, media_id: string, options: PlayMediaOptions];
    repeat_set: [repeat: MediaPlayerRepeat];
    shuffle_set: [shuffle: boolean];
    clear_playlist: [];
    join: [group_members: string[]];
    unjoin: [];
}

/** What's playing; see {@link TDMediaPlayer.setMedia} */
export interface MediaInfo {
    media_content_id?: string;
    /** `music`, `tvshow`, `video`, `episode`, `channel`, `playlist`, ... or any string */
    media_content_type?: string;
    media_title?: string;
    media_artist?: string;
    media_album_name?: string;
    media_album_artist?: string;
    /** HA fetches it and serves it to the frontend through its media proxy */
    media_image_url?: string;
    /** Seconds */
    media_duration?: number;
    /** Seconds; stamps `media_position_updated_at` */
    media_position?: number;
}

const MEDIA_FIELDS = [
    "media_content_id", "media_content_type", "media_title", "media_artist", "media_album_name", "media_album_artist",
    "media_image_url", "media_duration", "media_position",
] as const satisfies readonly (keyof MediaInfo)[];

/** Rounds away float noise from volume steps (0.2 + 0.1) */
const roundVolume = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1e6) / 1e6;

/**
 * Media player, provided through the TypeDaemon companion integration (HA's MQTT has no media player), so it always
 * uses the `integration` entity backend, whatever the HA plugin's `entities` option says.
 *
 * Set `state` and the observable fields (volume, source, media...; `setMedia` replaces what's playing in one update).
 * Commands from HA call the matching `on_*` handler. HA offers a control when its handler is set at registration.
 * Volume, mute, source, sound mode, repeat and shuffle are also offered once the entity reports that value (or a
 * list, for sources and sound modes), and apply optimistically without a handler. `toggle`, `media_play_pause` and
 * `volume_up`/`volume_down` fall back to `turn_on`/`turn_off`, `media_play`/`media_pause` and `volume_set`.
 *
 * Not supported yet: media browsing/search, and images served by TypeDaemon (HA proxies `media_image_url` itself).
 */
export class TDMediaPlayer extends EnumEntityClass<MediaPlayerState, MediaPlayerServices, MediaPlayerOptions> {
    /** The HA domain */
    static domain = "media_player";
    /** @internal HA's MQTT has no media player */
    static backend: EntityBackendKind = "websocket";

    static { this._defaultAutocleaner(); }

    protected get states() { return STATES }

    /** 0..1 */
    @observable accessor volume_level: number | undefined;
    @observable accessor is_volume_muted: boolean | undefined;
    /** The current input source */
    @observable accessor source: string | undefined;
    /** Sources `select_source` takes. Without a list it takes any */
    @observable.struct accessor source_list: string[] | undefined;
    @observable accessor sound_mode: string | undefined;
    /** Sound modes `select_sound_mode` takes. Without a list it takes any */
    @observable.struct accessor sound_mode_list: string[] | undefined;
    @observable private accessor _repeat: MediaPlayerRepeat | undefined;
    /** Throws a `TypeError` for a mode HA doesn't know: HA would refuse the whole update */
    get repeat() { return this._repeat }
    set repeat(mode: MediaPlayerRepeat | undefined) {
        if (mode != null && !REPEAT_MODES.includes(mode)) {
            throw new TypeError(`'${mode}' is not a valid media_player repeat mode (one of ${REPEAT_MODES.join(", ")}; entity '${this.uuid}')`);
        }
        this._repeat = mode;
    }
    @observable accessor shuffle: boolean | undefined;
    /** Entity ids of the players grouped with this one (itself included, first); reported with a join/unjoin handler */
    @observable.struct accessor group_members: string[] | undefined;

    @observable accessor media_content_id: string | undefined;
    @observable accessor media_content_type: string | undefined;
    @observable accessor media_title: string | undefined;
    @observable accessor media_artist: string | undefined;
    @observable accessor media_album_name: string | undefined;
    @observable accessor media_album_artist: string | undefined;
    @observable accessor media_image_url: string | undefined;
    /** Seconds */
    @observable accessor media_duration: number | undefined;
    /** When `media_position` was valid; HA's frontend advances the position from it while playing. Set with the position */
    @observable accessor media_position_updated_at: Date | undefined;

    @observable private accessor _media_position: number | undefined;

    /** Seconds into the media. Setting it (even to the same value) stamps `media_position_updated_at` with now */
    get media_position() { return this._media_position }
    @action
    set media_position(position: number | undefined) {
        this._media_position = position;
        this.media_position_updated_at = position == null ? undefined : new Date();
    }

    /** Replace what's playing (fields left out are cleared) in one update */
    @action
    setMedia(media: MediaInfo) {
        for (const k of MEDIA_FIELDS) (this as any)[k] = media[k];
    }

    protected validate_options() {
        super.validate_options();
        const o = this.options;
        if (o?.volume_step != null && !(o.volume_step > 0 && o.volume_step <= 1)) {
            throw new Error(`Media player '${this.uuid}': volume_step must be in (0, 1], got ${o.volume_step}`);
        }
        if (o?.device_class != null && !DEVICE_CLASSES.includes(o.device_class)) {
            throw new Error(`Media player '${this.uuid}': device_class must be one of ${DEVICE_CLASSES.join(", ")}, got '${o.device_class}'`);
        }
    }

    protected optimistic_updates(): OptimisticUpdates<MediaPlayerServices> {
        // Power and transport need the device: never optimistic
        return {
            ...super.optimistic_updates(),
            volume_set: (v) => { this.volume_level = v },
            volume_mute: (m) => { this.is_volume_muted = m },
            select_source: (s) => { this.source = s },
            select_sound_mode: (s) => { this.sound_mode = s },
            repeat_set: (r) => { this.repeat = r },
            shuffle_set: (s) => { this.shuffle = s },
        };
    }

    protected service_validators(): ServiceValidators<MediaPlayerServices> {
        const inList = (v: string, list: string[] | undefined, what: string) => { if (list?.length) requireOneOf(v, list, what) };
        return {
            ...super.service_validators(),
            volume_set: (v) => requireInRange(v, "volume", 0, 1),
            media_seek: (p) => requireInRange(p, "position", 0, this.media_duration ?? Infinity),
            select_source: (s) => inList(s, this.source_list, "source_list"),
            select_sound_mode: (s) => inList(s, this.sound_mode_list, "sound_mode_list"),
            repeat_set: (r) => requireOneOf(r, REPEAT_MODES, "repeat modes"),
        };
    }

    /**
     * Implementations of services the app hasn't handled, in terms of other services: HA's defaults (toggle via
     * turn_on/turn_off, ...), and the reverse for a device with only a toggle (or play/pause), which HA only routes
     * once both halves are supported
     */
    private fallback(service: string): (() => Promise<unknown>) | undefined {
        const step = (dir: 1 | -1) => () => {
            const level = this.volume_level;
            if (level == null) throw new InvalidServiceCall(`No on_volume_${dir > 0 ? "up" : "down"} handler and no volume_level to step on entity '${this.uuid}'`);
            return this.invoke("volume_set", [roundVolume(level + dir * (this.options?.volume_step ?? 0.1))]);
        };
        /** Run `service` (a toggle) unless the state is known to be what's asked already (an unknown state toggles) */
        const toggleUnless = (service: "toggle" | "media_play_pause", done: MediaPlayerState[]) =>
            this.hasHandler(service) ? async () => {
                const state = this.getState();
                if (state == null || !done.includes(state)) await this.invoke(service, []);
            } : undefined;
        switch (service) {
            case "toggle": return () => this.invoke(this.getState() == "off" ? "turn_on" : "turn_off", []);
            case "media_play_pause": return () => this.invoke(this.getState() == "playing" ? "media_pause" : "media_play", []);
            case "turn_on": return toggleUnless("toggle", ["on", "idle", "playing", "paused", "buffering"]);
            case "turn_off": return toggleUnless("toggle", ["off"]);
            case "media_play": return toggleUnless("media_play_pause", ["playing", "buffering"]);
            case "media_pause": return toggleUnless("media_play_pause", ["paused", "idle", "off"]);
            case "volume_up": return step(1);
            case "volume_down": return step(-1);
        }
    }

    /** HA feature names, from the handlers set and the values reported */
    private supported_features(): string[] {
        const has = (s: keyof MediaPlayerServices) => this.hasHandler(s);
        const features: [boolean, string][] = [
            // A toggle alone stands in for both halves (see `fallback`)
            [has("turn_on") || has("toggle"), "turn_on"],
            [has("turn_off") || has("toggle"), "turn_off"],
            [has("media_play") || has("media_play_pause"), "play"],
            [has("media_pause") || has("media_play_pause"), "pause"],
            [has("media_stop"), "stop"],
            [has("media_next_track"), "next_track"],
            [has("media_previous_track"), "previous_track"],
            [has("media_seek"), "seek"],
            [has("volume_set") || this.volume_level != null, "volume_set"],
            [has("volume_up") || has("volume_down"), "volume_step"],
            [has("volume_mute") || this.is_volume_muted != null, "volume_mute"],
            [has("select_source") || !!this.source_list?.length, "select_source"],
            [has("select_sound_mode") || !!this.sound_mode_list?.length, "select_sound_mode"],
            [has("repeat_set") || this.repeat != null, "repeat_set"],
            [has("shuffle_set") || this.shuffle != null, "shuffle_set"],
            [has("play_media"), "play_media"],
            [has("play_media") && !!this.options?.media_announce, "media_announce"],
            [has("play_media") && !!this.options?.media_enqueue, "media_enqueue"],
            [has("clear_playlist"), "clear_playlist"],
            [this.supports_grouping, "grouping"],
        ];
        return features.filter(([on]) => on).map(([, name]) => name);
    }

    private get supports_grouping() {
        return this.hasHandler("join") || this.hasHandler("unjoin");
    }

    // #region Websocket (integration) encoding

    protected ha_properties() {
        const o = this.options;
        const list = (l: string[] | undefined) => l?.length ? l : null;
        return {
            ...super.ha_properties(),
            ...definedProperties({ device_class: o?.device_class, volume_step: o?.volume_step }),
            state: this.getState() ?? null,
            volume_level: this.volume_level ?? null,
            is_volume_muted: this.is_volume_muted ?? null,
            source: this.source ?? null,
            source_list: list(this.source_list),
            sound_mode: this.sound_mode ?? null,
            sound_mode_list: list(this.sound_mode_list),
            ...Object.fromEntries(MEDIA_FIELDS.map(k => [k, this[k] ?? null])),
            media_position_updated_at: this.media_position_updated_at?.toISOString() ?? null,
            repeat: this.repeat ?? null,
            shuffle: this.shuffle ?? null,
            group_members: this.supports_grouping ? this.group_members ?? null : null,
            supported_features: this.supported_features(),
        };
    }

    protected ws_services(): WsServiceDecoders<MediaPlayerServices> {
        const none = () => [] as [];
        return {
            turn_on: none,
            turn_off: none,
            toggle: none,
            media_play: none,
            media_pause: none,
            media_stop: none,
            media_play_pause: none,
            media_next_track: none,
            media_previous_track: none,
            media_seek: ({ position }) => [position],
            volume_set: ({ volume }) => [volume],
            volume_up: none,
            volume_down: none,
            volume_mute: ({ mute }) => [mute],
            select_source: ({ source }) => [source],
            select_sound_mode: ({ sound_mode }) => [sound_mode],
            // HA always sends `extra`, `{}` when the call had none
            play_media: ({ media_type, media_id, enqueue, announce, extra }) => [media_type, media_id, definedProperties({
                enqueue, announce, extra: extra && Object.keys(extra).length ? extra : undefined,
            })],
            repeat_set: ({ repeat }) => [repeat],
            shuffle_set: ({ shuffle }) => [shuffle],
            clear_playlist: none,
            join: ({ group_members }) => [group_members],
            unjoin: none,
        };
    }

    protected async ws_handle_service(service: string, data: Record<string, any>) {
        const fallback = !this.hasHandler(service as keyof MediaPlayerServices) && this.fallback(service);
        if (fallback) return void await fallback();
        return super.ws_handle_service(service, data);
    }

    // #endregion
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDMediaPlayer extends CommandHandlers<MediaPlayerServices> { }
