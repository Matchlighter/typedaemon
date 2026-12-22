// @vitest-environment happy-dom
import type { CrossCallRow, ServerMessage, SystemSnapshot } from '@protocol';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeSocket } from '../test/fake_socket';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const sock = vi.hoisted(() => ({ current: null as any, connection: null as any, system: null as any }));
vi.mock('../app', () => ({ app: { get connection() { return sock.connection }, get system() { return sock.system } } }));

const copyText = vi.hoisted(() => vi.fn(async (_t: string) => { }));
vi.mock('../components/clipboard', () => ({ copyText }));

const info = (over: Partial<SystemSnapshot> = {}): SystemSnapshot =>
    ({ version: 'v1', nodeVersion: '22.11.0', startedAt: Date.now(), now: Date.now(), state: 'running', crossCalls: [], ...over });
const call = (uuid: string, over: Partial<CrossCallRow> = {}): CrossCallRow =>
    ({ uuid, source: 'lights', target: 'door', method: 'open', status: 'pending', targetState: 'started', since: Date.now() - 60_000, ...over });

let host: HTMLElement, root: Root;
const serverSend = (m: ServerMessage) => act(() => { sock.current.onmessage({ data: JSON.stringify(m) }) });
const text = () => host.textContent!;
const subId = () => sock.current.sent.find((m: any) => m.topic === 'system').id;
const snapshotInfo = (s: SystemSnapshot) => serverSend({ type: 'snapshot', id: subId(), data: s });

beforeEach(async () => {
    const { ConnectionStore } = await import('../stores/connection_store');
    sock.connection = new ConnectionStore({
        url: 'ws://x/ws',
        createSocket: () => (sock.current = new FakeSocket()),
    });
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
    const { TopicStore } = await import('../stores/topic_store');
    sock.system = new TopicStore(sock.connection, 'system');
    sock.system.activate();
    const { System } = await import('./System');
    await act(async () => { root.render(<System />) });
    act(() => sock.current.open());
});
afterEach(() => { act(() => root.unmount()); host.remove(); copyText.mockClear() });

describe('System view', () => {
    it('uses the app-wide system subscription only (shared stores moved to Storage), syncing first', () => {
        expect(sock.current.sent.map((m: any) => [m.topic, m.params])).toEqual([['system', undefined]]);
        expect(text()).toContain('Syncing');
    });

    it('shows the resolved config as a read-only card', async () => {
        await snapshotInfo(info({ resolvedConfig: { timezone: 'America/Denver', apps: ['lights'] } }));
        expect(text()).toContain('Resolved system config');
        expect(text()).toContain('America/Denver');
    });

    it('shows version, uptime, state, config path and location', async () => {
        await snapshotInfo(info({ version: 'v1.2.3', startedAt: Date.now() - 3_600_000, configPath: '/cfg/typedaemon.yaml', location: { timezone: 'Europe/Paris', latitude: 48.85, longitude: 2.35 } }));
        const t = text();
        expect(t).toContain('v1.2.3');
        expect(t).toContain('Hypervisor');
        expect(t).toContain('node 22.11');
        expect(t).toContain('1h 0m');
        expect(t).toContain('running');
        expect(t).toContain('/cfg/typedaemon.yaml');
        expect(t).toContain('Europe/Paris');
        expect(t).toContain('48.85');
    });

    it('copies the config path', async () => {
        await snapshotInfo(info({ configPath: '/cfg/typedaemon.yaml' }));
        const btn = [...host.querySelectorAll('button')].find(b => b.textContent === 'Copy path')!;
        await act(async () => { btn.click() });
        expect(copyText).toHaveBeenCalledWith('/cfg/typedaemon.yaml');
        expect(btn.textContent).toBe('Copied');
    });

    it('says when there are no calls, and shows no shared storage', async () => {
        await snapshotInfo(info());
        expect(text()).toContain('No pending cross-app calls');
        expect(text()).not.toContain('Shared storage');
    });

    it('lists calls source → target, method, status, age, timeout', async () => {
        await snapshotInfo(info({ crossCalls: [call('u1', { timeoutAt: Date.now() + 5 * 60_000 })] }));
        const r = host.querySelector('[data-call="u1"]') as HTMLElement;
        expect(r.textContent).toContain('lights');
        expect(r.textContent).toContain('door');
        expect(r.textContent).toContain('open');
        expect(r.textContent).toContain('pending');
        expect(r.textContent).toContain('1 min ago');
        expect(r.textContent).toContain('in 4m');
        expect(r.hasAttribute('data-stuck')).toBe(false);
    });

    it('highlights a pending call stuck on a dead target, linking to it', async () => {
        await snapshotInfo(info({ crossCalls: [call('u1', { targetState: 'dead' }), call('u2')] }));
        const stuck = host.querySelector('[data-call="u1"]') as HTMLElement;
        expect(stuck.hasAttribute('data-stuck')).toBe(true);
        expect(stuck.textContent).toContain('Target door is dead');
        expect(stuck.querySelector('a[href="#/apps/door"]')).toBeTruthy();
        expect(host.querySelector('[data-call="u2"]')!.hasAttribute('data-stuck')).toBe(false);
    });

    it('shows count, args and a status badge per call', async () => {
        await snapshotInfo(info({ crossCalls: [call('u1', { args: '"Scene: evening"' }), call('u2', { status: 'returning' })] }));
        expect(host.querySelector('[aria-label="Cross-app calls"] .cnt')!.textContent).toBe('2');
        expect(host.querySelector('[data-call="u1"]')!.textContent).toContain('lights→door.open("Scene: evening")');
        expect(host.querySelector('[data-call="u2"] td:nth-child(2)')!.textContent).toContain('returning');
    });

    it('cancels a pending call after confirmation; other statuses have no Cancel', async () => {
        await snapshotInfo(info({ crossCalls: [call('u1'), call('u2', { status: 'started' })] }));
        expect(host.querySelector('[data-call="u2"] button')).toBeNull();
        await act(async () => { (host.querySelector('[data-call="u1"] button') as HTMLElement).click() });
        expect(sock.current.sent.some((m: any) => m.action === 'crossCall.cancel')).toBe(false);
        await act(async () => { ([...host.querySelectorAll('dialog button')].find(b => b.textContent === 'Cancel call') as HTMLElement).click() });
        expect(sock.current.sent.find((m: any) => m.action === 'crossCall.cancel').params).toEqual({ uuid: 'u1' });
    });

    it('updates live with the next snapshot', async () => {
        await snapshotInfo(info({ crossCalls: [call('u1')] }));
        await serverSend({ type: 'delta', id: subId(), data: info({ state: 'shutting_down', crossCalls: [] }) });
        expect(host.querySelector('[data-call="u1"]')).toBeNull();
        expect(text()).toContain('shutting down');
    });
});
