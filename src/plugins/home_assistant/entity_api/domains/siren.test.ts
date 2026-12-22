import { BASE, ENTITY_ENCODINGS, EncodedCommand, discovered, lastState, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { SirenOptions, TDSiren } from "./siren";

const SERVICES = ["turn_on", "turn_off"] as const;
const TONES: SirenOptions = { available_tones: ["bell", "siren"] };

interface CommandCase {
    title: string;
    options?: SirenOptions;
    cmd: EncodedCommand;
    invokes: [string, any[]][];
    optimistic: Partial<TDSiren>;
    error?: RegExp;
}

const CASES: CommandCase[] = [
    { title: "turn on", cmd: { mqtt: [["command", "ON"]], ws: ["turn_on"] }, invokes: [["turn_on", [{}]]], optimistic: { state: true, state_attrs: {} } },
    { title: "turn off", cmd: { mqtt: [["command", "OFF"]], ws: ["turn_off"] }, invokes: [["turn_off", []]], optimistic: { state: false } },
    {
        title: "turn on with tone, duration and volume", options: TONES,
        cmd: { mqtt: [["command", JSON.stringify({ state: "ON", tone: "bell", duration: 10, volume_level: 0.5 })]], ws: ["turn_on", { tone: "bell", duration: 10, volume_level: 0.5 }] },
        invokes: [["turn_on", [{ tone: "bell", duration: 10, volume_level: 0.5 }]]],
        optimistic: { state: true, state_attrs: { tone: "bell", duration: 10, volume_level: 0.5 } },
    },
    {
        title: "refuses a tone that isn't available", options: TONES,
        cmd: { mqtt: [["command", JSON.stringify({ state: "ON", tone: "buzz" })]], ws: ["turn_on", { tone: "buzz" }] },
        invokes: [], optimistic: { state: undefined }, error: /'buzz' is not one of the siren's available tones/,
    },
    {
        title: "refuses volume outside 0..1",
        cmd: { mqtt: [["command", JSON.stringify({ state: "ON", volume_level: 5 })]], ws: ["turn_on", { volume_level: 5 }] },
        invokes: [], optimistic: { state: undefined }, error: /volume_level must be in 0\.\.1/,
    },
    {
        title: "refuses duration when support_duration is off", options: { support_duration: false },
        cmd: { mqtt: [["command", JSON.stringify({ state: "ON", duration: 3 })]], ws: ["turn_on", { duration: 3 }] },
        invokes: [], optimistic: { state: undefined }, error: /duration is not enabled/,
    },
];

describe.each(Object.entries(ENTITY_ENCODINGS))("TDSiren commands over %s", (_name, connect) => {
    it.each(CASES)("$title", async ({ options, cmd, invokes, optimistic, error }) => {
        const handled = new TDSiren("uuid:ent1", options);
        const calls = recordHandlers(handled, SERVICES);
        const errors = await (await connect(handled))(cmd);
        expect(calls).toEqual(invokes);
        expect(errors).toEqual(error ? [expect.stringMatching(error)] : []);

        const optimisticSiren = new TDSiren("uuid:ent1", options);
        await (await connect(optimisticSiren))(cmd);
        expect(optimisticSiren).toMatchObject(optimistic);
    });
});

describe("TDSiren optimistic attributes", () => {
    it("keeps the app's attributes, replacing the turn-on parameters", async () => {
        const e = new TDSiren("uuid:ent1", TONES);
        e.state_attrs = { zone: "hall" };
        const { subscriptions } = await discovered(e);
        subscriptions[`${BASE}/cmd`](`${BASE}/cmd`, JSON.stringify({ state: "ON", tone: "bell", duration: 10 }));
        expect(e.state_attrs).toEqual({ zone: "hall", tone: "bell", duration: 10 });
        subscriptions[`${BASE}/cmd`](`${BASE}/cmd`, JSON.stringify({ state: "ON", volume_level: 0.5 }));
        expect(e.state_attrs).toEqual({ zone: "hall", volume_level: 0.5 });
        subscriptions[`${BASE}/cmd`](`${BASE}/cmd`, "OFF");
        expect(e.state_attrs).toEqual({ zone: "hall" });
    });
});

describe("TDSiren websocket encoding", () => {
    it("supports volume and duration by default, like HA's MQTT siren", async () => {
        const { subs } = await wsRegistered(new TDSiren("ent1"));
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {},
            is_on: null,
            supported_features: ["turn_on", "turn_off", "volume_set", "duration"],
        });
    });

    it("derives features from options", async () => {
        const siren = new TDSiren("ent1", { ...TONES, support_duration: false, support_volume_set: false });
        siren.state = true;
        const { subs } = await wsRegistered(siren);
        expect(subs[0].msg.ha_properties).toMatchObject({ is_on: true, available_tones: ["bell", "siren"], supported_features: ["turn_on", "turn_off", "tones"] });
    });
});

describe("TDSiren MQTT encoding", () => {
    it("discovers with siren options and state_value_template", async () => {
        const { dd } = await discovered(new TDSiren("uuid:ent1", {
            available_tones: ["bell", "siren"], support_duration: false, support_volume_set: true,
        }));
        expect(dd).toMatchObject({
            command_topic: `${BASE}/cmd`,
            state_topic: `${BASE}/stat`,
            state_value_template: "{{ value_json.state }}",
            available_tones: ["bell", "siren"],
            support_duration: false,
            support_volume_set: true,
        });
        expect(dd.value_template).toBeUndefined();
    });

    it("handles plain ON/OFF command payloads", async () => {
        const e = new TDSiren("uuid:ent1");
        const { published, subscriptions } = await discovered(e);
        subscriptions[`${BASE}/cmd`](`${BASE}/cmd`, "ON");
        expect(lastState(published).state).toBe("ON");
        subscriptions[`${BASE}/cmd`](`${BASE}/cmd`, "OFF");
        expect(lastState(published).state).toBe("OFF");
    });

    it("handles HA's default JSON command, exposing tone/duration/volume_level", async () => {
        const e = new TDSiren("uuid:ent1", TONES);
        const { published, subscriptions } = await discovered(e);
        subscriptions[`${BASE}/cmd`](`${BASE}/cmd`, JSON.stringify({ state: "ON", tone: "bell", duration: 10, volume_level: 0.5 }));
        expect(e.state).toBe(true);
        expect(lastState(published)).toMatchObject({ state: "ON", attrs: { tone: "bell", duration: 10, volume_level: 0.5 } });
        subscriptions[`${BASE}/cmd`](`${BASE}/cmd`, JSON.stringify({ state: "OFF" }));
        expect(e.state).toBe(false);
    });

    it("ignores unrecognised command payloads", async () => {
        const e = new TDSiren("uuid:ent1");
        const { subscriptions } = await discovered(e);
        subscriptions[`${BASE}/cmd`](`${BASE}/cmd`, "nonsense");
        expect(e.state).toBeUndefined();
    });
});
