import { BASE, ENTITY_ENCODINGS, EncodedCommand, discovered, flush, lastState, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { runInAction } from "mobx";
import { AlarmControlPanelOptions, TDAlarmControlPanel } from "./alarm_control_panel";

describe("TDAlarmControlPanel MQTT encoding", () => {
    it("discovers with JSON command template and string state", async () => {
        const { dd, subscriptions } = await discovered(new TDAlarmControlPanel("uuid:ent1"));
        expect(dd).toMatchObject({
            command_topic: `${BASE}/cmd`,
            state_topic: `${BASE}/stat`,
            value_template: "{{ value_json.state }}",
            command_template: '{"action":"{{ action }}","code":{{ code | tojson }}}',
        });
        expect(Object.keys(subscriptions)).toEqual([`${BASE}/cmd`]);
    });

    it("passes code options and supported_features", async () => {
        const { dd } = await discovered(new TDAlarmControlPanel("uuid:ent1", {
            code: "REMOTE_CODE", code_arm_required: false, code_disarm_required: true, code_trigger_required: false,
            supported_features: ["arm_home", "arm_away"],
        }));
        expect(dd).toMatchObject({
            code: "REMOTE_CODE", code_arm_required: false, code_disarm_required: true, code_trigger_required: false,
            supported_features: ["arm_home", "arm_away"],
        });
    });

    it("omits unset options", async () => {
        const { dd } = await discovered(new TDAlarmControlPanel("uuid:ent1"));
        for (const k of ["code", "code_arm_required", "supported_features"]) expect(dd).not.toHaveProperty(k);
    });

    it.each([
        ["ARM_HOME", "armed_home"], ["ARM_AWAY", "armed_away"], ["ARM_NIGHT", "armed_night"],
        ["ARM_VACATION", "armed_vacation"], ["ARM_CUSTOM_BYPASS", "armed_custom_bypass"],
        ["TRIGGER", "triggered"], ["DISARM", "disarmed"],
    ])("applies %s optimistically -> %s", async (action, state) => {
        const e = new TDAlarmControlPanel("uuid:ent1");
        const { send, published } = await discovered(e);
        send("command", JSON.stringify({ action, code: "" }));
        expect(lastState(published)).toMatchObject({ state });
        expect(e.state).toBe(state);
    });

    it("routes to handlers with code instead of applying", async () => {
        const e = new TDAlarmControlPanel("uuid:ent1");
        const { send } = await discovered(e);
        e.on_arm_home = vi.fn(); e.on_arm_away = vi.fn(); e.on_arm_night = vi.fn();
        e.on_arm_vacation = vi.fn(); e.on_arm_custom_bypass = vi.fn(); e.on_disarm = vi.fn(); e.on_trigger = vi.fn();
        send("command", JSON.stringify({ action: "ARM_HOME", code: "1234" }));
        send("command", JSON.stringify({ action: "ARM_AWAY", code: null }));
        send("command", JSON.stringify({ action: "ARM_NIGHT", code: "" }));
        send("command", JSON.stringify({ action: "ARM_VACATION", code: "" }));
        send("command", JSON.stringify({ action: "ARM_CUSTOM_BYPASS", code: "" }));
        send("command", JSON.stringify({ action: "DISARM", code: "9" }));
        send("command", JSON.stringify({ action: "TRIGGER", code: "" }));
        expect(e.on_arm_home).toHaveBeenCalledWith("1234");
        expect(e.on_arm_away).toHaveBeenCalledWith(undefined);
        expect(e.on_arm_night).toHaveBeenCalledWith(undefined);
        expect(e.on_disarm).toHaveBeenCalledWith("9");
        for (const h of [e.on_arm_vacation, e.on_arm_custom_bypass, e.on_trigger]) expect(h).toHaveBeenCalledTimes(1);
        expect(e.state).toBeUndefined();
    });

    it("accepts bare action payloads and ignores unknown ones", async () => {
        const e = new TDAlarmControlPanel("uuid:ent1");
        const { send } = await discovered(e);
        send("command", "ARM_AWAY");
        expect(e.state).toBe("armed_away");
        send("command", "bogus");
        send("command", "{not json");
        expect(e.state).toBe("armed_away");
    });

    it("publishes transitional states set by the app", async () => {
        const e = new TDAlarmControlPanel("uuid:ent1");
        const { published } = await discovered(e);
        runInAction(() => { e.state = "arming" });
        expect(lastState(published)).toMatchObject({ state: "arming" });
    });
});

const SERVICES = ["arm_home", "arm_away", "arm_night", "arm_vacation", "arm_custom_bypass", "disarm", "trigger"] as const;
const act = (action: string, code: string | null = "") => JSON.stringify({ action, code });

interface CommandCase {
    title: string;
    options?: AlarmControlPanelOptions;
    cmd: EncodedCommand;
    invokes: [string, any[]][];
    optimistic: Partial<TDAlarmControlPanel>;
    error?: RegExp;
}

const CASES: CommandCase[] = [
    ...([
        ["arm_home", "ARM_HOME", "armed_home"], ["arm_away", "ARM_AWAY", "armed_away"], ["arm_night", "ARM_NIGHT", "armed_night"],
        ["arm_vacation", "ARM_VACATION", "armed_vacation"], ["arm_custom_bypass", "ARM_CUSTOM_BYPASS", "armed_custom_bypass"],
        ["disarm", "DISARM", "disarmed"], ["trigger", "TRIGGER", "triggered"],
    ] as const).map(([service, payload, state]): CommandCase => ({
        title: service, options: { code: "REMOTE_CODE" },
        cmd: { mqtt: [["command", act(payload, "1234")]], ws: [service, { code: "1234" }] },
        invokes: [[service, ["1234"]]], optimistic: { state },
    })),
    {
        title: "no code is undefined", options: {},
        cmd: { mqtt: [["command", act("ARM_AWAY", "")]], ws: ["arm_away"] }, invokes: [["arm_away", [undefined]]], optimistic: { state: "armed_away" },
    },
    {
        title: "refuses a wrong local code", options: { code: "1234" },
        cmd: { mqtt: [["command", act("DISARM", "0000")]], ws: ["disarm", { code: "0000" }] },
        invokes: [], optimistic: { state: undefined }, error: /Wrong code entered for disarm/,
    },
    {
        title: "accepts the local code", options: { code: "1234" },
        cmd: { mqtt: [["command", act("DISARM", "1234")]], ws: ["disarm", { code: "1234" }] },
        invokes: [["disarm", ["1234"]]], optimistic: { state: "disarmed" },
    },
    {
        title: "refuses a missing remote code", options: { code: "REMOTE_CODE" },
        cmd: { mqtt: [["command", act("ARM_HOME", "")]], ws: ["arm_home"] },
        invokes: [], optimistic: { state: undefined }, error: /Wrong code entered for arm_home/,
    },
    {
        title: "skips the code check when not required", options: { code: "1234", code_arm_required: false },
        cmd: { mqtt: [["command", act("ARM_HOME", "")]], ws: ["arm_home"] },
        invokes: [["arm_home", [undefined]]], optimistic: { state: "armed_home" },
    },
    {
        title: "refuses a feature that isn't enabled", options: { supported_features: ["arm_home"] },
        cmd: { mqtt: [["command", act("TRIGGER")]], ws: ["trigger"] },
        invokes: [], optimistic: { state: undefined }, error: /trigger is not enabled/,
    },
];

describe.each(Object.entries(ENTITY_ENCODINGS))("TDAlarmControlPanel commands over %s", (_name, connect) => {
    it.each(CASES)("$title", async ({ options, cmd, invokes, optimistic, error }) => {
        const handled = new TDAlarmControlPanel("uuid:ent1", options);
        const calls = recordHandlers(handled, SERVICES);
        const errors = await (await connect(handled))(cmd);
        expect(calls).toEqual(invokes);
        expect(errors).toEqual(error ? [expect.stringMatching(error)] : []);

        const optimisticEntity = new TDAlarmControlPanel("uuid:ent1", options);
        await (await connect(optimisticEntity))(cmd);
        expect(optimisticEntity).toMatchObject(optimistic);
    });
});

describe("TDAlarmControlPanel websocket encoding", () => {
    it("sends a minimal panel: all features, code required", async () => {
        const { subs } = await wsRegistered(new TDAlarmControlPanel("ent1"));
        expect(subs[0].msg.ha_properties).toEqual({
            name: "ent1", extra_state_attributes: {}, alarm_state: null, code_format: null, code_arm_required: true,
            supported_features: ["arm_home", "arm_away", "arm_night", "arm_vacation", "arm_custom_bypass", "trigger"],
        });
    });

    it.each([["1234", "number"], ["REMOTE_CODE", "number"], ["REMOTE_CODE_TEXT", "text"], ["ab12", "text"]])("code %s has format %s", async (code, format) => {
        const { subs } = await wsRegistered(new TDAlarmControlPanel("ent1", { code }));
        expect(subs[0].msg.ha_properties.code_format).toBe(format);
    });

    it("sends options and state", async () => {
        const e = new TDAlarmControlPanel("ent1", { supported_features: ["arm_home"], code_arm_required: false });
        e.state = "armed_home";
        const { subs, requests } = await wsRegistered(e);
        expect(subs[0].msg.ha_properties).toMatchObject({ alarm_state: "armed_home", supported_features: ["arm_home"], code_arm_required: false });
        e.state = "pending";
        await flush();
        expect(requests.pop().ha_properties).toMatchObject({ alarm_state: "pending" });
    });
});
