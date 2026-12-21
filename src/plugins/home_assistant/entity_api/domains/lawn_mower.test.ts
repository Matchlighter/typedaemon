import { BASE, ENTITY_ENCODINGS, EncodedCommand, discovered, flush, lastState, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { TDLawnMower } from "./lawn_mower";

const SERVICES = ["start_mowing", "pause", "dock", "stop"] as const;

interface CommandCase {
    title: string;
    stop?: boolean;
    cmd: EncodedCommand;
    invokes: [string, any[]][];
    optimistic: Partial<TDLawnMower>;
}

const CASES: CommandCase[] = [
    { title: "start_mowing", cmd: { mqtt: [["start_mowing_command", "start_mowing"]], ws: ["start_mowing"] }, invokes: [["start_mowing", []]], optimistic: { state: "mowing" } },
    { title: "pause", cmd: { mqtt: [["pause_command", "pause"]], ws: ["pause"] }, invokes: [["pause", []]], optimistic: { state: "paused" } },
    { title: "dock", cmd: { mqtt: [["dock_command", "dock"]], ws: ["dock"] }, invokes: [["dock", []]], optimistic: { state: "docked" } },
    { title: "stop", stop: true, cmd: { mqtt: [["stop_command", "stop"]], ws: ["stop"] }, invokes: [["stop", []]], optimistic: {} },
];

describe.each(Object.entries(ENTITY_ENCODINGS))("TDLawnMower commands over %s", (_name, connect) => {
    it.each(CASES)("$title", async ({ stop, cmd, invokes, optimistic }) => {
        const make = () => new TDLawnMower("uuid:ent1");
        const handled = make();
        const calls = recordHandlers(handled, stop ? SERVICES : SERVICES.filter(s => s != "stop"));
        expect(await (await connect(handled))(cmd)).toEqual([]);
        expect(calls).toEqual(invokes);

        // Without a handler, stop isn't offered (MQTT doesn't even subscribe to it)
        if (stop) return;
        const optimisticMower = make();
        await (await connect(optimisticMower))(cmd);
        expect(optimisticMower).toMatchObject(optimistic);
    });
});

describe("TDLawnMower state validation", () => {
    it("refuses an activity HA doesn't know", () => {
        const m = new TDLawnMower("ent1");
        expect(() => { m.state = "flying" as any }).toThrow(TypeError);
        m.state = "returning";
        expect(m.state).toBe("returning");
    });

    it("refuses a decorated activity HA doesn't know", () => {
        const m = new TDLawnMower("uuid:ent1");
        expect(() => m.applyDecoratedValue("flying")).toThrow(/'flying' is not a valid lawn_mower activity/);
        expect(m.state).toBeUndefined();
    });
});

describe("TDLawnMower websocket encoding", () => {
    it("advertises start_mowing, pause and dock", async () => {
        const { subs } = await wsRegistered(new TDLawnMower("ent1"));
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {}, activity: null,
            supported_features: ["start_mowing", "pause", "dock"],
        });
    });

    it("advertises stop only with an on_stop handler", async () => {
        const m = new TDLawnMower("ent1");
        m.on_stop = () => { };
        const { subs } = await wsRegistered(m);
        expect(subs[0].msg.ha_properties.supported_features).toEqual(["start_mowing", "pause", "dock", "stop"]);
    });

    it("sends the activity, following changes", async () => {
        const m = new TDLawnMower("ent1");
        m.state = "mowing";
        const { subs, requests } = await wsRegistered(m);
        expect(subs[0].msg.ha_properties.activity).toBe("mowing");
        m.state = "error";
        await flush();
        expect(requests.pop().ha_properties.activity).toBe("error");
    });

    it("sends the state of a decorated accessor, not this.state", async () => {
        const m = new TDLawnMower("ent1");
        (m as any).getState = () => "returning";
        const { subs } = await wsRegistered(m);
        expect(subs[0].msg.ha_properties.activity).toBe("returning");
    });
});

describe("TDLawnMower MQTT encoding", () => {
    it("discovers per-command topics and the activity topic, without a primary command or state topic", async () => {
        const { dd, subscriptions } = await discovered(new TDLawnMower("uuid:ent1"));
        expect(dd).toMatchObject({
            start_mowing_command_topic: `${BASE}/cmd/start_mowing_command`,
            pause_command_topic: `${BASE}/cmd/pause_command`,
            dock_command_topic: `${BASE}/cmd/dock_command`,
            activity_state_topic: `${BASE}/stat`,
            activity_value_template: "{{ value_json.state }}",
        });
        for (const k of ["command_topic", "state_topic", "value_template", "stop_command_topic"]) expect(dd[k]).toBeUndefined();
        expect(Object.keys(subscriptions).sort()).toEqual(["dock_command", "pause_command", "start_mowing_command"].map(k => `${BASE}/cmd/${k}`));
    });

    it("enables stop only with an on_stop handler", async () => {
        const m = new TDLawnMower("uuid:ent1");
        m.on_stop = () => { };
        const { dd, subscriptions } = await discovered(m);
        expect(dd.stop_command_topic).toBe(`${BASE}/cmd/stop_command`);
        expect(Object.keys(subscriptions)).toContain(`${BASE}/cmd/stop_command`);
    });

    it("publishes the activity as text, 'None' when unknown", async () => {
        const m = new TDLawnMower("uuid:ent1");
        const { published } = await discovered(m);
        expect(lastState(published).state).toBe("None");
        m.state = "mowing";
        expect(lastState(published).state).toBe("mowing");
    });

    it("publishes the state of a decorated accessor", async () => {
        const m = new TDLawnMower("uuid:ent1");
        (m as any).getState = () => "docked";
        const { published } = await discovered(m);
        expect(lastState(published).state).toBe("docked");
    });

    it("ignores unknown payloads", async () => {
        const m = new TDLawnMower("uuid:ent1");
        const { send } = await discovered(m);
        m.on_start_mowing = vi.fn();
        send("start_mowing_command", "bogus");
        expect(m.on_start_mowing).not.toHaveBeenCalled();
    });
});
