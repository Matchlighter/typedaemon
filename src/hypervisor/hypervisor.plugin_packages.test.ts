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

    it('a type that is neither built in nor installed says so', async () => {
        writeConfig({ plugins: { c: { type: 'td-plugin-c' } } });
        const log = vi.spyOn((t.hv as any).pluginInstances, 'logMessage');
        await t.hv.start();
        expect(t.hv.getPlugin('c')!.state).toBe('dead');
        const errors = log.mock.calls.filter(c => c[0] === 'error').map(c => c.slice(1).join(' ')).join('\n');
        expect(errors).toContain(`No such plugin type "td-plugin-c" (plugin id "c"): no package "td-plugin-c" is installed in ${path.join(t.wd, 'node_modules')} (add it to \`dependencies\`)`);
    });
});
