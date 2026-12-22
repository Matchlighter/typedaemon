import { BASE, ENTITY_ENCODINGS, EncodedCommand, discovered, flush, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { TDBinarySensor } from "./binary_sensor";
import { TDButton } from "./button";
import { TDDeviceTracker } from "./device_tracker";
import { TDDeviceTrigger } from "./device_trigger";
import { TDEvent } from "./event";
import { TDImage } from "./image";
import { TDNotify } from "./notify";
import { TDNumber } from "./number";
import { TDScene } from "./scene";
import { TDSelect } from "./select";
import { TDSensor } from "./sensor";
import { TDText } from "./text";

const cmd = `${BASE}/cmd`;

describe("MQTT encoding: discovery payloads of the simpler domains", () => {
    it("binary_sensor passes its options through", async () => {
        const { dd } = await discovered(new TDBinarySensor("uuid:ent1", { device_class: "door", force_update: true, mqtt: { expire_after: 30, off_delay: 5 } }));
        expect(dd).toMatchObject({ device_class: "door", expire_after: 30, off_delay: 5, force_update: true, state_topic: `${BASE}/stat` });
    });

    it("number passes its range options through", async () => {
        const { dd } = await discovered(new TDNumber("uuid:ent1", { min: 1, max: 9, step: 2, mode: "slider", unit_of_measurement: "%" }));
        expect(dd).toMatchObject({ min: 1, max: 9, step: 2, mode: "slider", unit_of_measurement: "%", command_topic: cmd });
    });

    it("select passes its choices through", async () => {
        const { dd } = await discovered(new TDSelect("uuid:ent1", { options: ["a", "b"] }));
        expect(dd.options).toEqual(["a", "b"]);
    });

    it("text passes its constraints through", async () => {
        const { dd } = await discovered(new TDText("uuid:ent1", { min: 1, max: 8, mode: "password", pattern: "^[a-z]+$" }));
        expect(dd).toMatchObject({ min: 1, max: 8, mode: "password", pattern: "^[a-z]+$" });
    });

    it("button passes its device_class through", async () => {
        expect((await discovered(new TDButton("uuid:ent1", { device_class: "restart" }))).dd.device_class).toBe("restart");
    });

    it("device_tracker resets to by_gps and passes source_type", async () => {
        const { dd } = await discovered(new TDDeviceTracker("uuid:ent1", { source_type: "router" }));
        expect(dd).toMatchObject({ source_type: "router", payload_reset: "by_gps" });
    });

    it("image publishes its state as the url_topic", async () => {
        const { dd } = await discovered(new TDImage("uuid:ent1"));
        expect(dd.url_topic).toBe(`${BASE}/stat`);
        expect(dd.url_template).toBe("{{ value_json.state }}");
        expect(dd.state_topic).toBeUndefined();
        expect(dd.value_template).toBeUndefined();
    });

    it("event passes its types through", async () => {
        const { dd } = await discovered(new TDEvent("uuid:ent1", { event_types: ["press", "hold"], device_class: "button" }));
        expect(dd).toMatchObject({ event_types: ["press", "hold"], device_class: "button" });
    });

    it("device trigger discovers as a device_automation trigger on the state topic", async () => {
        const { dd, published } = await discovered(new TDDeviceTrigger("uuid:ent1", { type: "button_short_press", subtype: "button_1" }));
        expect(dd).toMatchObject({ automation_type: "trigger", type: "button_short_press", subtype: "button_1", topic: `${BASE}/stat`, payload: "TRIGGER" });
        expect(dd.state_topic).toBeUndefined();
        expect(published.some(p => p.topic.startsWith("homeassistant/device_automation/"))).toBe(true);
    });
});

interface CommandCase {
    title: string;
    cmd: EncodedCommand;
    /** `[service, args]` handler calls, in order */
    invokes: [string, any[]][];
    /** Error both encodings report (and no handler call) */
    error?: RegExp;
}

type Domain = { name: string, make: () => any, services: readonly string[], cases: CommandCase[] };

const DOMAINS: Domain[] = [
    {
        name: "button", make: () => new TDButton("uuid:ent1"), services: ["pressed"],
        cases: [{ title: "press", cmd: { mqtt: [["command", "PRESS"]], ws: ["pressed"] }, invokes: [["pressed", []]] }],
    },
    {
        name: "notify", make: () => new TDNotify("uuid:ent1"), services: ["send_message"],
        cases: [
            { title: "send_message", cmd: { mqtt: [["command", "hello"]], ws: ["send_message", { message: "hello" }] }, invokes: [["send_message", ["hello"]]] },
        ],
    },
    {
        name: "scene", make: () => new TDScene("uuid:ent1"), services: ["pressed"],
        cases: [
            { title: "activate", cmd: { mqtt: [["command", "ON"]], ws: ["pressed"] }, invokes: [["pressed", []]] },
        ],
    },
    {
        name: "number", make: () => new TDNumber("uuid:ent1", { min: 1, max: 10 }), services: ["set_value"],
        cases: [
            { title: "set_value", cmd: { mqtt: [["command", "5"]], ws: ["set_value", { value: 5 }] }, invokes: [["set_value", [5]]] },
            { title: "fractions", cmd: { mqtt: [["command", "2.5"]], ws: ["set_value", { value: 2.5 }] }, invokes: [["set_value", [2.5]]] },
            { title: "refuses out of range", cmd: { mqtt: [["command", "11"]], ws: ["set_value", { value: 11 }] }, invokes: [], error: /value must be in 1\.\.10/ },
        ],
    },
    {
        name: "select", make: () => new TDSelect("uuid:ent1", { options: ["a", "b"] }), services: ["select_option"],
        cases: [
            { title: "select_option", cmd: { mqtt: [["command", "b"]], ws: ["select_option", { option: "b" }] }, invokes: [["select_option", ["b"]]] },
            { title: "refuses unknown options", cmd: { mqtt: [["command", "c"]], ws: ["select_option", { option: "c" }] }, invokes: [], error: /'c' is not one of the options/ },
        ],
    },
    {
        name: "text", make: () => new TDText("uuid:ent1", { min: 1, max: 4, pattern: "[a-z]+" }), services: ["set_value"],
        cases: [
            { title: "set_value", cmd: { mqtt: [["command", "abc"]], ws: ["set_value", { value: "abc" }] }, invokes: [["set_value", ["abc"]]] },
            { title: "refuses too long", cmd: { mqtt: [["command", "abcde"]], ws: ["set_value", { value: "abcde" }] }, invokes: [], error: /length of the text must be in 1\.\.4/ },
            { title: "refuses a mismatch", cmd: { mqtt: [["command", "1a"]], ws: ["set_value", { value: "1a" }] }, invokes: [], error: /doesn't match pattern/ },
        ],
    },
];

describe.each(Object.entries(ENTITY_ENCODINGS))("simple domain commands over %s", (_encoding, connect) => {
    describe.each(DOMAINS.map(d => [d.name, d] as const))("%s", (_name, { make, services, cases }) => {
        it.each(cases)("$title", async ({ cmd, invokes, error }) => {
            const entity = make();
            const calls = recordHandlers(entity, services);
            const errors = await (await connect(entity))(cmd);
            expect(calls).toEqual(invokes);
            if (error) expect(errors.join()).toMatch(error);
            else expect(errors).toEqual([]);
        });

        it("applies the command to the state when no handler is set", async () => {
            const entity = make();
            const stateful = ["number", "select", "text"].includes(entity.constructor.domain);
            const ok = cases.find(c => !c.error)!;
            await (await connect(entity))(ok.cmd);
            if (stateful) expect(entity.state).toBe(ok.invokes[0][1][0]);
            else expect(entity.state).toBeUndefined();
        });
    });

    it("notify passes the title over the integration only", async () => {
        if (_encoding != "websocket") return;
        const entity = new TDNotify("uuid:ent1");
        const calls = recordHandlers(entity, ["send_message"]);
        await (await connect(entity))({ mqtt: [], ws: ["send_message", { message: "hello", title: "Hi" }] });
        expect(calls).toEqual([["send_message", ["hello", "Hi"]]]);
    });

    it("button ignores other payloads", async () => {
        if (_encoding != "mqtt") return;
        const entity = new TDButton("uuid:ent1");
        const calls = recordHandlers(entity, ["pressed"]);
        await (await connect(entity))({ mqtt: [["command", "other"]], ws: ["pressed"] });
        expect(calls).toEqual([]);
    });
});

describe("MQTT encoding: other commands and events", () => {
    it("number ignores payloads that aren't numbers", async () => {
        const e = new TDNumber("uuid:ent1");
        const calls = recordHandlers(e, ["set_value"]);
        const { send } = await discovered(e);
        send("command", "abc");
        expect(calls).toEqual([]);
    });

    it("device trigger and event publish the trigger/event payload, not state", async () => {
        const trig = new TDDeviceTrigger("uuid:ent1", { type: "t", subtype: "s" });
        const a = await discovered(trig);
        trig.trigger();
        expect(a.published.pop()).toMatchObject({ topic: `${BASE}/stat`, payload: "TRIGGER" });

        const ev = new TDEvent("uuid:ent1", { event_types: ["press"] });
        const b = await discovered(ev);
        ev.fire("press");
        expect(b.published.pop()).toMatchObject({ topic: `${BASE}/stat`, payload: JSON.stringify({ event_type: "press" }) });
        ev.fire("press", { count: 2 });
        expect(JSON.parse(b.published.pop().payload)).toEqual({ event_type: "press", count: 2 });
    });
});

describe("websocket encoding of the simpler domains", () => {
    const props = async (entity: object) => (await wsRegistered(entity)).subs[0].msg.ha_properties;

    it("sensor", async () => {
        expect(await props(new TDSensor("ent1"))).toEqual({
            name: "ent1", extra_state_attributes: {}, native_value: null,
        });
        const s = new TDSensor("ent1", {
            device_class: "energy", state_class: "total", unit_of_measurement: "kWh", suggested_display_precision: 2, force_update: true,
        });
        s.updateWithReset(4.5, new Date("2026-01-01T00:00:00Z"));
        expect(await props(s)).toMatchObject({
            device_class: "energy", state_class: "total", native_unit_of_measurement: "kWh", suggested_display_precision: 2,
            force_update: true, native_value: 4.5, last_reset: "2026-01-01T00:00:00.000Z",
        });
    });

    it("sensor sends dates as ISO strings and skips state_class for non-numeric device classes", async () => {
        const s = new TDSensor("ent1", { device_class: "timestamp" });
        s.state = new Date("2026-01-02T03:04:05Z");
        const p = await props(s);
        expect(p.native_value).toBe("2026-01-02T03:04:05.000Z");
        expect(p).not.toHaveProperty("state_class");
    });

    it("sensor follows state changes", async () => {
        const s = new TDSensor("ent1");
        const { requests } = await wsRegistered(s);
        s.state = 7;
        await flush();
        expect(requests.pop().ha_properties).toMatchObject({ native_value: 7 });
    });

    it("binary_sensor", async () => {
        const b = new TDBinarySensor("ent1", { device_class: "door", force_update: true });
        expect(await props(b)).toEqual({ name: "ent1", extra_state_attributes: {}, device_class: "door", force_update: true, is_on: null });
        b.state = false;
        expect((await props(b)).is_on).toBe(false);
    });

    it("warns about the MQTT-only expire_after and off_delay", async () => {
        const { logs } = await wsRegistered(new TDBinarySensor("ent1", { mqtt: { expire_after: 30, off_delay: 5 } }));
        expect(logs.map(l => l.message).join()).toMatch(/mqtt\.expire_after, mqtt\.off_delay/);
    });

    it("scene passes the activation's transition to on_pressed", async () => {
        const e = new TDScene("uuid:ent1");
        const calls = recordHandlers(e, ["pressed"]);
        expect(await (await ENTITY_ENCODINGS.websocket(e))({ mqtt: [], ws: ["pressed", { transition: 2 }] })).toEqual([]);
        expect(calls).toEqual([["pressed", [2]]]);
    });

    it("button and scene have no properties of their own", async () => {
        expect(await props(new TDButton("ent1", { device_class: "restart" }))).toEqual({ name: "ent1", extra_state_attributes: {}, device_class: "restart" });
        expect(await props(new TDScene("ent1"))).toEqual({ name: "ent1", extra_state_attributes: {} });
    });

    it("number defaults to HA's range", async () => {
        const n = new TDNumber("ent1");
        expect(await props(n)).toEqual({
            name: "ent1", extra_state_attributes: {}, native_min_value: 0, native_max_value: 100, native_step: 1, native_value: null,
        });
    });

    it("number passes its options and follows state", async () => {
        const n = new TDNumber("ent1", { min: 1, max: 9, step: 2, mode: "slider", unit_of_measurement: "%", device_class: "humidity" });
        n.state = 3;
        const ctx = await wsRegistered(n);
        expect(ctx.subs[0].msg.ha_properties).toMatchObject({
            native_min_value: 1, native_max_value: 9, native_step: 2, mode: "slider", native_unit_of_measurement: "%",
            device_class: "humidity", native_value: 3,
        });
        n.state = 4;
        await flush();
        expect(ctx.requests.pop().ha_properties).toMatchObject({ native_value: 4 });
    });

    it("select", async () => {
        const s = new TDSelect("ent1", { options: ["a", "b"] });
        expect(await props(s)).toEqual({ name: "ent1", extra_state_attributes: {}, options: ["a", "b"], current_option: null });
        s.state = "b";
        expect((await props(s)).current_option).toBe("b");
    });

    it("text", async () => {
        const t = new TDText("ent1", { min: 1, max: 8, mode: "password", pattern: "^[a-z]+$" });
        t.state = "hi";
        expect(await props(t)).toEqual({
            name: "ent1", extra_state_attributes: {}, native_min: 1, native_max: 8, mode: "password", pattern: "^[a-z]+$", native_value: "hi",
        });
        expect(await props(new TDText("ent1"))).toMatchObject({ native_min: 0, native_max: 255, native_value: null });
    });

    it("image sends its state as the url", async () => {
        const i = new TDImage("ent1");
        expect(await props(i)).toEqual({ name: "ent1", extra_state_attributes: {}, image_url: null });
        i.state = "http://x.test/a.png";
        expect((await props(i)).image_url).toBe("http://x.test/a.png");
    });

    it("device_tracker maps state to location_name and gps attributes", async () => {
        const d = new TDDeviceTracker("ent1", { source_type: "router" });
        expect(await props(d)).toEqual({ name: "ent1", extra_state_attributes: {}, source_type: "router", location_name: null });
        d.state = "home";
        expect((await props(d)).location_name).toBe("home");
        d.setState("by_gps", { latitude: 1, longitude: 2, gps_accuracy: 5 });
        expect(await props(d)).toMatchObject({ location_name: null, latitude: 1, longitude: 2, location_accuracy: 5 });
    });

    it("event advertises its types", async () => {
        expect(await props(new TDEvent("ent1", { event_types: ["press", "hold"], device_class: "button" })))
            .toEqual({ name: "ent1", extra_state_attributes: {}, event_types: ["press", "hold"], device_class: "button" });
    });

    it("event fire sends the event type", async () => {
        const e = new TDEvent("ent1", { event_types: ["press", "hold"] });
        const { requests } = await wsRegistered(e);
        e.fire("hold");
        await flush();
        expect(requests.pop()).toEqual({ type: "typedaemon/entity/fire", unique_id: e.uuid, domain: "event", event_type: "hold" });
        e.fire("press", { count: 2 });
        await flush();
        expect(requests.pop()).toMatchObject({ event_type: "press", event_attributes: { count: 2 } });
    });

    it("event refuses types it doesn't list", async () => {
        const e = new TDEvent("ent1", { event_types: ["press"] });
        const { requests } = await wsRegistered(e);
        const before = requests.length;
        expect(() => e.fire("kick")).toThrow(/'kick' is not one of the event types/);
        expect(requests.length).toBe(before);
    });
});
