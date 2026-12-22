import { APP_DEVICE_WS, fakeWsStore, flush, wsRegistered } from "../../../../../test/helpers/entity_api";
import { SymbolAutocleaner } from "../auto_cleaning";
import { TDDeviceTrigger } from "./device_trigger";

describe("device trigger websocket encoding", () => {
    it("registers its type and subtype under the device_automation domain", async () => {
        const { subs } = await wsRegistered(new TDDeviceTrigger("press", { type: "button_short_press", subtype: "button_1" }));
        expect(subs[0].msg).toMatchObject({
            type: "typedaemon/entity/register",
            unique_id: "td-app1-device_automation-press",
            domain: "device_automation",
            device: APP_DEVICE_WS,
            ha_properties: { type: "button_short_press", subtype: "button_1" },
        });
    });

    it("leaves out an unset subtype", async () => {
        const { subs } = await wsRegistered(new TDDeviceTrigger("press", { type: "knock", subtype: undefined as any }));
        expect(subs[0].msg.ha_properties).toEqual({ type: "knock" });
    });

    it("fires with typedaemon/entity/fire", async () => {
        const trig = new TDDeviceTrigger("press", { type: "t", subtype: "s" });
        const { requests } = await wsRegistered(trig);
        trig.trigger();
        await flush();
        expect(requests).toEqual([{ type: "typedaemon/entity/fire", unique_id: "td-app1-device_automation-press", domain: "device_automation" }]);
    });

    it("logs a failed fire instead of throwing", async () => {
        const ctx = fakeWsStore();
        const trig = new TDDeviceTrigger("press", { type: "t", subtype: "s" });
        (trig as any)._bound_store = ctx.store;
        await (trig as any)._register_in_ha();
        ctx.store.backend.transport.request = async () => { throw new Error("nope") };
        trig.trigger();
        await flush();
        expect(ctx.logs.some(l => l.level == "error" && l.message.includes("nope"))).toBe(true);
    });

    it("registers on the websocket backend the store picks (no fixed backend)", () => {
        expect((TDDeviceTrigger as any).backend).toBeUndefined();
    });

    it("is removed with typedaemon/entity/remove on autoclean", async () => {
        const ctx = fakeWsStore();
        const cleaner = (TDDeviceTrigger as any)[SymbolAutocleaner];
        expect(cleaner).toBeDefined();
        const trig = new TDDeviceTrigger("press", { type: "t", subtype: "s" });
        (trig as any)._bound_store = ctx.store;
        await trig["_destroy"]();
        expect(ctx.requests).toEqual([{ type: "typedaemon/entity/remove", unique_id: "td-app1-device_automation-press", domain: "device_automation" }]);
    });
});

describe("device trigger type/subtype clashes", () => {
    it("refuses a second trigger with the same type and subtype on the device", async () => {
        const ctx = fakeWsStore();
        const a = new TDDeviceTrigger("a", { type: "press", subtype: "b1", device: { identifiers: ["app1"], name: "App" } as any });
        const b = new TDDeviceTrigger("b", { type: "press", subtype: "b1", device: { identifiers: ["app1"], name: "App" } as any });
        for (const t of [a, b]) (t as any)._bound_store = ctx.store;
        ctx.store.tracked_entities.add(a);
        await (a as any)._register_in_ha();
        ctx.store.tracked_entities.add(b);
        await expect((b as any)._register_in_ha()).rejects.toThrow(/clashes with .*-a.*press.*b1/);
    });

    it("allows different subtypes and different devices", async () => {
        const ctx = fakeWsStore();
        const a = new TDDeviceTrigger("a", { type: "press", subtype: "b1", device: { identifiers: ["app1"], name: "App" } as any });
        const b = new TDDeviceTrigger("b", { type: "press", subtype: "b2", device: { identifiers: ["app1"], name: "App" } as any });
        const c = new TDDeviceTrigger("c", { type: "press", subtype: "b1", device: { identifiers: ["other"], name: "Other" } } as any);
        for (const t of [a, b, c]) { (t as any)._bound_store = ctx.store; ctx.store.tracked_entities.add(t); }
        for (const t of [a, b, c]) await (t as any)._register_in_ha();
    });
});
