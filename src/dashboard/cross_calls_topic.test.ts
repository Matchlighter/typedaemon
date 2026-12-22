import type { CrossCallCaptureParams, CrossCallLogRow, CrossCallRow } from './protocol';
import { crossCallCaptureTopic, crossCallsTopic, type CrossCallsSource } from './cross_calls_topic';

const waitingRow = (uuid: string): CrossCallRow => ({ uuid, source: 'a', target: 'b', method: 'm', status: 'pending' });
const logRow = (uuid: string): CrossCallLogRow => ({ uuid, source: 'a', target: 'b', method: 'm', outcome: 'ok', awaited: true, resumed: false });

function setup() {
    let waiting: CrossCallRow[] = [];
    const recent: CrossCallLogRow[] = [logRow('old')];
    const waitingCbs = new Set<() => void>();
    const loggedCbs = new Set<(r: CrossCallLogRow) => void>();
    const finished = new Set<{ params: CrossCallCaptureParams; cb: (r: CrossCallLogRow) => void }>();
    const source: CrossCallsSource = {
        waiting: () => waiting,
        onWaitingChange: cb => { waitingCbs.add(cb); return () => waitingCbs.delete(cb) },
        recent: () => recent,
        historyLength: () => 250,
        onLogged: cb => { loggedCbs.add(cb); return () => loggedCbs.delete(cb) },
        onFinished: (params, cb) => { const s = { params, cb }; finished.add(s); return () => finished.delete(s) },
    };
    return {
        source, finished,
        setWaiting: (w: CrossCallRow[]) => { waiting = w; waitingCbs.forEach(cb => cb()) },
        log: (r: CrossCallLogRow) => loggedCbs.forEach(cb => cb(r)),
        finish: (r: CrossCallLogRow) => finished.forEach(s => s.cb(r)),
        listeners: () => waitingCbs.size + loggedCbs.size + finished.size,
    };
}

describe('crossCalls topic', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('snapshots the waiting calls, the history and its length', async () => {
        const t = setup();
        t.setWaiting([waitingRow('w1')]);
        expect(await crossCallsTopic(t.source).snapshot()).toEqual({ waiting: [waitingRow('w1')], recent: [logRow('old')], historyLength: 250 });
    });

    it('batches a burst: one delta with the fresh waiting list and the logged calls appended', () => {
        const t = setup();
        const emit = vi.fn();
        crossCallsTopic(t.source, { flushMs: 50 }).subscribe(undefined, emit);
        t.setWaiting([waitingRow('w1')]);
        t.log(logRow('n1'));
        t.log(logRow('n2'));
        expect(emit).not.toHaveBeenCalled();
        vi.advanceTimersByTime(50);
        expect(emit.mock.calls).toEqual([[{ waiting: [waitingRow('w1')], append: [logRow('n1'), logRow('n2')], historyLength: 250 }]]);
    });

    it('sends nothing when the waiting list is unchanged; only appends', () => {
        const t = setup();
        const emit = vi.fn();
        crossCallsTopic(t.source, { flushMs: 10 }).subscribe(undefined, emit);
        t.setWaiting([]);
        vi.advanceTimersByTime(10);
        expect(emit).not.toHaveBeenCalled();
        t.log(logRow('n1'));
        vi.advanceTimersByTime(10);
        expect(emit.mock.calls).toEqual([[{ append: [logRow('n1')], historyLength: 250 }]]);
    });

    it('detaches from the source on unsubscribe, dropping a pending batch', () => {
        const t = setup();
        const emit = vi.fn();
        const off = crossCallsTopic(t.source, { flushMs: 10 }).subscribe(undefined, emit);
        t.log(logRow('n1'));
        off();
        vi.advanceTimersByTime(10);
        expect(emit).not.toHaveBeenCalled();
        expect(t.listeners()).toBe(0);
    });
});

describe('crossCallCapture topic', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('has an empty snapshot and streams finished calls in batches, passing the params on', async () => {
        const t = setup();
        const topic = crossCallCaptureTopic(t.source, { flushMs: 10 });
        expect(await topic.snapshot({ source: 'a' })).toEqual({ calls: [] });
        const emit = vi.fn();
        topic.subscribe({ source: 'a', exclude: ['b.m'] }, emit);
        expect([...t.finished][0].params).toEqual({ source: 'a', exclude: ['b.m'] });
        t.finish(logRow('c1'));
        t.finish(logRow('c2'));
        vi.advanceTimersByTime(10);
        expect(emit.mock.calls).toEqual([[{ calls: [logRow('c1'), logRow('c2')] }]]);
    });

    it('detaches on unsubscribe', () => {
        const t = setup();
        const emit = vi.fn();
        const off = crossCallCaptureTopic(t.source, { flushMs: 10 }).subscribe({}, emit);
        t.finish(logRow('c1'));
        off();
        vi.advanceTimersByTime(10);
        expect(emit).not.toHaveBeenCalled();
        expect(t.listeners()).toBe(0);
    });
});
