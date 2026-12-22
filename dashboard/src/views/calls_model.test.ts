import type { CrossCallLogRow, CrossCallRow } from '@protocol';
import { describe, expect, it } from 'vitest';
import {
    applyCrossCallsDelta, blockedOn, callDuration, callFilterFromQuery, callFilterQuery, durationBar, isMuted, isStuck,
    matchesCallFilter, matchesOutcome, mergeRecent, muteLabel, sortCalls,
} from './calls_model';

const call = (uuid: string, over: Partial<CrossCallRow> = {}): CrossCallRow =>
    ({ uuid, source: 'a', target: 'b', method: 'm', status: 'pending', targetState: 'started', ...over });
const log = (uuid: string, over: Partial<CrossCallLogRow> = {}): CrossCallLogRow =>
    ({ uuid, source: 'a', target: 'b', method: 'm', outcome: 'ok', awaited: true, resumed: false, ...over });

describe('isStuck', () => {
    it('is what the server flags', () => {
        expect(isStuck(call('1', { stuck: true }))).toBe(true);
        expect(isStuck(call('1'))).toBe(false);
    });
});

describe('sortCalls', () => {
    it('puts stuck calls first, then oldest first; calls without a date last', () => {
        const rows = [call('new', { since: 20 }), call('nodate'), call('old', { since: 10 }), call('stuck', { stuck: true, since: 30 })];
        expect(sortCalls(rows).map(r => r.uuid)).toEqual(['stuck', 'old', 'new', 'nodate']);
    });
});

describe('blockedOn', () => {
    it('is the pending calls targeting the app', () => {
        const rows = [call('1'), call('2', { target: 'c' }), call('3', { status: 'started' })];
        expect(blockedOn(rows, 'b').map(r => r.uuid)).toEqual(['1']);
    });
});

describe('applyCrossCallsDelta', () => {
    const snap = { waiting: [call('w')], recent: [log('1'), log('2')], historyLength: 3 };
    it('replaces waiting, appends unseen calls and keeps the newest historyLength', () => {
        const next = applyCrossCallsDelta(snap, { waiting: [], append: [log('2'), log('3'), log('4')] });
        expect(next.waiting).toEqual([]);
        expect(next.recent.map(r => r.uuid)).toEqual(['2', '3', '4']);
    });
    it('a smaller historyLength trims; nothing new returns the same snapshot', () => {
        expect(applyCrossCallsDelta(snap, { append: [log('1')] })).toBe(snap);
        expect(applyCrossCallsDelta(snap, { append: [log('5')], historyLength: 1 }).recent.map(r => r.uuid)).toEqual(['5']);
    });
});

describe('call filter', () => {
    it('round-trips through the query, leaving out empty fields', () => {
        expect(callFilterFromQuery({ src: 'lights', dst: '', method: 'set', other: 'x' })).toEqual({ src: 'lights', method: 'set' });
        expect(callFilterQuery({ src: 'a', dst: '', method: '  ' })).toEqual({ src: 'a' });
    });
    it('matches source and target exactly, method by part (any case)', () => {
        const c = { source: 'lights', target: 'hvac', method: 'setAway' };
        expect(matchesCallFilter({}, c)).toBe(true);
        expect(matchesCallFilter({ src: 'lights', dst: 'hvac', method: 'AWAY' }, c)).toBe(true);
        expect(matchesCallFilter({ src: 'hvac' }, c)).toBe(false);
        expect(matchesCallFilter({ method: 'scene' }, c)).toBe(false);
    });
});

describe('mutes', () => {
    const c = { source: 'lights', target: 'hvac', method: 'tick' };
    it('an app mutes either side; target.method mutes that method', () => {
        expect(isMuted(['lights'], c)).toBe(true);
        expect(isMuted(['hvac'], c)).toBe(true);
        expect(isMuted(['hvac.tick'], c)).toBe(true);
        expect(isMuted(['lights.tick', 'other'], c)).toBe(false);
    });
    it('labels methods with parens', () => {
        expect(muteLabel('hvac.tick')).toBe('hvac.tick()');
        expect(muteLabel('sensors')).toBe('sensors');
    });
});

describe('outcomes', () => {
    it('Failed is threw, rejected, timed out and cancelled', () => {
        expect(['ok', 'threw', 'rejected', 'timed_out', 'cancelled', 'dropped'].filter(o => matchesOutcome('failed', o as any))).toEqual(['threw', 'rejected', 'timed_out', 'cancelled']);
        expect(matchesOutcome('ok', 'ok')).toBe(true);
        expect(matchesOutcome('all', 'dropped')).toBe(true);
    });
});

describe('mergeRecent', () => {
    it('dedupes history and captured calls, newest first', () => {
        const rows = mergeRecent([log('1', { madeAt: 1 }), log('2', { madeAt: 2 })], [log('2', { madeAt: 2 }), log('3', { madeAt: 3 })]);
        expect(rows.map(r => r.uuid)).toEqual(['3', '2', '1']);
    });
});

describe('duration', () => {
    it('is made to returned, or to finished when never returned', () => {
        expect(callDuration(log('1', { madeAt: 10, finishedAt: 20, returnedAt: 25 }))).toBe(15);
        expect(callDuration(log('1', { madeAt: 10, finishedAt: 20 }))).toBe(10);
        expect(callDuration(log('1', { finishedAt: 20 }))).toBeUndefined();
    });
    it('the bar splits pending from running; a call that never started was pending throughout', () => {
        const ran = durationBar(log('1', { madeAt: 0, startedAt: 0, returnedAt: 1000 }))!;
        expect(ran.pending).toBe(0);
        expect(ran.running).toBeCloseTo(8 + 19 * 3);
        const never = durationBar(log('1', { madeAt: 0, finishedAt: 60_000, outcome: 'timed_out' }))!;
        expect(never.pending).toBeCloseTo(8 + 19 * Math.log10(60_000));
        expect(never.running).toBe(1.5);
    });
});
