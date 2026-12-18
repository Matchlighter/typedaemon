import * as fs from 'fs';
import * as path from 'path';

import { useRealHypervisor } from '../../test/helpers/real_hypervisor';
import { installConfigDependencies } from './packages';

/** What a "yarn install" of `name` leaves behind: a plugin package (no TD imports: see external.node.test.ts) */
function fakeInstall(wd: string, name: string) {
    const dir = path.join(wd, 'node_modules', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', main: 'index.js' }));
    fs.writeFileSync(path.join(dir, 'index.js'), `module.exports = { load: () => class { initialize() { } shutdown() { } } };`);
}

describe('plugin types from config `dependencies`', () => {
    const t = useRealHypervisor();
    const install = vi.mocked(installConfigDependencies);

    const writeConfig = (cfg: object) => fs.writeFileSync(path.join(t.wd, 'typedaemon_config.json'), JSON.stringify({ apps: {}, ...cfg }));

    /** Installs take a while, and leave the configured packages in node_modules */
    beforeEach(() => install.mockImplementation(async (wd, deps) => {
        await new Promise(r => setTimeout(r, 50));
        for (const name of Object.keys(deps ?? {})) fakeInstall(wd, name);
    }));
    afterEach(() => install.mockReset());

    it('are installed before plugins start', async () => {
        writeConfig({ dependencies: { 'td-plugin-a': '1.0.0' }, plugins: { a: { type: 'td-plugin-a' } } });
        await t.hv.start();
        expect(t.hv.getPlugin('a')!.state).toBe('started');
        expect(t.hv.hostedModules).toContain('td-plugin-a');
    });

    it('a plugin package stops being hosted once no plugin uses it', async () => {
        writeConfig({ dependencies: { 'td-plugin-a': '1.0.0' }, plugins: { a: { type: 'td-plugin-a' } } });
        await t.hv.start();
        expect(t.hv.hostedModules).toContain('td-plugin-a');

        writeConfig({ dependencies: { 'td-plugin-a': '1.0.0' }, plugins: {} });
        await t.hv.reloadConfig();
        await vi.waitFor(() => expect(t.hv.getPlugin('a')).toBeUndefined());
        expect(t.hv.hostedModules).not.toContain('td-plugin-a');
    });

    describe('the package\'s module cache', () => {
        /** A plugin package whose instances record the version of the code they ran */
        const writeVersion = (version: string) => fs.writeFileSync(path.join(t.wd, 'node_modules', 'td-plugin-v', 'index.js'),
            `module.exports = { load: () => class { initialize() { (globalThis.__versions ??= []).push(${JSON.stringify(version)}) } shutdown() { } } };`);
        const versions = () => (globalThis as any).__versions;
        afterEach(() => { delete (globalThis as any).__versions });
        const deps = { dependencies: { 'td-plugin-v': '1.0.0' } };

        it('is released once no plugin uses the package, so re-adding one loads it afresh', async () => {
            writeConfig({ ...deps, plugins: {} });
            await t.hv.start();
            writeVersion('1');
            writeConfig({ ...deps, plugins: { v: { type: 'td-plugin-v' } } });
            await t.hv.reloadConfig();
            await vi.waitFor(() => expect(t.hv.getPlugin('v')?.state).toBe('started'));

            writeConfig({ ...deps, plugins: {} });
            await t.hv.reloadConfig();
            await vi.waitFor(() => expect(t.hv.getPlugin('v')).toBeUndefined());

            writeVersion('2');
            writeConfig({ ...deps, plugins: { v: { type: 'td-plugin-v' } } });
            await t.hv.reloadConfig();
            await vi.waitFor(() => expect(t.hv.getPlugin('v')?.state).toBe('started'));
            expect(versions()).toEqual(['1', '2']);
        });

        it('is kept while another plugin still uses the package', async () => {
            writeConfig({ ...deps, plugins: {} });
            await t.hv.start();
            writeVersion('1');
            writeConfig({ ...deps, plugins: { v1: { type: 'td-plugin-v' }, v2: { type: 'td-plugin-v' } } });
            await t.hv.reloadConfig();
            await vi.waitFor(() => expect(t.hv.getPlugin('v2')?.state).toBe('started'));

            writeVersion('2');
            writeConfig({ ...deps, plugins: { v2: { type: 'td-plugin-v' } } });
            await t.hv.reloadConfig();
            await vi.waitFor(() => expect(t.hv.getPlugin('v1')).toBeUndefined());
            writeConfig({ ...deps, plugins: { v2: { type: 'td-plugin-v' }, v3: { type: 'td-plugin-v' } } });
            await t.hv.reloadConfig();
            await vi.waitFor(() => expect(t.hv.getPlugin('v3')?.state).toBe('started'));
            expect(versions()).toEqual(['1', '1', '1']);
        });
    });

    it('on reload, a new package and its plugin entry: installs first, then starts the plugin', async () => {
        writeConfig({ plugins: {} });
        await t.hv.start();

        writeConfig({ dependencies: { 'td-plugin-b': '1.0.0' }, plugins: { b: { type: 'td-plugin-b' } } });
        await t.hv.reloadConfig();
        await vi.waitFor(() => expect(t.hv.getPlugin('b')?.state).toBe('started'));
        // Both watchers (dependencies, plugins) asked; one install per distinct value
        expect(install.mock.calls.map(c => c[1])).toEqual([undefined, { 'td-plugin-b': '1.0.0' }]);
    });

    it('a failed install is retried on a later reload, even with the same `dependencies`', async () => {
        install.mockRejectedValueOnce(new Error('registry down'));
        writeConfig({ dependencies: { 'td-plugin-d': '1.0.0' }, plugins: { d: { type: 'td-plugin-d' } } });
        await t.hv.start();
        expect(t.hv.getPlugin('d')!.state).toBe('dead');

        // Another plugin entry (same `dependencies`): its start waits for the retried install
        writeConfig({ dependencies: { 'td-plugin-d': '1.0.0' }, plugins: { d2: { type: 'td-plugin-d' } } });
        await t.hv.reloadConfig();
        await vi.waitFor(() => expect(t.hv.getPlugin('d2')?.state).toBe('started'));
        expect(install).toHaveBeenCalledTimes(2);
    });

    describe('a plugin whose package failed', () => {
        /** A broken package's entry: throws when loaded, or from its plugin's `initialize()` */
        const BROKEN = {
            load: `throw new Error("broken")`,
            initialize: `module.exports = { load: () => class { initialize() { throw new Error("broken") } shutdown() { } } };`,
        };
        /**
         * Installs (re)write only packages whose version changed; `resolve` maps a spec to the version it installs (a
         * range may resolve to a newer one). `broken` versions fail where `failIn` says
         */
        const installing = (broken: Record<string, string>, { failIn = 'load' as keyof typeof BROKEN, resolve = (spec: string) => spec } = {}) => install.mockImplementation(async (wd, deps) => {
            for (const [name, spec] of Object.entries(deps ?? {})) {
                const version = resolve(spec);
                const manifest = path.join(wd, 'node_modules', name, 'package.json');
                if (fs.existsSync(manifest) && JSON.parse(fs.readFileSync(manifest, 'utf8')).version == version) continue;
                fakeInstall(wd, name);
                fs.writeFileSync(manifest, JSON.stringify({ name, version, main: 'index.js' }));
                if (broken[name] == version) fs.writeFileSync(path.join(wd, 'node_modules', name, 'index.js'), BROKEN[failIn]);
            }
        });
        const config = (versions: Record<string, string>) => ({ dependencies: versions, plugins: { e: { type: 'td-plugin-e' } } });

        it('starts once an install of a new version fixes it', async () => {
            installing({ 'td-plugin-e': '1.0.0' });
            writeConfig(config({ 'td-plugin-e': '1.0.0' }));
            await t.hv.start();
            expect(t.hv.getPlugin('e')!.state).toBe('dead');
            expect(t.hv.getPlugin('e')!.failedPackage).toBe('td-plugin-e');

            writeConfig(config({ 'td-plugin-e': '1.0.1' }));
            await t.hv.reloadConfig();
            await vi.waitFor(() => expect(t.hv.getPlugin('e')?.state).toBe('started'));
            expect(t.hv.getPlugin('e')!.failedPackage).toBeUndefined();
        });

        it('starts once an install of a new version fixes its failing initialize()', async () => {
            installing({ 'td-plugin-e': '1.0.0' }, { failIn: 'initialize' });
            writeConfig(config({ 'td-plugin-e': '1.0.0' }));
            await t.hv.start();
            expect(t.hv.getPlugin('e')!.state).toBe('dead');
            expect(t.hv.getPlugin('e')!.failedPackage).toBe('td-plugin-e');

            writeConfig(config({ 'td-plugin-e': '1.0.1' }));
            await t.hv.reloadConfig();
            await vi.waitFor(() => expect(t.hv.getPlugin('e')?.state).toBe('started'));
            expect(t.hv.getPlugin('e')!.startCause).toBe('dependency_change');
        });

        it('is retried when an install resolves its unchanged range to a new version', async () => {
            let latest = '1.0.0';
            installing({ 'td-plugin-e': '1.0.0' }, { resolve: spec => spec == '^1.0.0' ? latest : spec });
            writeConfig(config({ 'td-plugin-e': '^1.0.0', 'other': '1.0.0' }));
            await t.hv.start();
            expect(t.hv.getPlugin('e')!.state).toBe('dead');

            // Another package's change runs the install, which picks up the fixed release in the same range
            latest = '1.0.1';
            writeConfig(config({ 'td-plugin-e': '^1.0.0', 'other': '1.0.1' }));
            await t.hv.reloadConfig();
            await vi.waitFor(() => expect(t.hv.getPlugin('e')?.state).toBe('started'));
        });

        it('is not retried when the install changed other packages only', async () => {
            installing({ 'td-plugin-e': '1.0.0' });
            writeConfig(config({ 'td-plugin-e': '1.0.0', 'other': '1.0.0' }));
            await t.hv.start();
            const plugin = t.hv.getPlugin('e')!;
            expect(plugin.state).toBe('dead');
            const log = vi.spyOn(plugin, 'logMessage');

            writeConfig(config({ 'td-plugin-e': '1.0.0', 'other': '1.0.1' }));
            await t.hv.reloadConfig();
            await vi.waitFor(() => expect(install).toHaveBeenCalledTimes(2));
            await new Promise(r => setTimeout(r, 300));
            expect(log).not.toHaveBeenCalledWith('info', expect.stringContaining('Retrying'));
            expect(t.hv.getPlugin('e')).toBe(plugin);
            expect(plugin.state).toBe('dead');
        });

        it('is no longer blamed once the plugin fails elsewhere', async () => {
            installing({ 'td-plugin-e': '1.0.0' });
            writeConfig(config({ 'td-plugin-e': '1.0.0' }));
            await t.hv.start();
            expect(t.hv.getPlugin('e')!.failedPackage).toBe('td-plugin-e');

            // Uninstalled behind the daemon's back: the next start fails before any package code runs
            fs.rmSync(path.join(t.wd, 'node_modules', 'td-plugin-e'), { recursive: true });
            await (t.hv as any).pluginInstances.reinitializeInstance('e');
            await vi.waitFor(() => expect(t.hv.getPlugin('e')?.failedPackage).toBeUndefined());
            expect(t.hv.getPlugin('e')!.state).toBe('dead');
        });
    });

    it('a type that is neither built in nor installed says so', async () => {
        writeConfig({ plugins: { c: { type: 'td-plugin-c' } } });
        const log = vi.spyOn((t.hv as any).pluginInstances, 'logMessage');
        await t.hv.start();
        expect(t.hv.getPlugin('c')!.state).toBe('dead');
        const errors = log.mock.calls.filter(c => c[0] === 'error').map(c => c.slice(1).join(' ')).join('\n');
        expect(errors).toContain(`No such plugin type "td-plugin-c" (plugin id "c"): no package "td-plugin-c" is installed in ${path.join(t.wd, 'node_modules')} (add it to \`dependencies\`)`);
    });
});
