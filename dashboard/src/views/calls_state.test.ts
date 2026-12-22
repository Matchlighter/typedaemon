import type { CrossCallLogRow } from '@protocol';
import { describe, expect, it } from 'vitest';
import { ConnectionStore } from '../stores/connection_store';
import { FakeSocket } from '../test/fake_socket';
import { CallMutes, CallsViewState } from './calls_state';

const log = (uuid: string): CrossCallLogRow => ({ uuid, source: 'a', target: 'b', method: 'm', outcome: 'ok', awaited: true, resumed: false });
const memHost = (init: string | null = null) => {
    const h = { saved: init, get: () => h.saved, set: (v: string) => { h.saved = v } };
    return h;
};

function setup() {
    let sock!: FakeSocket;
    const conn = new ConnectionStore({ url: 'ws://h/ws', createSocket: () => (sock = new FakeSocket()) });
    sock.open();
    const subs = () => sock.sent.filter(m => m.type === 'subscribe' && m.topic === 'crossCallCapture');
    const unsubs = () => sock.sent.filter(m => m.type === 'unsubscribe').map(m => m.id);
    return { conn, sock, subs, unsubs };
}

describe('CallMutes', () => {
    it('adds once, removes, and saves to the host; a reload reads them back', () => {
        const host = memHost();
        const m = new CallMutes(host);
        m.add('hvac.tick');
        m.add('hvac.tick');
        m.add('sensors');
        m.remove('hvac.tick');
        expect(m.list).toEqual(['sensors']);
        expect(new CallMutes(host).list).toEqual(['sensors']);
    });
    it('ignores a corrupt saved list', () => {
        expect(new CallMutes(memHost('{nope')).list).toEqual([]);
        expect(new CallMutes(memHost('[1,"a"]')).list).toEqual(['a']);
    });
});

describe('CallCapture', () => {
    it('subscribes with the params and folds every batch into rows', () => {
        const { conn, sock, subs } = setup();
        const { capture } = new CallsViewState(conn, memHost());
        capture.start({ source: 'a', exclude: ['b.m'] });
        expect(capture.capturing).toBe(true);
        const [sub] = subs();
        expect(sub.params).toEqual({ source: 'a', exclude: ['b.m'] });
        sock.serverSend({ type: 'snapshot', id: sub.id, data: { calls: [] } });
        sock.serverSend({ type: 'delta', id: sub.id, data: { calls: [log('1'), log('2')] } });
        sock.serverSend({ type: 'delta', id: sub.id, data: { calls: [log('3')] } });
        expect(capture.rows.map(r => r.uuid)).toEqual(['1', '2', '3']);
    });

    it('follow restarts the stream only when the params changed; captured rows stay', () => {
        const { conn, sock, subs, unsubs } = setup();
        const { capture } = new CallsViewState(conn, memHost());
        capture.follow({ source: 'a' });
        expect(subs()).toHaveLength(0);
        capture.start({ source: 'a' });
        const first = subs()[0];
        sock.serverSend({ type: 'snapshot', id: first.id, data: { calls: [] } });
        sock.serverSend({ type: 'delta', id: first.id, data: { calls: [log('1')] } });
        capture.follow({ source: 'a' });
        expect(subs()).toHaveLength(1);
        capture.follow({ source: 'b' });
        expect(subs()).toHaveLength(2);
        expect(unsubs()).toEqual([first.id]);
        expect(capture.rows.map(r => r.uuid)).toEqual(['1']);
    });

    it('stop unsubscribes and keeps the rows', () => {
        const { conn, sock, subs, unsubs } = setup();
        const { capture } = new CallsViewState(conn, memHost());
        capture.start({});
        const [sub] = subs();
        sock.serverSend({ type: 'snapshot', id: sub.id, data: { calls: [] } });
        sock.serverSend({ type: 'delta', id: sub.id, data: { calls: [log('1')] } });
        capture.stop();
        expect(capture.capturing).toBe(false);
        expect(unsubs()).toEqual([sub.id]);
        expect(capture.rows).toHaveLength(1);
    });
});

describe('CallsViewState.clear', () => {
    it('hides the calls listed so far, in this browser only, until shown again', () => {
        const s = new CallsViewState(setup().conn, memHost());
        s.select('1');
        s.clear([log('1'), log('2')]);
        expect(s.isCleared('1')).toBe(true);
        expect(s.isCleared('3')).toBe(false);
        expect(s.selected).toBeUndefined();
        expect(s.hasCleared).toBe(true);
        s.showCleared();
        expect(s.isCleared('1')).toBe(false);
    });
});
