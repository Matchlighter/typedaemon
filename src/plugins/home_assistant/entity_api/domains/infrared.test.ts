import { BASE, ENTITY_ENCODINGS, EncodedCommand, discovered, flush, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { InfraredCommand, TDInfraredEmitter, TDInfraredReceiver } from "./infrared";

// NEC address 0x04 command 0x08, abbreviated
const NEC: InfraredCommand = { timings: [9000, -4500, 562, -1687, 562], modulation: 38000, repeat_count: 0 };

interface CommandCase {
    title: string;
    cmd: EncodedCommand;
    invokes: [string, any[]][];
    error?: RegExp;
}

const CASES: CommandCase[] = [
    { title: "send a command", cmd: { mqtt: [["command", NEC]], ws: ["send_command", { command: NEC }] }, invokes: [["send_command", [NEC]]] },
    {
        title: "send a command HA sent as a JSON string", cmd: { mqtt: [["command", JSON.stringify(NEC)]], ws: ["send_command", { command: NEC }] },
        invokes: [["send_command", [NEC]]],
    },
    {
        // HA's encoder put the repeats in `timings`: the app has none left to send
        title: "zeroes the repeat count of a command with repeats", cmd: { mqtt: [["command", { ...NEC, repeat_count: 2 }]], ws: ["send_command", { command: { ...NEC, repeat_count: 2 } }] },
        invokes: [["send_command", [NEC]]],
    },
    ...([
        ["no timings", { ...NEC, timings: [] }],
        ["non-integer timings", { ...NEC, timings: [9000.5] }],
        ["a missing modulation", { timings: NEC.timings, repeat_count: 0 }],
        ["a non-object", "not json"],
    ] as const).map(([what, command]): CommandCase => ({
        title: `refuses ${what}`, cmd: { mqtt: [["command", command]], ws: ["send_command", { command }] }, invokes: [], error: /Invalid infrared command/,
    })),
];

describe.each(Object.entries(ENTITY_ENCODINGS))("TDInfraredEmitter commands over %s", (_name, connect) => {
    it.each(CASES)("$title", async ({ cmd, invokes, error }) => {
        const e = new TDInfraredEmitter("uuid:ent1");
        const calls = recordHandlers(e, ["send_command"]);
        const errors = await (await connect(e))(cmd);
        expect(calls).toEqual(invokes);
        expect(errors).toEqual(error ? [expect.stringMatching(error)] : []);
    });

    it("refuses commands without a handler", async () => {
        const errors = await (await connect(new TDInfraredEmitter("uuid:ent1")))(CASES[0].cmd);
        expect(errors).toEqual([expect.stringMatching(/No on_send_command handler/)]);
    });
});

describe("TDInfraredEmitter encodings", () => {
    it("registers as an emitter over the websocket", async () => {
        const { subs } = await wsRegistered(new TDInfraredEmitter("ent1", { icon: "mdi:remote" }));
        expect(subs[0].msg.unique_id).toBe("td-app1-infrared_emitter-ent1");
        expect(subs[0].msg.ha_properties).toEqual({ name: "ent1", extra_state_attributes: {}, icon: "mdi:remote", device_class: "emitter" });
        expect(subs[0].msg.services).toBeUndefined();
    });

    it("discovers an emitter schema with a command topic over MQTT", async () => {
        const { dd } = await discovered(new TDInfraredEmitter("uuid:ent1", { mqtt: { retain: true } }));
        expect(dd).toMatchObject({ schema: "emitter", command_topic: `${BASE}/cmd`, retain: true });
        expect(dd).not.toHaveProperty("state_topic");
        expect(dd).not.toHaveProperty("value_template");
    });
});

describe("TDInfraredReceiver", () => {
    const SIGNAL = { timings: [9000, -4500, 562], modulation: 38000 };

    it("registers as a receiver over the websocket", async () => {
        const { subs } = await wsRegistered(new TDInfraredReceiver("ent1"));
        expect(subs[0].msg.unique_id).toBe("td-app1-infrared_receiver-ent1");
        expect(subs[0].msg.ha_properties).toEqual({ name: "ent1", extra_state_attributes: {}, device_class: "receiver" });
    });

    it("reports received signals over the websocket", async () => {
        const e = new TDInfraredReceiver("ent1");
        const { requests } = await wsRegistered(e);
        e.received(SIGNAL);
        e.received({ timings: [562] });
        await flush();
        expect(requests.filter(r => r.type == "typedaemon/entity/fire")).toEqual([
            { type: "typedaemon/entity/fire", unique_id: "td-app1-infrared_receiver-ent1", domain: "infrared", signal: SIGNAL },
            { type: "typedaemon/entity/fire", unique_id: "td-app1-infrared_receiver-ent1", domain: "infrared", signal: { timings: [562], modulation: null } },
        ]);
    });

    it("discovers a receiver whose signals arrive on their own topic over MQTT", async () => {
        const { dd } = await discovered(new TDInfraredReceiver("uuid:ent1"));
        expect(dd).toMatchObject({ schema: "receiver", state_topic: `${BASE}/signal`, json_attributes_topic: `${BASE}/stat` });
        expect(dd).not.toHaveProperty("command_topic");
        expect(dd).not.toHaveProperty("value_template");
    });

    it("publishes received signals unretained over MQTT", async () => {
        const e = new TDInfraredReceiver("uuid:ent1");
        const { published } = await discovered(e);
        e.received(SIGNAL);
        expect(published.filter(p => p.topic == `${BASE}/signal`)).toEqual([
            { topic: `${BASE}/signal`, payload: JSON.stringify(SIGNAL), opts: { retain: false } },
        ]);
    });

    it.each([
        ["no timings", { timings: [] }],
        ["non-integer timings", { timings: [1.5] }],
        ["a non-integer modulation", { timings: [562], modulation: 38.5 }],
    ])("refuses %s", async (_what, signal) => {
        const e = new TDInfraredReceiver("ent1");
        const { requests } = await wsRegistered(e);
        expect(() => e.received(signal as any)).toThrow(/Invalid infrared signal/);
        expect(requests.filter(r => r.type == "typedaemon/entity/fire")).toEqual([]);
    });
});
