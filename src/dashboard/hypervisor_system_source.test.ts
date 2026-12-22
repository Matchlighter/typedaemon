import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

vi.mock('../hypervisor/logging', () => ({ logMessage: vi.fn() }));

import { hypervisorSystemSource, type SystemHost } from './hypervisor_system_source';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-dash-sysinfo-')) });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function setup(over: { apps?: { id: string; state: string }[]; state?: string; config?: any; plugins?: any[] } = {}) {
    const events = new EventEmitter();
    const host = {
        state: over.state ?? 'running',
        configFile: '/etc/td/typedaemon.yaml',
        working_directory: dir,
        currentConfig: over.config ?? { location: { timezone: 'Europe/Paris' } },
        listApplications: () => over.apps ?? [],
        listPlugins: () => over.plugins ?? [],
        on: (e: string, cb: any) => events.on(e, cb),
        off: (e: string, cb: any) => events.off(e, cb),
    } as unknown as SystemHost;
    return { host, source: hypervisorSystemSource(host), events };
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

    it('onChange fires for app lifecycle; disposer detaches', async () => {
        const { source, events } = setup();
        const cb = vi.fn();
        const off = source.onChange(cb);
        events.emit('app_lifecycle');
        expect(cb).toHaveBeenCalledTimes(1);
        off();
        events.emit('app_lifecycle');
        expect(cb).toHaveBeenCalledTimes(1);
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
