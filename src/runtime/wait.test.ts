import "../../test/helpers/mock_hypervisor";

import { observable, runInAction } from "mobx";

import { current } from "../hypervisor/current";
import { wait } from "./wait";

describe("wait(expr, { for })", () => {
    beforeEach(() => {
        jest.useFakeTimers();
        (current as any).application = {
            resumableStore: { track: () => { }, computeBatcher: { perform: (f: () => void) => f() } },
            invoke: (f: Function, ...args: any[]) => f(...args),
            cleanups: { unorderedGroup: () => ({ addExposed: (f: any) => f }) },
        };
    });
    afterEach(() => {
        jest.useRealTimers();
        delete (current as any).application;
    });

    function start(forSeconds: number) {
        const flag = observable({ on: false });
        const done = jest.fn();
        wait(() => flag.on, { for: forSeconds }).then(done);
        return { flag, done };
    }

    it("resolves only after the condition held for the full duration", async () => {
        const { flag, done } = start(5);
        runInAction(() => { flag.on = true; });
        await jest.advanceTimersByTimeAsync(4999);
        expect(done).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(done).toHaveBeenCalledTimes(1);
    });

    it("resets the hold when the condition goes false", async () => {
        const { flag, done } = start(5);
        runInAction(() => { flag.on = true; });
        await jest.advanceTimersByTimeAsync(3000);
        runInAction(() => { flag.on = false; });
        await jest.advanceTimersByTimeAsync(3000);
        runInAction(() => { flag.on = true; });
        await jest.advanceTimersByTimeAsync(4999);
        expect(done).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(done).toHaveBeenCalledTimes(1);
    });

    it("holds from the start when the condition is already true", async () => {
        const flag = observable({ on: true });
        const done = jest.fn();
        wait(() => flag.on, { for: 5 }).then(done);
        await jest.advanceTimersByTimeAsync(4999);
        expect(done).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(done).toHaveBeenCalledTimes(1);
    });
});
