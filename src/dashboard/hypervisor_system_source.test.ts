import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

vi.mock('../hypervisor/logging', () => ({ logMessage: vi.fn() }));

import { hypervisorSystemSource, type SystemHost } from './hypervisor_system_source';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-dash-sysinfo-')) });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function setup(over: { calls?: any[]; apps?: { id: string; state: string }[]; state?: string; config?: any; plugins?: any[] } = {}) {
    const events = new EventEmitter();
    const callChange = new EventEmitter();
    const cancelled: string[] = [];
    const host = {
        state: over.state ?? 'running',
        configFile: '/etc/td/typedaemon.yaml',
        working_directory: dir,
        currentConfig: over.config ?? { location: { timezone: 'Europe/Paris' } },
        crossCallStore: {
            cancelCall: (uuid: string) => cancelled.push(uuid),
            listCalls: () => over.calls ?? [],
            onChange: (cb: () => void) => { callChange.on('c', cb); return () => callChange.off('c', cb) },
        },
        listApplications: () => over.apps ?? [],
        listPlugins: () => over.plugins ?? [],
        on: (e: string, cb: any) => events.on(e, cb),
        off: (e: string, cb: any) => events.off(e, cb),
    } as unknown as SystemHost;
    return { host, source: hypervisorSystemSource(host), events, callChange, cancelled };
}

describe('hypervisorSystemSource', () => {
    it('reports state, config path and location', async () => {
        const { source } = setup({ config: { location: { timezone: 'Europe/Paris', latitude: 1 } } });
        expect(await source.get()).toMatchObject({ state: 'running', configPath: '/etc/td/typedaemon.yaml', location: { timezone: 'Europe/Paris', latitude: 1 } });
    });

    it('reports the resolved config with plugins/apps as ids and secrets hidden', async () => {
        const { source } = setup({ config: { location: { timezone: 'UTC' }, dashboard: { token: 'hunter2' }, plugins: { mqtt: { password: 'x' } }, apps: { lights: {}, hvac: {} } } });
        const { resolvedConfig } = await source.get();
        expect(resolvedConfig).toMatchObject({ location: { timezone: 'UTC' }, plugins: ['mqtt'], apps: ['lights', 'hvac'] });
        expect(JSON.stringify(resolvedConfig)).not.toContain('hunter2');
    });

    it('maps calls to rows with the target app state; unknown target has none', async () => {
        const { source } = setup({
            apps: [{ id: 'b', state: 'dead' }, { id: 'a', state: 'started' }],
            calls: [
                { uuid: 'u1', source_app: 'a', target_app: 'b', method: 'ping', status: 'pending', created_at: 5, start_by: 99, parameters: ['hi', { n: 1 }] },
                { uuid: 'u2', source_app: 'a', target_app: 'gone', method: 'x', status: 'started' },
            ],
        });
        expect((await source.get()).crossCalls).toEqual([
            { uuid: 'u1', source: 'a', target: 'b', method: 'ping', status: 'pending', since: 5, timeoutAt: 99, targetState: 'dead', args: '"hi", {"n":1}' },
            { uuid: 'u2', source: 'a', target: 'gone', method: 'x', status: 'started' },
        ]);
    });

    it('cancelCall delegates to the call store', () => {
        const { source, cancelled } = setup();
        source.cancelCall('u1');
        expect(cancelled).toEqual(['u1']);
    });

    it('onChange fires for call changes and app lifecycle; disposer detaches all', async () => {
        const { source, events, callChange } = setup();
        const cb = vi.fn();
        const off = source.onChange(cb);
        callChange.emit('c');
        events.emit('app_lifecycle');
        expect(cb).toHaveBeenCalledTimes(2);
        off();
        callChange.emit('c');
        events.emit('app_lifecycle');
        expect(cb).toHaveBeenCalledTimes(2);
    });

    it('carries the HA base URL; a connection change of a plugin is a change', async () => {
        const connectionEvents = new EventEmitter();
        const instance = { haBaseUrl: undefined as string | undefined, connectionEvents };
        const { source } = setup({ plugins: [{ options: { type: 'home_assistant' }, instance }] });
        expect(await source.get()).not.toHaveProperty('haBaseUrl');
        const cb = vi.fn();
        const off = source.onChange(cb);
        instance.haBaseUrl = 'https://ha.example.com';
        connectionEvents.emit('change');
        expect(cb).toHaveBeenCalledTimes(1);
        expect(await source.get()).toMatchObject({ haBaseUrl: 'https://ha.example.com' });
        off();
        connectionEvents.emit('change');
        expect(cb).toHaveBeenCalledTimes(1);
    });

});
