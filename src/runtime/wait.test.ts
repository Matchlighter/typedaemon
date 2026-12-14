import "../../test/helpers/mock_hypervisor";

import { observable, runInAction } from "mobx";

import { current } from "../hypervisor/current";
import { ResumableMethod } from "./resumable/resumable_method";
import { ResumablePromise } from "./resumable/resumable_promise";
import { wait } from "./wait";
import { sleep_until } from "./sleep";
import moment from "moment-timezone";

const NOW = 1_700_000_000_000;

describe("wait(string)", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2025-11-18T10:00:00Z"));
        (current as any).application = {
            resumableStore: { track: () => { } },
            cleanups: { unorderedGroup: () => ({ addExposed: (f: any) => f }) },
            unsafe_vm: { sandbox: { setTimeout: () => 0, clearTimeout: () => { } } },
        };
    });
    afterEach(() => {
        vi.useRealTimers();
        delete (current as any).application;
    });

    const until = (p: any) => new Date(p.sleep_until).toISOString();
    const opts = { timezone: "UTC", sun: { lat: 40.7128, long: -74.006 } };

    it("waits until a time, read in the passed timezone", () => {
        expect(until(wait("11:00", opts))).toBe("2025-11-18T11:00:00.000Z");
        expect(until(wait("noon", { timezone: "America/Denver" }))).toBe("2025-11-18T19:00:00.000Z");
    });

    it("reads any spelling the time format accepts, not just ones with ':' or 'sun'", () => {
        expect(() => wait("Sunset", opts)).not.toThrow();
        expect(() => wait("DUSK", opts)).not.toThrow();
        expect(until(wait("midnight", opts))).toBe("2025-11-19T00:00:00.000Z");
    });

    it("waits a duration", () => {
        expect(until(wait("90s"))).toBe("2025-11-18T10:01:30.000Z");
    });

    it("sleep_until takes a Date or a moment", () => {
        expect(until(sleep_until(new Date("2025-11-18T11:00:00Z")))).toBe("2025-11-18T11:00:00.000Z");
        expect(until(sleep_until(moment("2025-11-18T12:00:00Z")))).toBe("2025-11-18T12:00:00.000Z");
    });

    it("throws on a string that is neither", () => {
        expect(() => wait("bogus")).toThrow(/neither a time .* nor a duration/);
    });

    it("throws on a time with no future occurrence", () => {
        expect(() => wait("2025/11/17 7:00 AM", opts)).toThrow(/no future occurrence/);
    });
});

describe("wait(expr, { for })", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        (current as any).application = {
            resumableStore: { track: () => { }, computeBatcher: { perform: (f: () => void) => f() } },
            invoke: (f: Function, ...args: any[]) => f(...args),
            cleanups: { unorderedGroup: () => ({ addExposed: (f: any) => f }) },
        };
    });
    afterEach(() => {
        vi.useRealTimers();
        delete (current as any).application;
    });

    function start(forMs: number) {
        const flag = observable({ on: false });
        const done = vi.fn();
        wait(() => flag.on, { for: forMs }).then(done);
        return { flag, done };
    }

    it("resolves only after the condition held for the full duration", async () => {
        const { flag, done } = start(5000);
        runInAction(() => { flag.on = true; });
        await vi.advanceTimersByTimeAsync(4999);
        expect(done).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(done).toHaveBeenCalledTimes(1);
    });

    it("resets the hold when the condition goes false", async () => {
        const { flag, done } = start(5000);
        runInAction(() => { flag.on = true; });
        await vi.advanceTimersByTimeAsync(3000);
        runInAction(() => { flag.on = false; });
        await vi.advanceTimersByTimeAsync(3000);
        runInAction(() => { flag.on = true; });
        await vi.advanceTimersByTimeAsync(4999);
        expect(done).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(done).toHaveBeenCalledTimes(1);
    });

    it("holds from the start when the condition is already true", async () => {
        const flag = observable({ on: true });
        const done = vi.fn();
        wait(() => flag.on, { for: 5000 }).then(done);
        await vi.advanceTimersByTimeAsync(4999);
        expect(done).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(done).toHaveBeenCalledTimes(1);
    });

    it("accepts duration strings for `for` and `timeout`", async () => {
        const flag = observable({ on: true });
        const done = vi.fn();
        wait(() => flag.on, { for: "5s" }).then(done);
        await vi.advanceTimersByTimeAsync(4999);
        expect(done).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(done).toHaveBeenCalledTimes(1);

        const rejected = vi.fn();
        wait(() => false, { timeout: "2s" }).then(undefined, rejected);
        await vi.advanceTimersByTimeAsync(1999);
        expect(rejected).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(rejected).toHaveBeenCalledTimes(1);
    });
});

describe("wait(expr) timeouts", () => {
    const flag = observable({ on: false });
    const set = (on: boolean) => runInAction(() => { flag.on = on });

    beforeEach(() => {
        vi.useFakeTimers({ now: NOW });
        set(false);
        (current as any).application = {
            resumableStore: { track: () => { }, computeBatcher: { perform: (f: () => void) => f() } },
            invoke: (f: Function, ...args: any[]) => f(...args),
            cleanups: { unorderedGroup: () => ({ addExposed: (f: any) => f }) },
            // Resumed waits carry their condition as source; evaluate it against `flag`
            appModule: { _eval_in_module: () => () => flag.on },
        };
    });
    afterEach(() => {
        vi.useRealTimers();
        delete (current as any).application;
    });

    /** Attach to `p` (starting the wait), recording how it settled */
    function observe(p: PromiseLike<any>, awaiter?: ResumableMethod<any>) {
        const r = { settled: null as null | "resolved" | "rejected", value: undefined as any };
        (p.then as Function)(
            (v: any) => { r.settled = "resolved"; r.value = v },
            (e: any) => { r.settled = "rejected"; r.value = e },
            awaiter,
        );
        return r;
    }

    /** The awaiting method a resumed (string) condition is evaluated in */
    const awaiter = () => Object.assign(Object.create(ResumableMethod.prototype), {
        executor: { options: { parameter_scope: {}, context_name: "_context" } },
        scope: { owner: {} },
    }) as ResumableMethod<any>;

    /** Serialize a wait and load it back, as a restart would, then attach to it */
    function restart(p: ResumablePromise<any>) {
        const data = (p as any).serialize({ ref: () => null, side_effects: () => { }, set_type: () => { } });
        const loaded = ResumablePromise.resumePromises([{ id: "0", type: "wait", dependencies: [], sideeffect_free: true, data }]);
        return observe(loaded["0"], awaiter());
    }

    it("wait(expr) resolves true", async () => {
        const r = observe(wait(() => flag.on));
        set(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(r).toEqual({ settled: "resolved", value: true });
    });

    it("rejects on timeout while holding `for`", async () => {
        const r = observe(wait(() => flag.on, { for: 60_000, timeout: 30_000 }));
        set(true);
        await vi.advanceTimersByTimeAsync(30_000);
        expect(r.settled).toBe("rejected");
    });

    describe("wait.within", () => {
        it("resolves true when the condition comes true in time", async () => {
            const r = observe(wait.within(() => flag.on, "1m"));
            await vi.advanceTimersByTimeAsync(30_000);
            set(true);
            await vi.advanceTimersByTimeAsync(0);
            expect(r).toEqual({ settled: "resolved", value: true });
        });

        it("resolves false on timeout", async () => {
            const r = observe(wait.within(() => flag.on, 60_000));
            await vi.advanceTimersByTimeAsync(59_999);
            expect(r.settled).toBeNull();
            await vi.advanceTimersByTimeAsync(1);
            expect(r).toEqual({ settled: "resolved", value: false });
        });

        it("applies `for` within the timeout", async () => {
            const r = observe(wait.within(() => flag.on, 60_000, { for: 30_000 }));
            await vi.advanceTimersByTimeAsync(40_000);
            set(true);
            await vi.advanceTimersByTimeAsync(20_000);
            expect(r).toEqual({ settled: "resolved", value: false });
        });

        it("still resolves false after a restart", async () => {
            const original = wait.within(() => flag.on, 60_000);
            const r = restart(original);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(r).toEqual({ settled: "resolved", value: false });
        });
    });

    describe("across a restart", () => {
        it.each([
            ["without for", {}],
            ["with for", { for: 10_000 }],
        ])("keeps the original deadline (%s)", async (_, extra) => {
            const original = wait(() => flag.on, { timeout: 60_000, ...extra });
            await vi.advanceTimersByTimeAsync(40_000);

            const r = restart(original);
            await vi.advanceTimersByTimeAsync(19_999);
            expect(r.settled).toBeNull();
            await vi.advanceTimersByTimeAsync(1);
            expect(r.settled).toBe("rejected");
        });

        it("continues a `for` hold that was in progress", async () => {
            set(true);
            const original = wait(() => flag.on, { for: 10_000 });
            observe(original);
            await vi.advanceTimersByTimeAsync(6_000);

            const r = restart(original);
            await vi.advanceTimersByTimeAsync(3_999);
            expect(r.settled).toBeNull();
            await vi.advanceTimersByTimeAsync(1);
            expect(r).toEqual({ settled: "resolved", value: true });
        });

        it("starts the `for` hold over if the condition is false when resumed", async () => {
            set(true);
            const original = wait(() => flag.on, { for: 10_000 });
            observe(original);
            await vi.advanceTimersByTimeAsync(6_000);
            set(false);
            const r = restart(original);
            set(true);
            await vi.advanceTimersByTimeAsync(9_999);
            expect(r.settled).toBeNull();
            await vi.advanceTimersByTimeAsync(1);
            expect(r.settled).toBe("resolved");
        });

        it("times out promptly when the deadline passed while down", async () => {
            const original = wait(() => flag.on, { timeout: "1m" });
            vi.setSystemTime(NOW + 120_000);

            const r = restart(original);
            await vi.advanceTimersByTimeAsync(1);
            expect(r.settled).toBe("rejected");
        });

        it("resolves if the condition is already true when resumed past the deadline", async () => {
            const original = wait(() => flag.on, { timeout: 60_000 });
            vi.setSystemTime(NOW + 120_000);
            set(true);

            const r = restart(original);
            await vi.advanceTimersByTimeAsync(1);
            expect(r).toEqual({ settled: "resolved", value: true });
        });

        it("restarts a legacy relative `timeout` from now", async () => {
            const loaded = ResumablePromise.resumePromises([{
                id: "0", type: "wait", dependencies: [], sideeffect_free: true,
                data: { expr: "() => flag.on", timeout: 60_000 },
            }]);
            const r = observe(loaded["0"], awaiter());
            await vi.advanceTimersByTimeAsync(59_999);
            expect(r.settled).toBeNull();
            await vi.advanceTimersByTimeAsync(1);
            expect(r.settled).toBe("rejected");
        });
    });

    it("stops watching when cancelled", async () => {
        const expr = vi.fn(() => flag.on);
        const w = wait(expr, { timeout: 60_000, for: 10_000 });
        const r = observe(w);
        (w as any).cancel();
        await vi.advanceTimersByTimeAsync(0);
        expect(r.settled).toBe("rejected");

        expr.mockClear();
        set(true);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(expr).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });
});
