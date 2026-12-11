import { BASE, discovered, lastState } from "../../../../../test/helpers/entity_api";
import { TDBinarySensor } from "./binary_sensor";
import { TDButton } from "./button";
import { TDCustomEntity } from "./custom";
import { TDDeviceTracker } from "./device_tracker";
import { TDDeviceTrigger } from "./device_trigger";
import { TDEvent } from "./event";
import { TDImage } from "./image";
import { TDLock } from "./lock";
import { TDNumber } from "./number";
import { TDSelect } from "./select";
import { TDText } from "./text";

const cmd = `${BASE}/cmd`;

describe("discovery payloads of the simpler domains", () => {
    it("binary_sensor passes its options through", async () => {
        const { dd } = await discovered(new TDBinarySensor("uuid:ent1", { device_class: "door", expire_after: 30, off_delay: 5, force_update: true }));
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

    it("lock passes code_format through; button its device_class", async () => {
        expect((await discovered(new TDLock("uuid:ent1", { code_format: "^\\d{4}$" }))).dd.code_format).toBe("^\\d{4}$");
        expect((await discovered(new TDButton("uuid:ent1", { device_class: "restart" }))).dd.device_class).toBe("restart");
    });

    it("device_tracker resets to by_gps and passes source_type", async () => {
        const { dd } = await discovered(new TDDeviceTracker("uuid:ent1", { source_type: "router" }));
        expect(dd).toMatchObject({ source_type: "router", payload_reset: "by_gps" });
    });

    it("image publishes its state as the url_topic", async () => {
        const { dd } = await discovered(new TDImage("uuid:ent1"));
        expect(dd.url_topic).toBe(`${BASE}/stat`);
        expect(dd.state_topic).toBeUndefined();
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

    it("custom entities merge static or computed discovery data", async () => {
        expect((await discovered(new TDCustomEntity("uuid:ent1", { discovery_data: { foo: "bar" } }))).dd.foo).toBe("bar");
        expect((await discovered(new TDCustomEntity("uuid:ent1", { discovery_data: e => ({ id: (e as any).options.name ?? "n" }) }))).dd.id).toBe("n");
    });
});

describe("command handling of the simpler domains", () => {
    it("lock routes LOCK/UNLOCK/OPEN to its handlers and ignores others", async () => {
        const e = new TDLock("uuid:ent1");
        e.on_lock = jest.fn(); e.on_unlock = jest.fn(); e.on_open = jest.fn();
        const { subscriptions } = await discovered(e);
        for (const p of ["LOCK", "UNLOCK", "OPEN", "bogus"]) subscriptions[cmd](cmd, p);
        expect(e.on_lock).toHaveBeenCalledTimes(1);
        expect(e.on_unlock).toHaveBeenCalledTimes(1);
        expect(e.on_open).toHaveBeenCalledTimes(1);
    });

    it("lock publishes its state upper-cased", async () => {
        const e = new TDLock("uuid:ent1");
        const { published } = await discovered(e);
        e.state = "locked";
        expect(lastState(published).state).toBe("LOCKED");
    });

    it("button fires on_pressed for PRESS only", async () => {
        const e = new TDButton("uuid:ent1");
        e.on_pressed = jest.fn();
        const { subscriptions } = await discovered(e);
        subscriptions[cmd](cmd, "other");
        expect(e.on_pressed).not.toHaveBeenCalled();
        subscriptions[cmd](cmd, "PRESS");
        expect(e.on_pressed).toHaveBeenCalledTimes(1);
    });

    it("number parses string commands into the state", async () => {
        const e = new TDNumber("uuid:ent1");
        const { subscriptions } = await discovered(e);
        subscriptions[cmd](cmd, "12.5");
        expect(e.state).toBe(12.5);
    });

    it("select and text take the payload as their state", async () => {
        const sel = new TDSelect("uuid:ent1", { options: ["a", "b"] });
        const { subscriptions } = await discovered(sel);
        subscriptions[cmd](cmd, "b");
        expect(sel.state).toBe("b");

        const txt = new TDText("uuid:ent1");
        const t = await discovered(txt);
        t.subscriptions[cmd](cmd, "hi");
        expect(txt.state).toBe("hi");
    });

    it("device trigger and event publish the trigger/event payload, not state", async () => {
        const trig = new TDDeviceTrigger("uuid:ent1", { type: "t", subtype: "s" });
        const a = await discovered(trig);
        trig.trigger();
        expect(a.published.pop()).toMatchObject({ topic: `${BASE}/stat`, payload: "TRIGGER" });

        const ev = new TDEvent("uuid:ent1", { event_types: ["press"] });
        const b = await discovered(ev);
        ev.fire("press");
        expect(b.published.pop()).toMatchObject({ topic: `${BASE}/stat`, payload: "press" });
    });
});
