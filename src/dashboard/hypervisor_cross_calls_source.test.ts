import { EventEmitter } from 'events';
import type { CrossAppCall, CrossCallEvent } from '../hypervisor/cross_call';
import { CrossCallHistory } from '../hypervisor/cross_call_history';
import { captureMatches, hypervisorCrossCallsSource, type CrossCallsHost } from './hypervisor_cross_calls_source';

function setup(over: { calls?: Partial<CrossAppCall>[]; apps?: { id: string; state: string }[] } = {}) {
    const events = new EventEmitter();
    const callChange = new EventEmitter();
    const eventCbs = new Set<(e: CrossCallEvent) => void>();
    const cancelled: string[] = [];
    const history = new CrossCallHistory(() => ({ length: 5 }));
    const host = {
        crossCallStore: {
            cancelCall: (uuid: string) => cancelled.push(uuid),
            listCalls: () => over.calls ?? [],
            onChange: (cb: () => void) => { callChange.on('c', cb); return () => callChange.off('c', cb) },
            onEvent: (cb: (e: CrossCallEvent) => void) => { eventCbs.add(cb); return () => eventCbs.delete(cb) },
            history,
        },
        listApplications: () => over.apps ?? [],
        on: (e: string, cb: any) => events.on(e, cb),
        off: (e: string, cb: any) => events.off(e, cb),
    } as unknown as CrossCallsHost;
    const emitEvent = (e: Omit<Partial<CrossCallEvent>, 'call'> & { call: Partial<CrossAppCall> }) =>
        eventCbs.forEach(cb => cb({ type: 'returned', at: 1, done: true, resumed: false, ...e, call: { uuid: 'u', source_app: 'a', target_app: 'b', method: 'm', status: 'returning', awaited: true, outcome: 'ok', ...e.call } }));
    return { source: hypervisorCrossCallsSource(host), events, callChange, cancelled, history, emitEvent, eventListeners: () => eventCbs.size };
}

describe('captureMatches', () => {
    const c = { source_app: 'lights', target_app: 'hvac', method: 'setAway' };
    it('matches everything with no params', () => expect(captureMatches({}, c)).toBe(true));
    it('filters by source, target and part of the method (any case)', () => {
        expect(captureMatches({ source: 'lights', target: 'hvac', method: 'AWAY' }, c)).toBe(true);
        expect(captureMatches({ source: 'hvac' }, c)).toBe(false);
        expect(captureMatches({ target: 'lights' }, c)).toBe(false);
        expect(captureMatches({ method: 'scene' }, c)).toBe(false);
    });
    it('leaves out excluded (muted) calls', () => {
        expect(captureMatches({ exclude: ['hvac.setAway'] }, c)).toBe(false);
        expect(captureMatches({ exclude: ['lights'] }, c)).toBe(false);
        expect(captureMatches({ exclude: ['*.setAway'] }, c)).toBe(false);
        expect(captureMatches({ exclude: ['other', 'hvac.other'] }, c)).toBe(true);
    });
    it('ignores params of the wrong type (they come from the socket)', () => {
        expect(captureMatches({ source: 5, exclude: 'lights', method: '' } as any, c)).toBe(true);
        expect(captureMatches({ exclude: [3, 'lights'] } as any, c)).toBe(false);
    });
});

describe('hypervisorCrossCallsSource', () => {
    it('maps waiting calls to rows with the target state; a dead or unknown target is stuck', () => {
        const { source } = setup({
            apps: [{ id: 'b', state: 'dead' }, { id: 'a', state: 'started' }],
            calls: [
                { uuid: 'u1', source_app: 'a', target_app: 'b', method: 'ping', status: 'pending', created_at: 5, start_by: 99, parameters: ['hi', { n: 1 }] },
                { uuid: 'u2', source_app: 'b', target_app: 'gone', method: 'x', status: 'started' },
                { uuid: 'u3', source_app: 'b', target_app: 'a', method: 'y', status: 'started' },
            ],
        });
        expect(source.waiting()).toEqual([
            { uuid: 'u1', source: 'a', target: 'b', method: 'ping', status: 'pending', since: 5, timeoutAt: 99, targetState: 'dead', args: '"hi", {"n":1}', stuck: true },
            { uuid: 'u2', source: 'b', target: 'gone', method: 'x', status: 'started', stuck: true },
            { uuid: 'u3', source: 'b', target: 'a', method: 'y', status: 'started', targetState: 'started' },
        ]);
    });

    it('onWaitingChange fires for call changes and app lifecycle; the disposer detaches both', () => {
        const { source, events, callChange } = setup();
        const cb = vi.fn();
        const off = source.onWaitingChange(cb);
        callChange.emit('c');
        events.emit('app_lifecycle', { id: 'x' }, 'dead');
        expect(cb).toHaveBeenCalledTimes(2);
        off();
        callChange.emit('c');
        events.emit('app_lifecycle', { id: 'x' }, 'dead');
        expect(cb).toHaveBeenCalledTimes(2);
    });

    it('serves the history and its additions', () => {
        const { source, history, emitEvent } = setup();
        const logged = vi.fn();
        source.onLogged(logged);
        emitEvent({ call: {} });
        history.add({ type: 'returned', at: 1, done: true, resumed: false, call: { uuid: 'h1', source_app: 'a', target_app: 'b', method: 'm', status: 'returning', awaited: true, outcome: 'ok' } });
        expect(source.recent().map(r => r.uuid)).toEqual(['h1']);
        expect(source.historyLength()).toBe(5);
        expect(logged).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'h1' }));
    });

    it('onFinished sends each matching call on its last event only', () => {
        const { source, emitEvent, eventListeners } = setup();
        const cb = vi.fn();
        const off = source.onFinished({ target: 'b', exclude: ['b.muted'] }, cb);
        emitEvent({ type: 'made', done: false, call: { uuid: 'early' } });
        emitEvent({ call: { uuid: 'other', target_app: 'c' } });
        emitEvent({ call: { uuid: 'muted', method: 'muted' } });
        emitEvent({ call: { uuid: 'hit', parameters: [1] } });
        expect(cb.mock.calls.map(([r]) => [r.uuid, r.args])).toEqual([['hit', '1']]);
        off();
        expect(eventListeners()).toBe(0);
    });

    it('cancel delegates to the call store', () => {
        const { source, cancelled } = setup();
        source.cancel('u1');
        expect(cancelled).toEqual(['u1']);
    });
});
