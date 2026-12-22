// @vitest-environment happy-dom
import type { CrossCallLogRow, CrossCallRow, CrossCallsSnapshot, ServerMessage } from '@protocol';
import { observable, runInAction } from 'mobx';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeSocket } from '../test/fake_socket';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const sock = vi.hoisted(() => ({ current: null as any, connection: null as any, route: null as any }));
vi.mock('../app', () => ({ app: { get connection() { return sock.connection }, get route() { return sock.route } } }));
// The browser's saved strings, in memory
const saved = vi.hoisted(() => new Map<string, string>());
vi.mock('../stores/browser_storage', () => ({ browserKeyValue: (key: string) => ({ get: () => saved.get(key) ?? null, set: (v: string) => saved.set(key, v) }) }));

const waiting = (uuid: string, over: Partial<CrossCallRow> = {}): CrossCallRow =>
    ({ uuid, source: 'lights', target: 'door', method: 'open', status: 'pending', targetState: 'started', since: Date.now() - 60_000, ...over });
const done = (uuid: string, over: Partial<CrossCallLogRow> = {}): CrossCallLogRow =>
    ({ uuid, source: 'lights', target: 'hvac', method: 'setMode', args: '"eco"', result: 'true', outcome: 'ok', awaited: true, resumed: false, madeAt: 1000, startedAt: 1004, finishedAt: 1020, returnedAt: 1021, ...over });

let host: HTMLElement, root: Root;
const sent = () => sock.current.sent as any[];
const serverSend = (m: ServerMessage) => act(() => { sock.current.onmessage({ data: JSON.stringify(m) }) });
const subOf = (topic: string) => sent().filter(m => m.type === 'subscribe' && m.topic === topic).at(-1);
const snapshot = (data: Partial<CrossCallsSnapshot>) =>
    serverSend({ type: 'snapshot', id: subOf('crossCalls').id, data: { waiting: [], recent: [], historyLength: 250, ...data } });
const click = (el: Element | null | undefined) => act(async () => { (el as HTMLElement).click() });
const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent === label || b.getAttribute('aria-label') === label);
const recentRows = () => [...host.querySelectorAll('.calls-lrow')].map(r => r.getAttribute('data-call'));

beforeEach(async () => {
    vi.resetModules();
    saved.clear();
    // VirtualList measures its scroller; happy-dom has no layout
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(37);
    const { ConnectionStore } = await import('../stores/connection_store');
    sock.connection = new ConnectionStore({ url: 'ws://x/ws', createSocket: () => (sock.current = new FakeSocket()) });
    sock.route = observable({ query: {} as Record<string, string>, navigate: vi.fn() }, { navigate: false });
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() });

async function mount() {
    const { CrossCalls } = await import('./CrossCalls');
    await act(async () => { root.render(<CrossCalls />) });
    act(() => sock.current.open());
}

describe('Cross-app calls view', () => {
    it('lists waiting calls, stuck ones first with why', async () => {
        await mount();
        await snapshot({ waiting: [waiting('u1'), waiting('u2', { targetState: 'dead', stuck: true }), waiting('u3', { targetState: undefined, stuck: true, target: 'gone' })] });
        const rows = [...host.querySelectorAll('.calls-waiting tbody tr')];
        expect(rows.map(r => r.getAttribute('data-call'))).toEqual(['u2', 'u3', 'u1']);
        expect(rows[0].textContent).toContain('Target door is dead');
        expect(rows[1].textContent).toContain('Target gone is missing');
        expect(rows[2].hasAttribute('data-stuck')).toBe(false);
        expect(host.textContent).toContain('lights→door.open()');
    });

    it('says when nothing waits or nothing has finished', async () => {
        await mount();
        await snapshot({});
        expect(host.textContent).toContain('Nothing waiting.');
        expect(host.textContent).toContain('No recent calls');
        expect(host.textContent).toContain('Last 250 calls kept by the server');
    });

    it('cancels a pending call after confirmation; started calls have no Cancel', async () => {
        await mount();
        await snapshot({ waiting: [waiting('u1'), waiting('u2', { status: 'started' })] });
        expect(host.querySelector('[data-call="u2"] .btn')).toBeNull();
        await click(host.querySelector('[data-call="u1"] .btn'));
        expect(sent().some(m => m.action === 'crossCall.cancel')).toBe(false);
        await click([...host.querySelectorAll('dialog button')].find(b => b.textContent === 'Cancel call'));
        expect(sent().find(m => m.action === 'crossCall.cancel').params).toEqual({ uuid: 'u1' });
    });

    it('filters from the query (src/dst/method); counts show shown/total', async () => {
        runInAction(() => { sock.route.query = { src: 'lights', method: 'set' }; });
        await mount();
        await snapshot({ waiting: [waiting('w1')], recent: [done('r1'), done('r2', { source: 'door' }), done('r3', { method: 'getTemp' })] });
        expect(recentRows()).toEqual(['r1']);
        expect(host.querySelector('[aria-labelledby="calls-recent-h"] .cnt')!.textContent).toBe('1/3');
        expect(host.querySelector('[aria-labelledby="calls-waiting-h"] .cnt')!.textContent).toBe('0/1');
    });

    it('filter changes go to the route; swap exchanges source and target', async () => {
        runInAction(() => { sock.route.query = { src: 'lights' }; });
        await mount();
        await snapshot({});
        await click(button('Swap source and target'));
        expect(sock.route.navigate).toHaveBeenLastCalledWith('/calls', { dst: 'lights' }, { replace: true });
    });

    it('outcome chips narrow Recent to failures', async () => {
        await mount();
        await snapshot({ recent: [done('r1'), done('r2', { outcome: 'threw', result: 'Error: no', madeAt: 2000 }), done('r3', { outcome: 'timed_out', madeAt: 3000 })] });
        expect(recentRows()).toEqual(['r3', 'r2', 'r1']);
        await click(button('Failed'));
        expect(recentRows()).toEqual(['r3', 'r2']);
    });

    it('shows a selected call: route, times, args, error, log links', async () => {
        await mount();
        await snapshot({ recent: [done('r1', { outcome: 'rejected', result: 'Error: busy' })] });
        expect(host.textContent).toContain('Select a call to see its arguments and result.');
        await click(host.querySelector('[data-call="r1"] .calls-lpick'));
        const pane = host.querySelector('.calls-detail')!;
        expect(pane.querySelector('h2')!.textContent).toBe('lights → hvac.setMode()');
        expect(pane.textContent).toContain('rejected');
        expect(pane.textContent).toContain('+4 ms');
        expect(pane.textContent).toContain('["eco"]');
        expect(pane.textContent).toContain('Error: busy');
        expect([...pane.querySelectorAll('a')].map(a => a.getAttribute('href'))).toEqual(['#/apps/lights/logs?focus=at%3A1000', '#/apps/hvac/logs?focus=at%3A1000']);
    });

    it('mutes hide calls from Recent, show as chips, and persist in this browser', async () => {
        await mount();
        await snapshot({ recent: [done('r1'), done('r2', { method: 'other', madeAt: 2000 })] });
        await click(host.querySelector('[data-call="r1"] .calls-lpick'));
        await click(button('Mute hvac.setMode()'));
        expect(recentRows()).toEqual(['r2']);
        expect(host.querySelector('.calls-muted')!.textContent).toContain('hvac.setMode()');
        expect(JSON.parse(saved.get('td-call-mutes')!)).toEqual(['hvac.setMode']);
        await click(button('Unmute hvac.setMode()'));
        expect(recentRows()).toEqual(['r2', 'r1']);
    });

    it('Capture subscribes with the filters and mutes, and adds what it streams', async () => {
        runInAction(() => { sock.route.query = { dst: 'hvac' }; });
        saved.set('td-call-mutes', JSON.stringify(['sensors']));
        await mount();
        await snapshot({ recent: [done('r1')] });
        await click(button('Capture'));
        const sub = subOf('crossCallCapture');
        expect(sub.params).toEqual({ target: 'hvac', exclude: ['sensors'] });
        await serverSend({ type: 'snapshot', id: sub.id, data: { calls: [] } });
        await serverSend({ type: 'delta', id: sub.id, data: { calls: [done('c1', { madeAt: 2000 })] } });
        expect(recentRows()).toEqual(['c1', 'r1']);
        expect(host.textContent).toContain('Capturing in this browser, 1 call');
        await click(button('Stop capture'));
        expect(sent().some(m => m.type === 'unsubscribe' && m.id === sub.id)).toBe(true);
        expect(recentRows()).toEqual(['c1', 'r1']);
    });

    it('Clear hides what is listed until Show cleared calls', async () => {
        await mount();
        await snapshot({ recent: [done('r1')] });
        await click(button('Clear'));
        expect(recentRows()).toEqual([]);
        expect(host.textContent).toContain('Cleared');
        await click(button('Show cleared calls'));
        expect(recentRows()).toEqual(['r1']);
    });
});
