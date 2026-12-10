import { createSandboxTimers } from "./vm";

describe("createSandboxTimers", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test("intervals are cleared on shutdown even after they have ticked", () => {
        const timers = createSandboxTimers();
        const cb = jest.fn();
        timers.globals.setInterval(cb, 100);

        jest.advanceTimersByTime(250);
        expect(cb).toHaveBeenCalledTimes(2);

        timers.clearAll();
        jest.advanceTimersByTime(1000);
        expect(cb).toHaveBeenCalledTimes(2);
    });

    test("fired timeouts are untracked; pending ones are cleared on shutdown", () => {
        const timers = createSandboxTimers();
        const fired = jest.fn();
        const pending = jest.fn();
        timers.globals.setTimeout(fired, 10);
        timers.globals.setTimeout(pending, 1000);

        jest.advanceTimersByTime(20);
        expect(fired).toHaveBeenCalledTimes(1);
        expect(timers.size).toBe(1);

        timers.clearAll();
        jest.advanceTimersByTime(2000);
        expect(pending).not.toHaveBeenCalled();
    });

    test("clearTimeout and clearInterval are interchangeable and untrack the timer", () => {
        const timers = createSandboxTimers();
        const cb = jest.fn();
        const iv = timers.globals.setInterval(cb, 100);
        const to = timers.globals.setTimeout(cb, 100);

        timers.globals.clearTimeout(iv);
        timers.globals.clearInterval(to);
        expect(timers.size).toBe(0);

        jest.advanceTimersByTime(500);
        expect(cb).not.toHaveBeenCalled();
    });

    test("delays may be duration strings", () => {
        const timers = createSandboxTimers();
        const once = jest.fn();
        const every = jest.fn();
        timers.globals.setTimeout(once, "2s");
        timers.globals.setInterval(every, "1s");

        jest.advanceTimersByTime(1999);
        expect(once).not.toHaveBeenCalled();
        expect(every).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(1);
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
        const cb = jest.fn();
        timers.globals.setTimeout(cb, 10, "a", 1);
        timers.globals.setInterval(cb, 10, "b", 2);

        jest.advanceTimersByTime(10);
        expect(cb).toHaveBeenCalledWith("a", 1);
        expect(cb).toHaveBeenCalledWith("b", 2);
        timers.clearAll();
    });
});
