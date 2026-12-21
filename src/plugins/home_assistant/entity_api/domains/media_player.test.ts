import { ENTITY_ENCODINGS, fakeStore, fakeWsStore, flush, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { Autocleaner, SymbolAutocleaner } from "../auto_cleaning";
import { TDMediaPlayer } from "./media_player";

const UID = "td-app1-media_player-ent1";

/** Send one service call; resolves with the errors reported back to HA */
async function connect(player: TDMediaPlayer) {
    return ENTITY_ENCODINGS.websocket(player);
}

const call = (service: string, data?: Record<string, any>) => ({ mqtt: [], ws: [service, data] as [string, Record<string, any>?] });

const HANDLED = [
    "turn_on", "turn_off", "toggle", "media_play", "media_pause", "media_stop", "media_play_pause",
    "media_next_track", "media_previous_track", "media_seek", "volume_set", "volume_up", "volume_down", "volume_mute",
    "select_source", "select_sound_mode", "play_media", "repeat_set", "shuffle_set", "clear_playlist", "join", "unjoin",
] as const;

describe("TDMediaPlayer", () => {
    it("registers on the websocket backend, whatever the `entities` option", () => {
        const ent = new TDMediaPlayer("ent1");
        const ws = fakeWsStore();
        (ent as any)._bound_store = { ...ws.store, backend: fakeStore().store.backend };
        expect((ent as any).backend).toBe(ws.store.backend);
    });

    it("refuses a state or repeat mode HA doesn't know when assigned, keeping the last good one", () => {
        const p = new TDMediaPlayer("uuid:tv");
        p.state = "playing";
        expect(() => { p.state = "stopped" as any }).toThrow(/'stopped' is not a valid media_player state/);
        expect(() => p.applyDecoratedValue("stopped")).toThrow(/not a valid media_player state/);
        expect(p.state).toBe("playing");
        p.repeat = "all";
        expect(() => { p.repeat = "shuffle" as any }).toThrow(/'shuffle' is not a valid media_player repeat mode/);
        expect(p.repeat).toBe("all");
        p.repeat = undefined;
        expect(p.repeat).toBeUndefined();
    });

    it("registers with no media and no features by default", async () => {
        const { subs } = await wsRegistered(new TDMediaPlayer("ent1"));
        expect(subs[0].msg).toMatchObject({ type: "typedaemon/entity/register", unique_id: UID, domain: "media_player" });
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {},
            state: null,
            volume_level: null, is_volume_muted: null,
            source: null, source_list: null, sound_mode: null, sound_mode_list: null,
            media_content_id: null, media_content_type: null, media_title: null, media_artist: null,
            media_album_name: null, media_album_artist: null, media_image_url: null,
            media_duration: null, media_position: null, media_position_updated_at: null,
            repeat: null, shuffle: null, group_members: null,
            supported_features: [],
        });
    });

    it("reports state, volume, sources and media", async () => {
        const p = new TDMediaPlayer("ent1", { device_class: "tv", volume_step: 0.05 });
        p.state = "playing";
        Object.assign(p, {
            volume_level: 0.4, is_volume_muted: false,
            source: "HDMI 1", source_list: ["HDMI 1", "HDMI 2"], sound_mode: "movie", sound_mode_list: ["movie"],
            repeat: "all", shuffle: true,
        });
        p.setMedia({ media_title: "Song", media_artist: "Artist", media_duration: 200, media_content_type: "music" });
        const { subs } = await wsRegistered(p);
        expect(subs[0].msg.ha_properties).toMatchObject({
            device_class: "tv", volume_step: 0.05, state: "playing",
            volume_level: 0.4, is_volume_muted: false,
            source: "HDMI 1", source_list: ["HDMI 1", "HDMI 2"], sound_mode: "movie", sound_mode_list: ["movie"],
            media_title: "Song", media_artist: "Artist", media_duration: 200, media_content_type: "music",
            media_album_name: null, media_position: null,
            repeat: "all", shuffle: true,
            // Values the entity reports can be changed optimistically
            supported_features: ["volume_set", "volume_mute", "select_source", "select_sound_mode", "repeat_set", "shuffle_set"],
        });
    });

    it("stamps media_position_updated_at whenever the position is set", async () => {
        vi.useFakeTimers({ now: new Date("2026-12-20T10:00:00Z"), toFake: ["Date"] });
        try {
            const p = new TDMediaPlayer("ent1");
            const { subs, requests } = await wsRegistered(p);
            expect(subs[0].msg.ha_properties.media_position_updated_at).toBeNull();
            p.media_position = 30;
            await flush();
            expect(requests.pop().ha_properties).toMatchObject({ media_position: 30, media_position_updated_at: "2026-12-20T10:00:00.000Z" });

            vi.setSystemTime(new Date("2026-12-20T10:00:05Z"));
            p.media_position = 30;
            await flush();
            expect(requests.pop().ha_properties.media_position_updated_at).toBe("2026-12-20T10:00:05.000Z");

            p.setMedia({ media_title: "Next" });
            await flush();
            expect(requests.pop().ha_properties).toMatchObject({ media_title: "Next", media_position: null, media_position_updated_at: null });
        } finally {
            vi.useRealTimers();
        }
    });

    it("setMedia replaces all media fields in one update", async () => {
        const p = new TDMediaPlayer("ent1");
        p.setMedia({ media_title: "A", media_artist: "X" });
        const { requests } = await wsRegistered(p);
        p.setMedia({ media_title: "B", media_album_name: "Y" });
        await flush();
        expect(requests).toHaveLength(1);
        expect(requests[0].ha_properties).toMatchObject({ media_title: "B", media_artist: null, media_album_name: "Y" });
    });

    it("advertises the features of the handlers set when it registers", async () => {
        const p = new TDMediaPlayer("ent1", { media_announce: true, media_enqueue: true });
        recordHandlers(p, HANDLED);
        const { subs } = await wsRegistered(p);
        expect(subs[0].msg.ha_properties.supported_features).toEqual([
            "turn_on", "turn_off", "play", "pause", "stop", "next_track", "previous_track", "seek",
            "volume_set", "volume_step", "volume_mute", "select_source", "select_sound_mode", "repeat_set", "shuffle_set",
            "play_media", "media_announce", "media_enqueue", "clear_playlist", "grouping",
        ]);
    });

    it("advertises announce/enqueue only with a play_media handler", async () => {
        const { subs } = await wsRegistered(new TDMediaPlayer("ent1", { media_announce: true, media_enqueue: true }));
        expect(subs[0].msg.ha_properties.supported_features).toEqual([]);
    });

    it("reports group members only when it can group", async () => {
        const p = new TDMediaPlayer("ent1");
        p.group_members = ["media_player.kitchen"];
        p.on_join = () => { };
        const { subs } = await wsRegistered(p);
        expect(subs[0].msg.ha_properties.group_members).toEqual(["media_player.kitchen"]);
    });

    it("serializes the state it's given (getState), not the state accessor", async () => {
        class Computed extends TDMediaPlayer {
            getState() { return "paused" as const }
        }
        const { subs } = await wsRegistered(new Computed("ent1"));
        expect(subs[0].msg.ha_properties.state).toBe("paused");
    });

    it.each([
        [{ volume_step: 0 }, /volume_step/],
        [{ volume_step: 1.5 }, /volume_step/],
        [{ device_class: "toaster" }, /device_class/],
    ])("refuses to register with invalid options %o", async (options, error) => {
        const p = new TDMediaPlayer("ent1", options as any);
        await expect(wsRegistered(p)).rejects.toThrow(error);
    });

    it("autoclean removes it through the websocket backend", async () => {
        const cleaner: Autocleaner = (TDMediaPlayer as any)[SymbolAutocleaner];
        const { store, requests } = await wsRegistered(new TDMediaPlayer("ent1", { volume_step: 0.2 }));
        const entry = JSON.parse(JSON.stringify(cleaner.make_entry(Object.assign(new TDMediaPlayer("ent1"), { _bound_store: store }))));
        expect(entry.backend).toBe("websocket");
        await cleaner.destroy_entity(entry, store as any);
        expect(requests).toEqual([{ type: "typedaemon/entity/remove", unique_id: UID, domain: "media_player" }]);
    });
});

describe("TDMediaPlayer services", () => {
    it.each<[string, Record<string, any> | undefined, [string, any[]]]>([
        ["turn_on", undefined, ["turn_on", []]],
        ["turn_off", undefined, ["turn_off", []]],
        ["toggle", undefined, ["toggle", []]],
        ["media_play", undefined, ["media_play", []]],
        ["media_pause", undefined, ["media_pause", []]],
        ["media_stop", undefined, ["media_stop", []]],
        ["media_play_pause", undefined, ["media_play_pause", []]],
        ["media_next_track", undefined, ["media_next_track", []]],
        ["media_previous_track", undefined, ["media_previous_track", []]],
        ["media_seek", { position: 42 }, ["media_seek", [42]]],
        ["volume_set", { volume: 0.3 }, ["volume_set", [0.3]]],
        ["volume_up", undefined, ["volume_up", []]],
        ["volume_down", undefined, ["volume_down", []]],
        ["volume_mute", { mute: true }, ["volume_mute", [true]]],
        ["select_source", { source: "HDMI 2" }, ["select_source", ["HDMI 2"]]],
        ["select_sound_mode", { sound_mode: "music" }, ["select_sound_mode", ["music"]]],
        ["play_media", { media_type: "music", media_id: "a", extra: {} }, ["play_media", ["music", "a", {}]]],
        ["play_media", { media_type: "music", media_id: "a", enqueue: "next", announce: true, extra: { k: 1 } },
            ["play_media", ["music", "a", { enqueue: "next", announce: true, extra: { k: 1 } }]]],
        ["repeat_set", { repeat: "one" }, ["repeat_set", ["one"]]],
        ["shuffle_set", { shuffle: false }, ["shuffle_set", [false]]],
        ["clear_playlist", undefined, ["clear_playlist", []]],
        ["join", { group_members: ["media_player.b"] }, ["join", [["media_player.b"]]]],
        ["unjoin", undefined, ["unjoin", []]],
    ])("%s %o calls its handler", async (service, data, invoked) => {
        const p = new TDMediaPlayer("ent1");
        p.source_list = ["HDMI 1", "HDMI 2"];
        p.sound_mode_list = ["movie", "music"];
        const calls = recordHandlers(p, HANDLED);
        expect(await (await connect(p))(call(service, data))).toEqual([]);
        expect(calls).toEqual([invoked]);
    });

    it.each(["turn_on", "turn_off", "media_play", "media_pause", "media_stop", "media_next_track", "media_previous_track", "clear_playlist", "unjoin"])(
        "fails %s without a handler", async (service) => {
            const p = new TDMediaPlayer("ent1");
            expect(await (await connect(p))(call(service))).toEqual([expect.stringMatching(new RegExp(`No on_${service} handler`))]);
        });

    it("fails play_media and seek without a handler", async () => {
        const send = await connect(new TDMediaPlayer("ent1"));
        expect(await send(call("play_media", { media_type: "music", media_id: "a" }))).toEqual([expect.stringMatching(/No on_play_media handler/)]);
        expect(await send(call("media_seek", { position: 1 }))).toEqual([expect.stringMatching(/No on_media_seek handler/)]);
    });

    it("applies volume, mute, source, sound mode, repeat and shuffle optimistically", async () => {
        const p = new TDMediaPlayer("ent1");
        p.source_list = ["HDMI 1", "HDMI 2"];
        p.sound_mode_list = ["movie", "music"];
        const send = await connect(p);
        for (const [s, d] of [
            ["volume_set", { volume: 0.7 }], ["volume_mute", { mute: true }], ["select_source", { source: "HDMI 2" }],
            ["select_sound_mode", { sound_mode: "music" }], ["repeat_set", { repeat: "one" }], ["shuffle_set", { shuffle: true }],
        ] as const) {
            expect(await send(call(s, d))).toEqual([]);
        }
        expect(p).toMatchObject({ volume_level: 0.7, is_volume_muted: true, source: "HDMI 2", sound_mode: "music", repeat: "one", shuffle: true });
    });

    it.each<[string, Record<string, any>, RegExp]>([
        ["volume_set", { volume: 1.2 }, /volume must be in 0..1/],
        ["select_source", { source: "VGA" }, /not one of the source_list/],
        ["select_sound_mode", { sound_mode: "disco" }, /not one of the sound_mode_list/],
        ["repeat_set", { repeat: "twice" }, /not one of the repeat modes/],
        ["media_seek", { position: 300 }, /position must be in 0..200/],
    ])("refuses %s %o", async (service, data, error) => {
        const p = new TDMediaPlayer("ent1");
        p.source_list = ["HDMI 1"];
        p.sound_mode_list = ["movie"];
        p.media_duration = 200;
        const calls = recordHandlers(p, HANDLED);
        expect(await (await connect(p))(call(service, data))).toEqual([expect.stringMatching(error)]);
        expect(calls).toEqual([]);
    });

    it("takes any source or sound mode without a list", async () => {
        const p = new TDMediaPlayer("ent1");
        const calls = recordHandlers(p, HANDLED);
        const send = await connect(p);
        expect(await send(call("select_source", { source: "Netflix" }))).toEqual([]);
        expect(await send(call("select_sound_mode", { sound_mode: "night" }))).toEqual([]);
        expect(calls).toEqual([["select_source", ["Netflix"]], ["select_sound_mode", ["night"]]]);
    });

    it.each<[string, string | undefined, string]>([
        ["toggle", "off", "turn_on"],
        ["toggle", undefined, "turn_off"],
        ["toggle", "playing", "turn_off"],
        ["media_play_pause", "playing", "media_pause"],
        ["media_play_pause", "paused", "media_play"],
    ])("without a handler, %s in state %s runs %s", async (service, state, expected) => {
        const p = new TDMediaPlayer("ent1");
        p.state = state as any;
        const calls = recordHandlers(p, ["turn_on", "turn_off", "media_play", "media_pause"]);
        expect(await (await connect(p))(call(service))).toEqual([]);
        expect(calls).toEqual([[expected, []]]);
    });

    it.each<[string, string | undefined, string | undefined]>([
        ["turn_on", "off", "toggle"],
        ["turn_on", "idle", undefined],
        ["turn_on", undefined, "toggle"],
        ["turn_off", "idle", "toggle"],
        ["turn_off", "off", undefined],
        ["turn_off", undefined, "toggle"],
        ["media_play", "paused", "media_play_pause"],
        ["media_play", "buffering", undefined],
        ["media_play", undefined, "media_play_pause"],
        ["media_pause", "playing", "media_play_pause"],
        ["media_pause", "buffering", "media_play_pause"],
        ["media_pause", "paused", undefined],
        ["media_pause", undefined, "media_play_pause"],
    ])("with only a toggle handler, %s in state %s runs %s", async (service, state, expected) => {
        const p = new TDMediaPlayer("ent1");
        p.state = state as any;
        const calls = recordHandlers(p, ["toggle", "media_play_pause"]);
        expect(await (await connect(p))(call(service))).toEqual([]);
        expect(calls).toEqual(expected ? [[expected, []]] : []);
    });

    it("advertises both halves for a toggle handler, as HA needs both to route toggle/media_play_pause", async () => {
        const p = new TDMediaPlayer("ent1");
        recordHandlers(p, ["toggle", "media_play_pause"]);
        const { subs } = await wsRegistered(p);
        expect(subs[0].msg.ha_properties.supported_features).toEqual(["turn_on", "turn_off", "play", "pause"]);
    });

    it("without a handler, volume_up/down step volume_set by volume_step, within 0..1", async () => {
        const p = new TDMediaPlayer("ent1", { volume_step: 0.25 });
        p.volume_level = 0.5;
        const send = await connect(p);
        await send(call("volume_up"));
        expect(p.volume_level).toBe(0.75);
        await send(call("volume_up"));
        await send(call("volume_up"));
        expect(p.volume_level).toBe(1);
        p.volume_level = 0.3;
        const calls = recordHandlers(p, ["volume_set"]);
        await send(call("volume_down"));
        expect(calls).toEqual([["volume_set", [0.05]]]);
    });

    it("steps by 0.1 by default, without float noise", async () => {
        const p = new TDMediaPlayer("ent1");
        p.volume_level = 0.2;
        await (await connect(p))(call("volume_up"));
        expect(p.volume_level).toBe(0.3);
    });

    it("fails volume_up without a handler or a known volume", async () => {
        const p = new TDMediaPlayer("ent1");
        expect(await (await connect(p))(call("volume_up"))).toEqual([expect.stringMatching(/volume/)]);
    });
});
