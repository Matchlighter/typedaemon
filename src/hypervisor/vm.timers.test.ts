import { createSandboxTimers } from "./vm";

describe("createSandboxTimers", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    test("intervals are cleared on shutdown even after they have ticked", () => {
        const timers = createSandboxTimers();
        const cb = vi.fn();
        timers.globals.setInterval(cb, 100);

        vi.advanceTimersByTime(250);
        expect(cb).toHaveBeenCalledTimes(2);

        timers.clearAll();
        vi.advanceTimersByTime(1000);
        expect(cb).toHaveBeenCalledTimes(2);
    });

    test("fired timeouts are untracked; pending ones are cleared on shutdown", () => {
        const timers = createSandboxTimers();
        const fired = vi.fn();
        const pending = vi.fn();
        timers.globals.setTimeout(fired, 10);
        timers.globals.setTimeout(pending, 1000);

        vi.advanceTimersByTime(20);
        expect(fired).toHaveBeenCalledTimes(1);
        expect(timers.size).toBe(1);

        timers.clearAll();
        vi.advanceTimersByTime(2000);
        expect(pending).not.toHaveBeenCalled();
    });

    test("clearTimeout and clearInterval are interchangeable and untrack the timer", () => {
        const timers = createSandboxTimers();
        const cb = vi.fn();
        const iv = timers.globals.setInterval(cb, 100);
        const to = timers.globals.setTimeout(cb, 100);

        timers.globals.clearTimeout(iv);
        timers.globals.clearInterval(to);
        expect(timers.size).toBe(0);

        vi.advanceTimersByTime(500);
        expect(cb).not.toHaveBeenCalled();
    });

    test("delays may be duration strings", () => {
        const timers = createSandboxTimers();
        const once = vi.fn();
        const every = vi.fn();
        timers.globals.setTimeout(once, "2s");
        timers.globals.setInterval(every, "1s");

        vi.advanceTimersByTime(1999);
        expect(once).not.toHaveBeenCalled();
        expect(every).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(1);
        expect(once).toHaveBeenCalledTimes(1);
        expect(every).toHaveBeenCalledTimes(2);
        timers.clearAll();
    });

    test("an invalid duration string throws instead of firing immediately", () => {
        const timers = createSandboxTimers();
        expect(() => timers.globals.setTimeout(() => { }, "soon")).toThrow(/Invalid duration/);
        expect(timers.size).toBe(0);
    });

    test("extra arguments are forwarded to callbacks", () => {
        const timers = createSandboxTimers();
        const cb = vi.fn();
        timers.globals.setTimeout(cb, 10, "a", 1);
        timers.globals.setInterval(cb, 10, "b", 2);

        vi.advanceTimersByTime(10);
        expect(cb).toHaveBeenCalledWith("a", 1);
        expect(cb).toHaveBeenCalledWith("b", 2);
        timers.clearAll();
    });
});
