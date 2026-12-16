import * as fs from 'fs';
import * as path from 'path';

import { useRealHypervisor } from '../../test/helpers/real_hypervisor';
import type { PluginInstance } from './plugin_instance';

/** Files with an open `watchFile` watcher */
const liveWatchers = new Map<object, string>();
vi.mock('../common/util', async (importOriginal) => {
    const util = await importOriginal<typeof import('../common/util')>();
    return {
        ...util,
        watchFile: (file: string, ...rest: any[]) => {
            const watcher = (util.watchFile as any)(file, ...rest);
            liveWatchers.set(watcher, file);
            const close = watcher.close.bind(watcher);
            watcher.close = () => { liveWatchers.delete(watcher); return close() };
            return watcher;
        },
    };
});

// Plugin files avoid TypeDaemon imports: under vitest the daemon isn't in Node's module cache (see plugins/external.node.test.ts)
const pluginSource = (version: string) => `
    import { label } from "./label";
    class Echo {
        constructor(readonly instance: any) { }
        async initialize() { (globalThis as any).__echo = { version: ${JSON.stringify(version)}, label, word: this.instance.options.word } }
        async shutdown() { }
    }
    export default { load: () => Echo };
`;

function plugins(t: ReturnType<typeof useRealHypervisor>, entries: Record<string, any>) {
    t.writeApp('a', `export default class A { }`);
    fs.writeFileSync(path.join(t.wd, 'typedaemon_config.json'), JSON.stringify({
        apps: { a: { source: 'a.ts' } },
        plugins: { http: { type: 'http', port: 0 }, ...entries },
    }));
}

function writePlugin(t: ReturnType<typeof useRealHypervisor>, files: Record<string, string>) {
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(t.wd, name)), { recursive: true });
        fs.writeFileSync(path.join(t.wd, name), content);
    }
}

/** Resolves once plugin `id` has a live instance in `state` (other than `except`) */
function pluginInState(t: ReturnType<typeof useRealHypervisor>, id: string, state: string, except?: PluginInstance) {
    return new Promise<PluginInstance>(resolve => {
        const check = () => {
            const inst = t.hv.getPlugin(id);
            if (inst && inst !== except && inst.state === state) { t.hv.off('plugin_lifecycle', check); resolve(inst); return true }
        };
        if (!check()) t.hv.on('plugin_lifecycle', check);
    });
}

afterEach(() => { delete (globalThis as any).__echo });

describe('a plugin loaded from a local file (`source`)', () => {
    const t = useRealHypervisor();

    it('starts with its options, without a `type`', async () => {
        writePlugin(t, { 'plugins/echo.ts': pluginSource('v1'), 'plugins/label.ts': `export const label = "L";` });
        plugins(t, { echo: { source: './plugins/echo.ts', word: 'hello' } });
        await t.hv.start();
        await pluginInState(t, 'echo', 'started');
        expect((globalThis as any).__echo).toEqual({ version: 'v1', label: 'L', word: 'hello' });
    });

    it('a built-in type with `source` is an error (not silently the built-in)', async () => {
        plugins(t, { web: { type: 'http', port: 0, source: './my_http.ts' } });
        const log = vi.spyOn((t.hv as any).pluginInstances, 'logMessage');
        await t.hv.start();
        expect(t.hv.getPlugin('web')!.state).toBe('dead');
        const errors = log.mock.calls.filter(c => c[0] === 'error').map(c => c.slice(1).join(' ')).join('\n');
        expect(errors).toContain('"http" is a built-in plugin type; it can\'t be loaded from `source`');
    });

    it('a missing source file leaves the plugin dead with a clear error, others unaffected', async () => {
        plugins(t, { echo: { source: './plugins/missing.ts' } });
        const log = vi.spyOn((t.hv as any).pluginInstances, 'logMessage');
        await t.hv.start();
        await t.inState('a', 'started');
        expect(t.hv.getPlugin('echo')!.state).toBe('dead');
        expect(t.hv.getPlugin('http')!.state).toBe('started');
        const errors = log.mock.calls.filter(c => c[0] === 'error').map(c => c.slice(1).join(' ')).join('\n');
        expect(errors).toContain('Plugin source "./plugins/missing.ts" not found');
    });
});

describe('a plugin loaded from a local file, with source watching', () => {
    const t = useRealHypervisor({ watching: true });

    it('is off by default (even with `daemon.watch.app_source`)', async () => {
        writePlugin(t, { 'plugins/echo.ts': pluginSource('v1'), 'plugins/label.ts': `export const label = "L";` });
        plugins(t, { echo: { source: './plugins/echo.ts' } });
        await t.hv.start();
        await pluginInState(t, 'echo', 'started');
        expect(t.hv.getPlugin('echo')!.options.watch).toMatchObject({ source: false });
        expect([...liveWatchers.values()].filter(f => f.includes(`${path.sep}plugins${path.sep}`))).toEqual([]);
    });

    it('restarts with the new code when its source (or a local import) changes', async () => {
        writePlugin(t, { 'plugins/echo.ts': pluginSource('v1'), 'plugins/label.ts': `export const label = "L";` });
        plugins(t, { echo: { source: './plugins/echo.ts', watch: { source: true } } });
        await t.hv.start();
        const first = await pluginInState(t, 'echo', 'started');

        writePlugin(t, { 'plugins/label.ts': `export const label = "L2";` });
        await pluginInState(t, 'echo', 'started', first);
        expect((globalThis as any).__echo).toMatchObject({ version: 'v1', label: 'L2' });
    }, 15000);

    it('a broken source restarts once fixed', async () => {
        writePlugin(t, { 'plugins/echo.ts': `export default {` });
        plugins(t, { echo: { source: './plugins/echo.ts', watch: { source: true } } });
        await t.hv.start();
        const dead = await pluginInState(t, 'echo', 'dead');

        writePlugin(t, { 'plugins/echo.ts': pluginSource('fixed'), 'plugins/label.ts': `export const label = "L";` });
        await pluginInState(t, 'echo', 'started', dead);
        expect((globalThis as any).__echo).toMatchObject({ version: 'fixed' });
    }, 15000);
});

describe('plugin source watchers', () => {
    const t = useRealHypervisor({ watching: true });

    it('one live watcher per source file across failed starts and restarts', async () => {
        const live = () => [...liveWatchers.values()].filter(f => f.includes(`${path.sep}plugins${path.sep}`)).sort();

        writePlugin(t, { 'plugins/echo.ts': `export default {` });
        plugins(t, { echo: { source: './plugins/echo.ts', watch: { source: true } } });
        await t.hv.start();
        let prev = await pluginInState(t, 'echo', 'dead');
        expect(live()).toHaveLength(1);

        writePlugin(t, { 'plugins/echo.ts': `export default {{` });
        prev = await pluginInState(t, 'echo', 'dead', prev);
        expect(live()).toHaveLength(1);

        writePlugin(t, { 'plugins/echo.ts': pluginSource('fixed'), 'plugins/label.ts': `export const label = "L";` });
        await pluginInState(t, 'echo', 'started', prev);
        expect(live()).toEqual([path.join(t.wd, 'plugins/echo.ts'), path.join(t.wd, 'plugins/label.ts')]);
    }, 20000);
});
