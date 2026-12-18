import { BASE, ENTITY_ENCODINGS, EncodedCommand, discovered, flush, lastState, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { TDVacuum, VacuumOptions } from "./vacuum";

describe("TDVacuum MQTT encoding", () => {
    it("discovers command + state topics, no value_template", async () => {
        const { dd, subscriptions } = await discovered(new TDVacuum("uuid:ent1"));
        expect(dd).toMatchObject({ command_topic: `${BASE}/cmd`, state_topic: `${BASE}/stat` });
        expect(dd.value_template).toBeUndefined();
        for (const k of ["set_fan_speed_topic", "send_command_topic", "fan_speed_list", "supported_features"]) {
            expect(dd[k]).toBeUndefined();
        }
        expect(Object.keys(subscriptions)).toEqual([`${BASE}/cmd`]);
    });

    it("publishes state strings in JSON", async () => {
        const e = new TDVacuum("uuid:ent1");
        const { published } = await discovered(e);
        e.state = "cleaning";
        await new Promise(r => setTimeout(r, 0));
        expect(lastState(published)).toMatchObject({ state: "cleaning" });
    });

    it("passes supported_features", async () => {
        const { dd } = await discovered(new TDVacuum("uuid:ent1", { supported_features: ["start", "pause", "locate"] }));
        expect(dd.supported_features).toEqual(["start", "pause", "locate"]);
    });

    it("routes commands to handlers, else ignores; unknown payloads dropped", async () => {
        const e = new TDVacuum("uuid:ent1");
        const { send } = await discovered(e);
        const names = ["start", "pause", "stop", "return_to_base", "clean_spot", "locate"] as const;
        for (const n of names) (e as any)[`on_${n}`] = vi.fn();
        for (const n of names) send("command", n);
        send("command", "bogus");
        for (const n of names) expect((e as any)[`on_${n}`]).toHaveBeenCalledTimes(1);
    });

    it("honours custom payloads", async () => {
        const e = new TDVacuum("uuid:ent1", { payload_start: "go", payload_return_to_base: "home" });
        const { dd, send } = await discovered(e);
        expect(dd).toMatchObject({ payload_start: "go", payload_return_to_base: "home" });
        e.on_start = vi.fn(); e.on_return_to_base = vi.fn();
        send("command", "go"); send("command", "home"); send("command", "start");
        expect(e.on_start).toHaveBeenCalledTimes(1);
        expect(e.on_return_to_base).toHaveBeenCalledTimes(1);
    });

    describe("fan speed", () => {
        it("discovers and publishes fan_speed", async () => {
            const e = new TDVacuum("uuid:ent1", { fan_speed_list: ["min", "max"] });
            const { dd, subscriptions, send, published } = await discovered(e);
            expect(dd).toMatchObject({ fan_speed_list: ["min", "max"], set_fan_speed_topic: `${BASE}/cmd/set_fan_speed` });
            expect(Object.keys(subscriptions)).toContain(`${BASE}/cmd/set_fan_speed`);
            send("set_fan_speed", "max");
            expect(lastState(published)).toMatchObject({ fan_speed: "max" });
            send("set_fan_speed", "nope");
            expect(e.fan_speed).toBe("max");
            e.on_set_fan_speed = vi.fn();
            send("set_fan_speed", "min");
            expect(e.on_set_fan_speed).toHaveBeenCalledWith("min");
            expect(e.fan_speed).toBe("max");
        });
    });

    describe("send_command", () => {
        it("discovers and routes raw/JSON payloads", async () => {
            const e = new TDVacuum("uuid:ent1", { send_command: true });
            const { dd, send } = await discovered(e);
            expect(dd.send_command_topic).toBe(`${BASE}/cmd/send_command`);
            e.on_send_command = vi.fn();
            send("send_command", "dock");
            send("send_command", '{"command":"go_to","x":1}');
            send("send_command", { command: "spot", y: 2 }); // already JSON-decoded by the subscription
            expect(e.on_send_command).toHaveBeenNthCalledWith(1, "dock");
            expect(e.on_send_command).toHaveBeenNthCalledWith(2, "go_to", { x: 1 });
            expect(e.on_send_command).toHaveBeenNthCalledWith(3, "spot", { y: 2 });
        });

        it("ignores malformed JSON and JSON without a command", async () => {
            const e = new TDVacuum("uuid:ent1", { send_command: true });
            const { send } = await discovered(e);
            e.on_send_command = vi.fn();
            send("send_command", '{"command":');
            send("send_command", '{"x":1}');
            expect(e.on_send_command).not.toHaveBeenCalled();
        });
    });
});

const SERVICES = ["start", "pause", "stop", "return_to_base", "clean_spot", "locate", "set_fan_speed", "send_command"] as const;
const ALL: VacuumOptions = { fan_speed_list: ["min", "max"], send_command: true };

interface CommandCase {
    title: string;
    options?: VacuumOptions;
    cmd: EncodedCommand;
    invokes: [string, any[]][];
    optimistic: Partial<TDVacuum>;
    error?: RegExp;
}

const CASES: CommandCase[] = [
    ...(["start", "pause", "stop", "return_to_base", "clean_spot", "locate"] as const).map((service): CommandCase => ({
        title: service, cmd: { mqtt: [["command", service]], ws: [service] }, invokes: [[service, []]], optimistic: {},
    })),
    {
        title: "set fan speed", cmd: { mqtt: [["set_fan_speed", "max"]], ws: ["set_fan_speed", { fan_speed: "max" }] },
        invokes: [["set_fan_speed", ["max"]]], optimistic: { fan_speed: "max" },
    },
    {
        title: "refuses an unknown fan speed", cmd: { mqtt: [["set_fan_speed", "nope"]], ws: ["set_fan_speed", { fan_speed: "nope" }] },
        invokes: [], optimistic: { fan_speed: undefined }, error: /'nope' is not one of the fan speeds/,
    },
    {
        title: "send a command", cmd: { mqtt: [["send_command", "dock"]], ws: ["send_command", { command: "dock" }] },
        invokes: [["send_command", ["dock"]]], optimistic: {},
    },
    {
        title: "send a command with params",
        cmd: { mqtt: [["send_command", '{"command":"go_to","x":1}']], ws: ["send_command", { command: "go_to", params: { x: 1 } }] },
        invokes: [["send_command", ["go_to", { x: 1 }]]], optimistic: {},
    },
];

describe.each(Object.entries(ENTITY_ENCODINGS))("TDVacuum commands over %s", (_name, connect) => {
    it.each(CASES)("$title", async ({ options, cmd, invokes, optimistic, error }) => {
        const handled = new TDVacuum("uuid:ent1", options ?? ALL);
        const calls = recordHandlers(handled, SERVICES);
        const errors = await (await connect(handled))(cmd);
        expect(calls).toEqual(invokes);
        expect(errors).toEqual(error ? [expect.stringMatching(error)] : []);

        const optimisticEntity = new TDVacuum("uuid:ent1", options ?? ALL);
        await (await connect(optimisticEntity))(cmd);
        expect(optimisticEntity).toMatchObject(optimistic);
    });
});

describe("TDVacuum service validation", () => {
    it("refuses send_command when not enabled (no topic over MQTT)", async () => {
        const e = new TDVacuum("uuid:ent1");
        e.on_send_command = vi.fn();
        await expect(e.invoke("send_command", ["dock"])).rejects.toThrow(/send_command is not enabled/);
        expect(e.on_send_command).not.toHaveBeenCalled();
    });
});

describe("TDVacuum websocket encoding", () => {
    it("sends a minimal vacuum with HA's default features", async () => {
        const { subs } = await wsRegistered(new TDVacuum("ent1"));
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {}, activity: null, fan_speed_list: [],
            supported_features: ["start", "stop", "return_home", "clean_spot"],
        });
    });

    it("sends options and state", async () => {
        const e = new TDVacuum("ent1", { ...ALL, supported_features: ["start", "pause", "fan_speed", "send_command", "locate"] });
        e.state = "cleaning";
        e.fan_speed = "min";
        const { subs, requests } = await wsRegistered(e);
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {}, activity: "cleaning", fan_speed: "min", fan_speed_list: ["min", "max"],
            supported_features: ["start", "pause", "fan_speed", "send_command", "locate"],
        });
        e.state = "returning";
        e.fan_speed = "max";
        await flush();
        expect(requests.pop().ha_properties).toMatchObject({ activity: "returning", fan_speed: "max" });
    });

    it("doesn't advertise what the options don't support", async () => {
        const e = new TDVacuum("ent1", { supported_features: ["start", "fan_speed", "send_command", "status"] });
        const { subs } = await wsRegistered(e);
        expect(subs[0].msg.ha_properties.supported_features).toEqual(["start"]);
        expect(subs[0].msg.ha_properties).not.toHaveProperty("fan_speed");
    });

    it("sends only object params of send_command, like MQTT", async () => {
        const e = new TDVacuum("ent1", ALL);
        const calls = recordHandlers(e, SERVICES);
        await e["ws_handle_service"]("send_command", { command: "go", params: [1, 2] });
        expect(calls).toEqual([["send_command", ["go"]]]);
    });
});
