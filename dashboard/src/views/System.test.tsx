// @vitest-environment happy-dom
import type { ServerMessage, SystemSnapshot } from '@protocol';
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
    ({ version: 'v1', nodeVersion: '22.11.0', startedAt: Date.now(), now: Date.now(), state: 'running', ...over });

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

    it('shows neither cross-app calls nor shared storage (each has its own page)', async () => {
        await snapshotInfo(info());
        expect(text()).not.toContain('Cross-app calls');
        expect(text()).not.toContain('Shared storage');
    });

    it('updates live with the next snapshot', async () => {
        await snapshotInfo(info());
        await serverSend({ type: 'delta', id: subId(), data: info({ state: 'shutting_down' }) });
        expect(text()).toContain('shutting down');
    });
});
