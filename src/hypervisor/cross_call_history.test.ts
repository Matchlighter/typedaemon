import { CrossCallHistory, callArgsText, crossCallRecord, matchesCallPattern, type CrossCallHistoryConfig } from "./cross_call_history";
import type { CrossAppCall, CrossCallEvent } from "./cross_call";

const call = (over: Partial<CrossAppCall> = {}): CrossAppCall =>
    ({ uuid: 'u1', source_app: 'lights', target_app: 'hvac', method: 'setAway', parameters: [true], status: 'returning', awaited: true, created_at: 1000, outcome: 'ok', ...over });
const done = (over: Partial<CrossAppCall> = {}, extra: Partial<CrossCallEvent> = {}): CrossCallEvent =>
    ({ type: 'returned', call: call(over), at: 2000, done: true, resumed: false, ...extra });

describe("matchesCallPattern", () => {
    const c = { source_app: 'lights', target_app: 'hvac', method: 'tick' };
    it("a bare name is an app on either side", () => {
        expect(matchesCallPattern('lights', c)).toBe(true);
        expect(matchesCallPattern('hvac', c)).toBe(true);
        expect(matchesCallPattern('other', c)).toBe(false);
    });
    it("app.method is a method of that target; *.method that method on any target", () => {
        expect(matchesCallPattern('hvac.tick', c)).toBe(true);
        expect(matchesCallPattern('lights.tick', c)).toBe(false);
        expect(matchesCallPattern('hvac.tock', c)).toBe(false);
        expect(matchesCallPattern('*.tick', c)).toBe(true);
        expect(matchesCallPattern('*.tock', c)).toBe(false);
    });
});

describe("crossCallRecord", () => {
    it("carries the route, outcome, flags and the four timestamps", () => {
        const r = crossCallRecord(done({ started_at: 1001, finished_at: 1005, returned_at: 1006, value: 'ok!' }, { resumed: true }));
        expect(r).toEqual({
            uuid: 'u1', source: 'lights', target: 'hvac', method: 'setAway', args: 'true', result: '"ok!"', outcome: 'ok',
            awaited: true, resumed: true, madeAt: 1000, startedAt: 1001, finishedAt: 1005, returnedAt: 1006,
        });
    });
    it("an error result is its text; args and result are cut at 2 KB", () => {
        const big = 'x'.repeat(5000);
        const r = crossCallRecord(done({ parameters: [big], outcome: 'threw', result: 'reject_error', value: `Error: ${big}` }));
        expect(r.result!.startsWith('Error: xxx')).toBe(true);
        expect(r.result!.length).toBe(2048);
        expect(r.args!.length).toBe(2048);
        expect(r.args!.endsWith('…')).toBe(true);
    });
    it("leaves out what the call lacks", () => {
        const r = crossCallRecord(done({ parameters: [], value: undefined, created_at: undefined }));
        expect(r).not.toHaveProperty('args');
        expect(r).not.toHaveProperty('result');
        expect(r).not.toHaveProperty('madeAt');
    });
});

describe("callArgsText", () => {
    it("joins JSON args without brackets, cut at max", () => {
        expect(callArgsText([1, 'a', { b: 2 }], 200)).toBe('1, "a", {"b":2}');
        expect(callArgsText(['abcdef'], 5)).toBe('"abc…');
        expect(callArgsText([], 5)).toBeUndefined();
    });
});

describe("CrossCallHistory", () => {
    let config: CrossCallHistoryConfig | undefined;
    let history: CrossCallHistory;
    beforeEach(() => {
        config = undefined;
        history = new CrossCallHistory(() => config);
    });

    it("keeps finished calls, oldest first, up to 250 by default", () => {
        for (let i = 0; i < 300; i++) history.add(done({ uuid: `u${i}` }));
        const list = history.list();
        expect(list).toHaveLength(250);
        expect(list[0].uuid).toBe('u50');
        expect(list[249].uuid).toBe('u299');
        expect(history.length).toBe(250);
    });

    it("stays bounded under a long burst", () => {
        config = { length: 10 };
        for (let i = 0; i < 10_000; i++) history.add(done({ uuid: `u${i}` }));
        expect((history as any).entries.length).toBeLessThanOrEqual(20);
        expect(history.list().map(r => r.uuid)).toEqual(Array.from({ length: 10 }, (_, i) => `u${9990 + i}`));
    });

    it("length 0 keeps nothing and tells nobody", () => {
        config = { length: 0 };
        const cb = vi.fn();
        history.on(cb);
        expect(history.add(done())).toBeUndefined();
        expect(history.list()).toEqual([]);
        expect(cb).not.toHaveBeenCalled();
    });

    it("a shorter length applies at once", () => {
        for (let i = 0; i < 5; i++) history.add(done({ uuid: `u${i}` }));
        config = { length: 2 };
        expect(history.list().map(r => r.uuid)).toEqual(['u3', 'u4']);
    });

    it("never logs excluded calls", () => {
        config = { exclude: ['sensors', 'hvac.tick', '*.heartbeat'] };
        history.add(done({ source_app: 'sensors' }));
        history.add(done({ target_app: 'hvac', method: 'tick' }));
        history.add(done({ target_app: 'x', method: 'heartbeat' }));
        history.add(done({ uuid: 'kept' }));
        expect(history.list().map(r => r.uuid)).toEqual(['kept']);
    });

    it("tells listeners about each logged call; unsubscribing stops it", () => {
        const cb = vi.fn();
        const off = history.on(cb);
        history.add(done({ uuid: 'a' }));
        off();
        history.add(done({ uuid: 'b' }));
        expect(cb.mock.calls.map(([r]) => r.uuid)).toEqual(['a']);
    });
});
