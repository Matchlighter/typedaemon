import { fakeWsStore, flush, wsRegistered } from "../../../../../test/helpers/entity_api";
import { Autocleaner, SymbolAutocleaner } from "../auto_cleaning";
import { TDSwitch } from "../domains/switch";

const UID = "td-app1-switch-ent1";
const cleaner = (): Autocleaner => (TDSwitch as any)[SymbolAutocleaner];

/** Deliver a service call from HA on the entity's register subscription; resolves once TD has responded */
async function call(ctx: Awaited<ReturnType<typeof wsRegistered>>, service: string, data: any = {}, sub = 0) {
    ctx.subs[sub].callback({ call_id: "c1", service, data });
    await flush();
    return ctx.requests.filter(r => r.type == "typedaemon/action/response").pop();
}

describe("websocket entity backend", () => {
    it("registers through a subscription carrying the entity's HA properties", async () => {
        const sw = new TDSwitch("ent1", { name: "Pump", icon: "mdi:pump", device_class: "outlet", object_id: "pump" });
        sw.state = true;
        sw.state_attrs = { watts: 12 };
        const { subs } = await wsRegistered(sw);

        expect(subs).toHaveLength(1);
        expect(subs[0].msg).toEqual({
            type: "typedaemon/entity/register",
            unique_id: UID,
            domain: "switch",
            device: { name: "App Device" },
            default_entity_id: "switch.pump",
            available: true,
            ha_properties: {
                name: "Pump",
                extra_state_attributes: { watts: 12 },
                icon: "mdi:pump",
                device_class: "outlet",
                is_on: true,
            },
        });
        // HA drops the registration with the connection; re-registering (below) must send the current config
        expect(subs[0].options).toEqual({ resubscribe: false });
    });

    it("pushes HA property changes with typedaemon/entity/update", async () => {
        const sw = new TDSwitch("ent1");
        const { requests, subs } = await wsRegistered(sw);
        expect(subs[0].msg.ha_properties.is_on).toBeNull();

        sw.state = false;
        await flush();
        expect(requests).toEqual([{
            type: "typedaemon/entity/update",
            unique_id: UID,
            domain: "switch",
            ha_properties: { name: "ent1", extra_state_attributes: {}, is_on: false },
        }]);
    });

    it("routes HA service calls to the on_<service> handler and reports success", async () => {
        const sw = new TDSwitch("ent1");
        sw.on_turn_on = vi.fn();
        const ctx = await wsRegistered(sw);

        expect(await call(ctx, "turn_on")).toEqual({ type: "typedaemon/action/response", call_id: "c1", response: null });
        expect(sw.on_turn_on).toHaveBeenCalledTimes(1);
        expect(sw.state).toBeUndefined(); // The handler owns the state
    });

    it("applies the optimistic update when no handler is set", async () => {
        const sw = new TDSwitch("ent1");
        const ctx = await wsRegistered(sw);

        await call(ctx, "turn_on");
        expect(sw.state).toBe(true);
        await call(ctx, "turn_off");
        expect(sw.state).toBe(false);
        expect(ctx.requests.filter(r => r.type == "typedaemon/entity/update").map(r => r.ha_properties.is_on)).toEqual([true, false]);
    });

    it("returns a handler's error to the HA caller", async () => {
        const sw = new TDSwitch("ent1");
        sw.on_turn_off = async () => { throw new Error("Pump is jammed") };
        const ctx = await wsRegistered(sw);

        expect(await call(ctx, "turn_off")).toEqual({ type: "typedaemon/action/response", call_id: "c1", error: "Pump is jammed" });
    });

    it("rejects services the entity's encoding doesn't define", async () => {
        const sw = new TDSwitch("ent1");
        const ctx = await wsRegistered(sw);

        const res = await call(ctx, "explode");
        expect(res.error).toMatch(/does not support service 'explode'/);
        expect(sw.state).toBeUndefined();
    });

    it("runs service handlers in the app's context", async () => {
        const sw = new TDSwitch("ent1");
        const ctx = fakeWsStore();
        const invoke = vi.spyOn(ctx.store.application, "invoke");
        (sw as any)._bound_store = ctx.store;
        await (sw as any)._register_in_ha();

        ctx.subs[0].callback({ call_id: "c1", service: "turn_on", data: {} });
        await flush();
        expect(invoke).toHaveBeenCalled();
    });

    it("re-registers with the current config after a websocket reconnect", async () => {
        const sw = new TDSwitch("ent1");
        sw.state = false;
        const { conn, subs, requests } = await wsRegistered(sw);

        conn.connected = false;
        conn.fire("disconnected");
        sw.state = true;
        await flush();
        expect(requests).toEqual([]); // The re-registration carries it

        conn.connected = true;
        conn.fire("ready");
        await flush();
        expect(subs.map(s => s.msg.ha_properties.is_on)).toEqual([false, true]);

        // Calls arrive on the new subscription
        sw.on_turn_off = vi.fn();
        subs[1].callback({ call_id: "c2", service: "turn_off", data: {} });
        await flush();
        expect(sw.on_turn_off).toHaveBeenCalled();

        await sw.unlink();
        expect(subs[1].unsubscribed).toBe(true);
        expect(conn.listenerCount()).toBe(0);
    });

    it("unlink closes the registration (HA marks it unavailable) and stops pushing", async () => {
        const sw = new TDSwitch("ent1");
        const { subs, requests } = await wsRegistered(sw);

        await sw.unlink();
        expect(subs[0].unsubscribed).toBe(true);
        requests.length = 0;

        sw.state = true;
        await flush();
        expect(requests).toEqual([]);
    });

    it("markUnavailable/markAvailable toggle availability while registered", async () => {
        const sw = new TDSwitch("ent1");
        const { requests, subs, conn } = await wsRegistered(sw);

        await sw.markUnavailable();
        expect(requests).toEqual([{ type: "typedaemon/entity/update", unique_id: UID, domain: "switch", available: false }]);

        // A re-registration keeps the entity unavailable
        conn.fire("disconnected");
        conn.fire("ready");
        await flush();
        expect(subs[1].msg.available).toBe(false);

        await sw.markAvailable();
        expect(requests.pop()).toEqual({ type: "typedaemon/entity/update", unique_id: UID, domain: "switch", available: true });
    });

    it("fails registration loudly when HA refuses it", async () => {
        const sw = new TDSwitch("ent1");
        const ctx = fakeWsStore();
        ctx.conn.failNext = { code: "unsupported_domain", message: "TypeDaemon can't create switch entities" };
        (sw as any)._bound_store = ctx.store;
        await expect((sw as any)._register_in_ha()).rejects.toMatchObject({ code: "unsupported_domain" });
    });

    it("warns about MQTT-only options, which it ignores", async () => {
        const sw = new TDSwitch("ent1", { qos: 1, retain: true, optimistic: true, encoding: "utf-8", icon: "mdi:x", value_template: "{{ x }}" } as any);
        const { logs } = await wsRegistered(sw);
        expect(logs).toEqual([{
            level: "warn",
            message: expect.stringMatching(/'td-app1-switch-ent1'.*MQTT-only options.*qos, retain, optimistic, encoding, value_template/),
        }]);
    });

    it("destroy removes the entity (and its registry entry) from HA", async () => {
        const sw = new TDSwitch("ent1");
        const { requests } = await wsRegistered(sw);
        await sw.destroy();
        expect(requests).toContainEqual({ type: "typedaemon/entity/remove", unique_id: UID, domain: "switch" });
    });

    it("autoclean removes entities it created", async () => {
        const sw = new TDSwitch("ent1");
        await wsRegistered(sw);
        const entry = cleaner().make_entry(sw);
        expect(entry).toMatchObject({ backend: "websocket" });

        const { store, requests } = fakeWsStore();
        await cleaner().destroy_entity(entry, store as any);
        expect(requests).toEqual([{ type: "typedaemon/entity/remove", unique_id: UID, domain: "switch" }]);
    });
});
