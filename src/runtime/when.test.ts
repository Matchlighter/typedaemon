import "../../test/helpers/mock_hypervisor";

import { observable } from "mobx";

import { current } from "../hypervisor/current";
import { when, WHEN_DEFAULT_RESUME_MAX, type WhenOptions } from "./when";

const WHENS_KEY = "td:whens";
const NOW = 1_700_000_000_000;

/** Fake app: in-memory persistedStorage (as `objectSet`/`getValue` see it) and pass-through invoke/cleanups */
function makeApp(initial: Record<string, any> = {}) {
    const store: Record<string, any> = { [WHENS_KEY]: { ...initial } };
    const app = {
        invoke: (f: Function, ...args: any[]) => f(...args),
        cleanups: { unorderedGroup: () => ({ addExposed: (f: any) => f }) },
        persistedStorage: {
            getValue: (k: string) => store[k],
            objectSet: (k: string, sub: string, value: any) => {
                if (value === undefined) delete store[k][sub];
                else store[k][sub] = value;
            },
        },
    };
    return { app, whens: store[WHENS_KEY] };
}

describe("when resume", () => {
    const saved = (agoMs: number) => ({ active_timestamp: NOW - agoMs, last_timestamp: NOW - agoMs, count: 0 });

    beforeEach(() => {
        vi.useFakeTimers({ now: NOW });
        vi.spyOn(console, "warn").mockImplementation(() => { });
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        delete (current as any).application;
    });

    /** Connect a resumable when over a flag that is already true; returns the callback mock and disposer */
    function connect(initial: Record<string, any>, resume: any) {
        const { app, whens } = makeApp(initial);
        (current as any).application = app;
        const flag = observable({ on: true });
        const cb = vi.fn();
        const dispose = when(() => flag.on, { for: 30_000, resume })(cb) as () => void;
        return { cb, dispose, whens, flag };
    }

    it("resumes fresh state (timer fires from the saved timestamp)", () => {
        const { cb, dispose } = connect({ w: saved(60 * 60 * 1000) }, { id: "w", max: 24 * 60 * 60 * 1000 });
        vi.advanceTimersByTime(1);
        expect(cb).toHaveBeenCalledTimes(1);
        dispose();
    });

    it("drops state older than an explicit max", () => {
        const { cb, whens, dispose } = connect({ w: saved(120_000) }, { id: "w", max: 60_000 });
        vi.advanceTimersByTime(1);
        // stale state discarded
        expect(cb).not.toHaveBeenCalled();
        expect(whens.w).toBeUndefined();
        dispose();
    });

    it("applies the default max when resume has no max", () => {
        const r = { id: "w" };
        const stale = connect({ w: saved(WHEN_DEFAULT_RESUME_MAX + 60_000) }, r);
        vi.advanceTimersByTime(1);
        expect(stale.cb).not.toHaveBeenCalled();
        stale.dispose();

        const fresh = connect({ w: saved(WHEN_DEFAULT_RESUME_MAX - 60_000) }, r);
        vi.advanceTimersByTime(1);
        expect(fresh.cb).toHaveBeenCalledTimes(1);
        fresh.dispose();
    });

    it("accepts a duration string for max", () => {
        const { cb, dispose } = connect({ w: saved(120_000) }, { id: "w", max: "1m" });
        vi.advanceTimersByTime(1);
        expect(cb).not.toHaveBeenCalled();
        dispose();
    });

    it("rejects an invalid duration string when defined", () => {
        expect(() => when(() => true, { for: "soon" })).toThrow(/Invalid duration/);
    });

    it("max: null keeps no limit", () => {
        const { cb, dispose } = connect({ w: saved(WHEN_DEFAULT_RESUME_MAX * 10) }, { id: "w", max: null });
        vi.advanceTimersByTime(1);
        expect(cb).toHaveBeenCalledTimes(1);
        dispose();
    });
});

describe("when repeat options", () => {
    it("rejects repeat without an interval or `for` (would re-fire with no delay)", () => {
        expect(() => when(() => true, { repeat: true })).toThrow(/Interval must be greater than 0/);
    });

    it("rejects a non-positive repeat interval", () => {
        expect(() => when(() => true, { repeat: { interval: 0 } })).toThrow(/Interval must be greater than 0/);
    });
});

describe("when fireImmediately", () => {
    beforeEach(() => {
        vi.useFakeTimers({ now: NOW });
        (current as any).application = makeApp().app;
    });
    afterEach(() => {
        vi.useRealTimers();
        delete (current as any).application;
    });

    function connect(on: boolean, options: WhenOptions) {
        const flag = observable({ on });
        const cb = vi.fn();
        const dispose = when(() => flag.on, options)(cb) as () => void;
        return { cb, dispose, flag };
    }

    it("by default ignores an already-true expr until it goes false and true again", () => {
        const { cb, dispose, flag } = connect(true, {});
        vi.advanceTimersByTime(1);
        expect(cb).not.toHaveBeenCalled();
        flag.on = false;
        flag.on = true;
        vi.advanceTimersByTime(1);
        expect(cb).toHaveBeenCalledTimes(1);
        dispose();
    });

    it("runs for an already-true expr at connect", () => {
        const { cb, dispose } = connect(true, { fireImmediately: true });
        vi.advanceTimersByTime(1);
        expect(cb).toHaveBeenCalledTimes(1);
        dispose();
    });

    it("starts the `for` timer at connect", () => {
        const { cb, dispose } = connect(true, { fireImmediately: true, for: 30_000 });
        vi.advanceTimersByTime(29_999);
        expect(cb).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(cb).toHaveBeenCalledTimes(1);
        dispose();
    });

    it("starts `repeat` from connect", async () => {
        const { cb, dispose } = connect(true, { fireImmediately: true, for: 10_000, repeat: true });
        await vi.advanceTimersByTimeAsync(10_000);
        expect(cb).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(cb).toHaveBeenCalledTimes(2);
        dispose();
    });

    it("keeps a saved `resume` timer rather than restarting it at connect", () => {
        const { app } = makeApp({ w: { active_timestamp: NOW - 20_000, last_timestamp: NOW - 20_000, count: 0 } });
        (current as any).application = app;
        const { cb, dispose } = connect(true, { fireImmediately: true, for: 30_000, resume: { id: "w" } });
        vi.advanceTimersByTime(10_000);
        expect(cb).toHaveBeenCalledTimes(1);
        dispose();
    });

    it("waits for a rising edge when expr is false at connect", () => {
        const { cb, dispose, flag } = connect(false, { fireImmediately: true });
        vi.advanceTimersByTime(1);
        expect(cb).not.toHaveBeenCalled();
        flag.on = true;
        vi.advanceTimersByTime(1);
        expect(cb).toHaveBeenCalledTimes(1);
        dispose();
    });
});
