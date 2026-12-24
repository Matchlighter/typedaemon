import { APP_DEVICE_WS, fakeWsStore, flush, wsRegistered } from "../../../../../test/helpers/entity_api";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { ERR_CONNECTION_LOST } from "home-assistant-js-websocket";

import { HA_WS_MAX_MESSAGE_BYTES, pluginOwnerKey, reregisterDelay } from "./websocket";
import { Autocleaner, SymbolAutocleaner } from "../auto_cleaning";
import { TDSwitch } from "../domains/switch";
import { TDCustomEntity } from "../domains/custom";
import { HyperWrapper } from "../../../../hypervisor/managed_apps";

const UID = "td-app1-switch-ent1";
const cleaner = (): Autocleaner => (TDSwitch as any)[SymbolAutocleaner];

/** Make the connection's next subscribeMessage wait; returns a function completing it */
function holdNextSubscribe(ctx: ReturnType<typeof fakeWsStore>) {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r });
    const original = ctx.conn.subscribeMessage.getMockImplementation()!;
    ctx.conn.subscribeMessage.mockImplementationOnce(async (callback: any, msg: any, options?: any) => {
        await gate;
        return original(callback, msg, options);
    });
    return async () => { release(); await flush() };
}

/** Drop the connection and bring it back (HA forgets the registrations) */
async function reconnect(conn: ReturnType<typeof fakeWsStore>["conn"]) {
    conn.connected = false;
    conn.fire("disconnected");
    conn.connected = true;
    conn.fire("ready");
    await flush();
}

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
            device: APP_DEVICE_WS,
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

    it("answers with a custom entity handler's result as JSON", async () => {
        const cal = new TDCustomEntity("ent1", { domain: "calendar", services: ["get_events"] });
        cal.on_get_events = async ({ start_date }) => [{ summary: "Bins", start: new Date(start_date), end: "2026-12-18" }];
        const ctx = await wsRegistered(cal);

        expect(await call(ctx, "get_events", { start_date: "2026-12-17T07:00:00.000Z" })).toEqual({
            type: "typedaemon/action/response", call_id: "c1",
            response: [{ summary: "Bins", start: "2026-12-17T07:00:00.000Z", end: "2026-12-18" }],
        });
    });

    it("fails the call when a handler's result isn't JSON", async () => {
        const cal = new TDCustomEntity("ent1", { domain: "calendar", services: ["get_events"] });
        cal.on_get_events = () => 10n;
        const ctx = await wsRegistered(cal);

        expect(await call(ctx, "get_events")).toMatchObject({ call_id: "c1", error: expect.stringMatching(/BigInt/) });
    });

    it("doesn't answer with what a domain entity's handler returns", async () => {
        const sw = new TDSwitch("ent1");
        sw.on_turn_on = () => { return true as any };
        const ctx = await wsRegistered(sw);

        expect(await call(ctx, "turn_on")).toEqual({ type: "typedaemon/action/response", call_id: "c1", response: null });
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

    it.each([
        ["unknown_command", /install the integration.*restart Home Assistant/],
        ["not_loaded", /isn't set up: add it under Settings > Devices & Services/],
    ])("explains HA's %s error (the integration is missing or not set up) once, and retries until it's there", async (code, hint) => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
            const sw = new TDSwitch("ent1", { name: "Pump" });
            const ctx = fakeWsStore();
            const { backend } = ctx.store;
            (sw as any)._bound_store = ctx.store;
            const created = vi.fn();

            ctx.conn.failNext = { code, message: "Unknown command." };
            await (sw as any)._register_in_ha();
            void backend.whenCreated(sw)!.then(created);
            expect(ctx.logs).toEqual([{ level: "error", message: expect.stringMatching(hint) }]);
            expect(ctx.logs[0].message).toMatch(/`entities` option to "mqtt"/);

            ctx.conn.failNext = { code, message: "Unknown command." };
            await vi.advanceTimersByTimeAsync(reregisterDelay(1));
            expect(ctx.logs.map(l => l.level)).toEqual(["error", "debug"]);
            expect(created).not.toHaveBeenCalled();

            sw.state = true; // Goes with the registration
            await sw.reconfigure();
            await flush();
            expect(ctx.requests).toEqual([]);

            await vi.advanceTimersByTimeAsync(reregisterDelay(2));
            expect(ctx.subs).toHaveLength(1);
            expect(ctx.subs[0].msg.ha_properties.is_on).toBe(true);
            expect(created).toHaveBeenCalled();
            expect(backend.whenCreated(sw)).toBeUndefined();
        } finally {
            vi.useRealTimers();
        }
    });

    it("registers after a reconnect when the connection dropped during the first registration", async () => {
        const sw = new TDSwitch("ent1");
        const ctx = fakeWsStore();
        (sw as any)._bound_store = ctx.store;
        ctx.conn.failNext = ERR_CONNECTION_LOST as any;
        await (sw as any)._register_in_ha();
        await reconnect(ctx.conn);
        expect(ctx.subs).toHaveLength(1);
        await sw.unlink();
    });

    it("stops retrying the first registration once unlinked", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
            const sw = new TDSwitch("ent1");
            const ctx = fakeWsStore();
            (sw as any)._bound_store = ctx.store;
            ctx.conn.failNext = { code: "not_loaded", message: "" };
            await (sw as any)._register_in_ha();
            await sw.unlink();
            await vi.advanceTimersByTimeAsync(10 * 60_000);
            expect(ctx.subs).toHaveLength(0);
        } finally {
            vi.useRealTimers();
        }
    });

    describe("messages over HA's websocket limit (HA closes the connection on one)", () => {
        const huge = () => "x".repeat(HA_WS_MAX_MESSAGE_BYTES);

        it("doesn't send an oversize update, and logs why", async () => {
            const sw = new TDSwitch("ent1");
            const ctx = await wsRegistered(sw);
            sw.state_attrs = { blob: huge() };
            await flush();
            expect(ctx.requests).toEqual([]);
            expect(ctx.logs).toEqual([{ level: "error", message: expect.stringMatching(/Error updating entity 'td-app1-switch-ent1'.*too large.*4 MiB/) }]);
        });

        it("fails the HA call when a handler's result is too large to send", async () => {
            const cal = new TDCustomEntity("ent1", { domain: "calendar", services: ["get_events"] });
            cal.on_get_events = () => huge();
            const reply = await call(await wsRegistered(cal), "get_events");
            expect(reply).toEqual({ type: "typedaemon/action/response", call_id: "c1", error: expect.stringMatching(/too large/) });
        });

        it("retries an oversize re-registration on the next change, not on a timer", async () => {
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
            try {
                const sw = new TDSwitch("ent1");
                const ctx = await wsRegistered(sw);
                ctx.conn.connected = false;
                ctx.conn.fire("disconnected");
                sw.state_attrs = { blob: huge() };
                await flush();
                ctx.conn.connected = true;
                ctx.conn.fire("ready");
                await flush();
                expect(ctx.logs).toEqual([{ level: "error", message: expect.stringMatching(/re-registering \(again on its next change\).*too large/) }]);

                await vi.advanceTimersByTimeAsync(reregisterDelay(10));
                expect(ctx.subs).toHaveLength(1);
                expect(ctx.logs).toHaveLength(1);

                sw.state_attrs = { blob: "small" };
                await flush();
                expect(ctx.subs).toHaveLength(2);
                expect(ctx.subs[1].msg.ha_properties.extra_state_attributes).toEqual({ blob: "small" });
            } finally {
                vi.useRealTimers();
            }
        });

        it("fails an oversize registration without sending it", async () => {
            const sw = new TDSwitch("ent1");
            sw.state_attrs = { blob: huge() };
            const ctx = fakeWsStore();
            (sw as any)._bound_store = ctx.store;
            await expect((sw as any)._register_in_ha()).rejects.toThrow(/too large/);
            expect(ctx.subs).toEqual([]);
        });
    });

    it("warns about `mqtt` options, which it ignores", async () => {
        const sw = new TDSwitch("ent1", { icon: "mdi:x", mqtt: { qos: 1, retain: true } });
        const { logs } = await wsRegistered(sw);
        expect(logs).toEqual([{
            level: "warn",
            message: expect.stringMatching(/'td-app1-switch-ent1'.*MQTT-only options.*mqtt\.qos, mqtt\.retain/),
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

    it("sends the instance's owner key, so its next session can autoclean while HA keeps the old connection", async () => {
        const sw = new TDSwitch("ent1");
        const ctx = fakeWsStore({ ownerKey: "key1" });
        (sw as any)._bound_store = ctx.store;
        await (sw as any)._register_in_ha();
        expect(ctx.subs[0].msg).toMatchObject({ type: "typedaemon/entity/register", owner_key: "key1" });

        const next = fakeWsStore({ ownerKey: "key1" });
        await cleaner().destroy_entity(cleaner().make_entry(sw), next.store as any);
        expect(next.requests).toEqual([{ type: "typedaemon/entity/remove", unique_id: UID, domain: "switch", owner_key: "key1" }]);
    });

    it("keeps one owner key per plugin and instance, across sessions", () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "td-ownerkey-"));
        try {
            const plugin = (id: string, dir = tmp) => ({ [HyperWrapper]: { id, hypervisor: { operations_directory: dir } } }) as any;

            const key = pluginOwnerKey(plugin("ha"));
            expect(key).toMatch(/^[0-9a-f-]{36}$/);
            expect(pluginOwnerKey(plugin("ha"))).toBe(key);
            expect(pluginOwnerKey(plugin("ha2"))).not.toBe(key);
            expect(pluginOwnerKey(plugin("ha", path.join(tmp, "other")))).not.toBe(key);
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    it("retries a failed re-registration until it succeeds", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
            const sw = new TDSwitch("ent1");
            const ctx = await wsRegistered(sw);

            ctx.conn.failNext = { code: "home_assistant_error", message: "Not ready" };
            await reconnect(ctx.conn);
            expect(ctx.subs).toHaveLength(1);
            expect(ctx.logs).toEqual([{ level: "error", message: expect.stringMatching(/re-registering \(retrying in 1 s\) entity 'td-app1-switch-ent1'/) }]);

            await vi.advanceTimersByTimeAsync(reregisterDelay(1));
            expect(ctx.subs).toHaveLength(2);
            await sw.unlink();
            expect(ctx.subs[1].unsubscribed).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it("re-registers one at a time when reconnects overlap", async () => {
        const sw = new TDSwitch("ent1");
        const ctx = await wsRegistered(sw);

        const complete = holdNextSubscribe(ctx);
        await reconnect(ctx.conn);
        await reconnect(ctx.conn); // While the first re-registration is in flight
        expect(ctx.conn.subscribeMessage).toHaveBeenCalledTimes(2);

        await complete();
        // The first re-registration was on the dropped connection: registers again on the current one
        expect(ctx.conn.subscribeMessage).toHaveBeenCalledTimes(3);
        await sw.unlink();
        expect(ctx.subs[2].unsubscribed).toBe(true);
    });

    it("doesn't push updates after reconnecting until re-registered, then sends what changed meanwhile", async () => {
        const sw = new TDSwitch("ent1");
        sw.state = false;
        const ctx = await wsRegistered(sw);

        ctx.conn.connected = false;
        ctx.conn.fire("disconnected");
        ctx.conn.connected = true; // Before "ready": HA hasn't got the registration yet
        sw.state = true;
        await sw.markUnavailable();
        await flush();
        expect(ctx.requests).toEqual([]);

        const complete = holdNextSubscribe(ctx);
        ctx.conn.fire("ready");
        await flush();
        expect(ctx.conn.subscribeMessage.mock.calls[1][1]).toMatchObject({ available: false, ha_properties: { is_on: true } });

        sw.state = false; // While registering
        await sw.markAvailable();
        await complete();
        expect(ctx.requests).toEqual([
            { type: "typedaemon/entity/update", unique_id: UID, domain: "switch", ha_properties: expect.objectContaining({ is_on: false }) },
            { type: "typedaemon/entity/update", unique_id: UID, domain: "switch", available: true },
        ]);
    });

    it("unlinking during the initial registration closes it", async () => {
        const sw = new TDSwitch("ent1");
        const ctx = fakeWsStore();
        (sw as any)._bound_store = ctx.store;
        const complete = holdNextSubscribe(ctx);
        const registering = (sw as any)._register_in_ha();
        await flush();

        await sw.unlink();
        await complete();
        await registering;
        expect(ctx.subs[0].unsubscribed).toBe(true);
        expect(ctx.conn.listenerCount()).toBe(0);
    });
});
