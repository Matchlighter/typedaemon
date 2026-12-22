import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

vi.mock('./logging', () => ({ createDomainLogger: () => ({ logMessage() { }, close() { } }), NUMERIC_LOG_LEVELS: {} }));
vi.mock('./sentry', () => ({ captureExceptionWithSourceMaps: vi.fn() }));
vi.mock('./vm', () => ({ createApplicationVM: vi.fn(), determineModuleContext: vi.fn() }));

import { Hypervisor } from './hypervisor';

function setup(cleared: string[]) {
    const wd = fs.mkdtempSync(path.join(os.tmpdir(), 'td-reload-'));
    fs.mkdirSync(path.join(wd, 'apps'));
    fs.writeFileSync(path.join(wd, 'apps/a.ts'), '');
    const file = path.join(wd, 'config.json');
    fs.writeFileSync(file, JSON.stringify({ apps: { a: { source: 'apps/a.ts' } } }));
    const h = new Hypervisor({ working_directory: wd, no_watching: true }) as any;
    h.appInstances = { clearOverrides: vi.fn(() => cleared), sync: vi.fn() };
    return { h, file };
}

describe('Hypervisor config reload and stop overrides', () => {
    it('clears overrides only for apps whose config entry changed, without an extra sync', async () => {
        const { h, file } = setup(['a']);
        await h.readAndWatchConfig(file);
        h.appInstances.clearOverrides.mockClear();
        fs.writeFileSync(file, JSON.stringify({ apps: { a: { source: 'apps/a.ts', config: { x: 1 } }, b: { source: 'apps/a.ts' } } }));
        await h.readAndWatchConfig(file);
        expect(h.appInstances.clearOverrides).toHaveBeenCalledWith(expect.arrayContaining(['a', 'b']));
        expect(h.appInstances.sync).not.toHaveBeenCalled();
    });

    it('keeps overrides on an unrelated reload', async () => {
        const { h, file } = setup([]);
        await h.readAndWatchConfig(file);
        h.appInstances.clearOverrides.mockClear();
        fs.writeFileSync(file, JSON.stringify({ apps: { a: { source: 'apps/a.ts' } }, location: { timezone: 'UTC' } }));
        await h.readAndWatchConfig(file);
        expect(h.appInstances.clearOverrides).toHaveBeenCalledWith([]);
    });

    it('clears the override of a removed app', async () => {
        const { h, file } = setup([]);
        await h.readAndWatchConfig(file);
        h.appInstances.clearOverrides.mockClear();
        fs.writeFileSync(file, JSON.stringify({ apps: {} }));
        await h.readAndWatchConfig(file);
        expect(h.appInstances.clearOverrides).toHaveBeenCalledWith(['a']);
    });
});

describe('Hypervisor config introspection', () => {
    it('exposes the config file path and each app\'s raw (pre-defaults) config', async () => {
        const { h, file } = setup([]);
        await h.readAndWatchConfig(file);
        expect(h.configFile).toBe(file);
        expect(h.rawAppConfig('a')).toEqual({ source: 'apps/a.ts' });
        expect(h.rawAppConfig('nope')).toBeUndefined();
    });

    it('refreshes the raw config on reload', async () => {
        const { h, file } = setup([]);
        await h.readAndWatchConfig(file);
        fs.writeFileSync(file, JSON.stringify({ apps: { a: { source: 'apps/a.ts', config: { x: 1 } } } }));
        await h.readAndWatchConfig(file);
        expect(h.rawAppConfig('a')).toEqual({ source: 'apps/a.ts', config: { x: 1 } });
    });
});

describe('Hypervisor config watching', () => {
    async function waitFor(cond: () => boolean, timeout = 5000) {
        const start = Date.now();
        while (!cond()) {
            if (Date.now() - start > timeout) throw new Error('Timed out');
            await new Promise(r => setTimeout(r, 50));
        }
    }

    it('reloads when a file the config imports changes, including one newly imported by a failed load', async () => {
        const wd = fs.mkdtempSync(path.join(os.tmpdir(), 'td-watch-'));
        const file = path.join(wd, 'typedaemon_config.ts');
        fs.writeFileSync(file, `import { apps } from "./apps"; export default { apps };`);
        fs.writeFileSync(path.join(wd, 'apps.ts'), `export const apps = {};`);
        const h = new Hypervisor({ working_directory: wd }) as any;
        h.appInstances = { clearOverrides: vi.fn(() => []), sync: vi.fn() };
        const logMessage = vi.spyOn(h, 'logMessage');
        try {
            await h.readAndWatchConfig(file);
            const timezone = () => h.currentConfig.location?.timezone;

            fs.writeFileSync(path.join(wd, 'apps.ts'), `export const apps = {}; export const tz = "UTC";`);
            fs.writeFileSync(file, `import { apps, tz } from "./apps"; export default { apps, location: { timezone: tz } };`);
            await waitFor(() => timezone() == "UTC");

            fs.writeFileSync(path.join(wd, 'apps.ts'), `export const apps = {}; export const tz = "EST";`);
            await waitFor(() => timezone() == "EST");

            // Import a new, broken file; fixing it alone must reload
            fs.writeFileSync(path.join(wd, 'zone.ts'), `export const tz = `);
            fs.writeFileSync(file, `import { tz } from "./zone"; export default { apps: {}, location: { timezone: tz } };`);
            await waitFor(() => logMessage.mock.calls.some(([level]) => level == "error"));
            fs.writeFileSync(path.join(wd, 'zone.ts'), `export const tz = "PST";`);
            await waitFor(() => timezone() == "PST");
        } finally {
            await h.cleanupTasks.cleanup();
        }
    });
});

describe('Hypervisor dashboard config', () => {
    it('applies a changed dashboard token without a restart', async () => {
        const { h, file } = setup([]);
        fs.writeFileSync(file, JSON.stringify({ apps: {}, dashboard: { port: 0, token: 'old' } }));
        await h.readAndWatchConfig(file);
        await h.startDashboard();
        const status = async (token: string) => (await fetch(`http://127.0.0.1:${h.dashboardListener.port}/`, { headers: { authorization: `Bearer ${token}` } })).status;
        try {
            expect(await status('old')).not.toBe(403);

            fs.writeFileSync(file, JSON.stringify({ apps: {}, dashboard: { port: 0, token: 'new' } }));
            await h.reloadConfig();
            await h.dashboardRestart;
            expect(await status('new')).not.toBe(403);
            expect(await status('old')).toBe(403);
        } finally {
            await h.dashboardListener?.dispose();
        }
    });
});

describe('Hypervisor dashboard config: cross_call_history', () => {
    it('applies at once, without restarting the dashboard listener', async () => {
        const { h, file } = setup([]);
        fs.writeFileSync(file, JSON.stringify({ apps: {}, dashboard: { port: 0 } }));
        await h.readAndWatchConfig(file);
        await h.startDashboard();
        const listener = h.dashboardListener;
        try {
            fs.writeFileSync(file, JSON.stringify({ apps: {}, dashboard: { port: 0, cross_call_history: { length: 5 } } }));
            await h.reloadConfig();
            await h.dashboardRestart;
            expect(h.dashboardListener).toBe(listener);
            expect(h.currentConfig.dashboard.cross_call_history).toEqual({ length: 5 });
        } finally {
            await h.dashboardListener?.dispose();
        }
    });
});

describe('Hypervisor app config normalization', () => {
    const daemonCfg = (script_wait_timeout?: number) => ({ daemon: { watch: {}, script_wait_timeout }, logging: {} });

    it('script_wait_timeout defaults from daemon.script_wait_timeout, and an app entry overrides it', async () => {
        const { h } = setup([]);
        expect((await h.normalizeAppConfig(daemonCfg(45), 'a', { source: 'apps/a.ts' })).script_wait_timeout).toBe(45);
        expect((await h.normalizeAppConfig(daemonCfg(45), 'a', { source: 'apps/a.ts', script_wait_timeout: 5 })).script_wait_timeout).toBe(5);
    });

    it('daemon.script_wait_timeout defaults to 30', async () => {
        const { h, file } = setup([]);
        await h.readAndWatchConfig(file);
        expect(h.currentConfig.daemon.script_wait_timeout).toBe(30);
    });
});
