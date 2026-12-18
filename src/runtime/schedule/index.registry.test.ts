import type { Mock } from "vitest";
import { ScheduleRegistry } from "./registry";

const mockApp = { schedules: undefined as any, cleanups: { unorderedGroup: () => ({ addExposed: (fn: () => void) => fn }) } };
vi.mock("../../hypervisor/current", () => ({
    current: {
        get application() { return mockApp },
        hypervisor: { currentConfig: { location: { timezone: "America/New_York", latitude: 40.7128, longitude: -74.006, elevation: 10 } } },
    },
}));
vi.mock("../../hypervisor/logging", () => ({ logPluginClientMessage: vi.fn() }));
vi.mock("../../plugins/base", () => ({
    bind_callback_env: vi.fn((cb) => cb),
    notePluginAnnotation: vi.fn(),
    handle_client_error: vi.fn(),
    get_plugin: vi.fn(() => ({ ha_config: { time_zone: "America/New_York", latitude: 40.7128, longitude: -74.006, elevation: 10 } })),
}));

import * as baseMock from "../../plugins/base";
import moment from "moment-timezone";
import { run_at, run_every, run_in, schedule } from "./index";

const NOW = new Date("2025-11-18T10:00:00Z").getTime();
let registry: ScheduleRegistry;
const only = () => { expect(registry.list()).toHaveLength(1); return registry.list()[0] };

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    registry = mockApp.schedules = new ScheduleRegistry();
});
afterEach(() => { vi.useRealTimers() });

describe("schedules are registered with the app's ScheduleRegistry", () => {
    it("run_every: interval, expression as written, next/last follow the fires", async () => {
        let calls = 0;
        run_every("5m")(function poll() { calls++ });
        expect(only()).toMatchObject({ expression: "run_every('5m')", kind: "interval", method: "poll", nextAt: NOW + 300_000 });
        expect(only().lastAt).toBeUndefined();

        await vi.advanceTimersByTimeAsync(300_000);
        expect(calls).toBe(1);
        expect(only()).toMatchObject({ lastAt: NOW + 300_000, lastResult: "ok", nextAt: NOW + 600_000 });
    });

    it("names the callback after the method, not its binding", () => {
        const holder = { poll() { } };
        run_every("1m")(holder.poll.bind(holder));
        expect(only().method).toBe("poll");
    });

    it("run_in: one-shot, keeps its last result once fired", async () => {
        run_in("10s")(function later() { });
        expect(only()).toMatchObject({ expression: "run_in('10s')", kind: "at", method: "later", nextAt: NOW + 10_000 });
        await vi.advanceTimersByTimeAsync(10_000);
        const row = only();
        expect(row).toMatchObject({ lastAt: NOW + 10_000, lastResult: "ok" });
        expect(row.nextAt).toBeUndefined();
    });

    it("run_at: one-shot at the time as written", () => {
        run_at("4:23 PM", { timezone: "America/New_York" })(function evening() { });
        expect(only()).toMatchObject({ expression: "4:23 PM", kind: "at", method: "evening" });
        expect(only().nextAt).toBeGreaterThan(NOW);
    });

    it("schedule(): cron, time-of-day format, sun-relative and a Date", () => {
        schedule("0 6 * * *")(function a() { });
        schedule("MON-FRI 6:45 AM")(function b() { });
        schedule("sunset-0:30")(function c() { });
        schedule("sunset-30m")(function e() { });
        const at = new Date(NOW + 3_600_000);
        schedule(at)(function d() { });
        expect(registry.list().map(s => [s.expression, s.kind, s.method])).toEqual([
            ["0 6 * * *", "cron", "a"],
            ["MON-FRI 6:45 AM", "cron", "b"],
            ["sunset-0:30", "sun", "c"],
            ["sunset-30m", "sun", "e"],
            [at.toISOString(), "at", "d"],
        ]);
        expect(registry.list().every(s => s.nextAt! > NOW)).toBe(true);
    });

    it("schedule(): rejects a bare duration as ambiguous", () => {
        expect(() => schedule("5m")(function a() { })).toThrow(/ambiguous/);
        expect(() => schedule("1h 30m")(function a() { })).toThrow(/ambiguous/);
    });

    it("run_in/run_every: take milliseconds as well as duration strings", () => {
        run_in(10_000)(function a() { });
        run_every(60_000)(function b() { });
        expect(registry.list().map(s => [s.expression, s.nextAt])).toEqual([
            ["run_in(10000)", NOW + 10_000],
            ["run_every(60000)", NOW + 60_000],
        ]);
    });

    it("run_in/run_every: throw on an invalid duration instead of firing at once", () => {
        expect(() => run_in("bogus")).toThrow(/Invalid duration/);
        expect(() => run_every("bogus")).toThrow(/Invalid duration/);
        expect(() => run_every(0)).toThrow(/positive/);
        expect(registry.list()).toEqual([]);
    });

    it("run_at: throws on a duration, a non-time, or a time with no future occurrence", () => {
        expect(() => run_at("5m")).toThrow(/Did you mean to use run_in/);
        expect(() => run_at("bogus")).toThrow(/neither a time/);
        expect(() => run_at("2025/11/17 7:00 AM")).toThrow(/no future occurrence/);
    });

    it("run_at/schedule: take a Date or moment, firing at once if it has passed", async () => {
        const fired: string[] = [];
        run_at(new Date(NOW + 5_000))(function a() { fired.push("a") });
        run_at(moment(NOW + 6_000))(function b() { fired.push("b") });
        schedule(moment(NOW + 7_000))(function c() { fired.push("c") });
        run_at(new Date(NOW - 60_000))(function d() { fired.push("d") });
        expect(registry.list().map(s => [s.expression, s.kind, s.nextAt])).toEqual([
            [new Date(NOW + 5_000).toISOString(), "at", NOW + 5_000],
            [new Date(NOW + 6_000).toISOString(), "at", NOW + 6_000],
            [new Date(NOW + 7_000).toISOString(), "at", NOW + 7_000],
            [new Date(NOW - 60_000).toISOString(), "at", NOW - 60_000],
        ]);
        await vi.advanceTimersByTimeAsync(0);
        expect(fired).toEqual(["d"]);
        await vi.advanceTimersByTimeAsync(7_000);
        expect(fired).toEqual(["d", "a", "b", "c"]);
    });

    it("schedule(): names the string it can't read", () => {
        expect(() => schedule("bogus")(function a() { })).toThrow(/"bogus" is neither a time/);
    });

    it("schedule(): a sun time skips days without the event (polar night)", () => {
        // Svalbard: no sunrise from late October to mid February
        schedule("sunrise", { timezone: "Europe/Oslo", sun: { lat: 78.2, long: 15.6 } })(function a() { });
        const next = new Date(only().nextAt!);
        expect(next.getTime()).toBeGreaterThan(Date.UTC(2026, 1, 1));
        expect(next.getTime()).toBeLessThan(Date.UTC(2026, 2, 1));
    });

    it("records a callback that throws as an error, tells the app, and keeps a recurring schedule going", async () => {
        const handled = baseMock.handle_client_error as Mock;
        let calls = 0;
        run_every("1s")(function flaky() { if (calls++ === 0) throw new Error("boom") });
        await vi.advanceTimersByTimeAsync(1_000);
        expect(handled).toHaveBeenCalledWith(expect.objectContaining({ message: "boom" }));
        expect(only()).toMatchObject({ lastResult: "error", lastAt: NOW + 1_000, nextAt: NOW + 2_000 });

        await vi.advanceTimersByTimeAsync(1_000);
        expect(calls).toBe(2);
        expect(only().lastResult).toBe("ok");
    });

    it("an awaited async callback counts as fired when it settles", async () => {
        let finish!: () => void;
        run_in("1s")(() => new Promise<void>(r => { finish = r }));
        await vi.advanceTimersByTimeAsync(1_000);
        expect(only().lastResult).toBeUndefined();
        finish();
        await vi.advanceTimersByTimeAsync(0);
        expect(only().lastResult).toBe("ok");
    });

    it("disposing a schedule removes it", () => {
        const dispose = run_every("5m")(function x() { });
        const dispose2 = run_in("5m")(function y() { });
        expect(registry.list()).toHaveLength(2);
        dispose();
        dispose2();
        expect(registry.list()).toEqual([]);
    });
});
