import { useRealHypervisor } from '../../test/helpers/real_hypervisor';

describe('a plugin with an unknown or missing type', () => {
    const t = useRealHypervisor();

    const bootWith = async (plugins: Record<string, any>) => {
        t.writeApp('a', `export default class A { }`);
        require('fs').writeFileSync(require('path').join(t.wd, 'typedaemon_config.json'), JSON.stringify({
            apps: { a: { source: 'a.ts' } },
            plugins: { http: { type: 'http', port: 0 }, ...plugins },
        }));
        const log = vi.spyOn((t.hv as any).pluginInstances, 'logMessage');
        const errors = () => log.mock.calls.filter(c => c[0] === 'error').map(c => c.slice(1).join(' '));
        await t.hv.start();
        return { errors };
    };

    it.each([
        ['unknown', { type: 'nope' }, 'No such plugin type "nope" (plugin id "bad")'],
        ['missing', {}, 'Plugin entry has no `type` or `source` (plugin id "bad")'],
    ])('%s type: logs type + plugin id, plugin is dead, others unaffected', async (_n, cfg, message) => {
        const { errors } = await bootWith({ bad: cfg });
        await t.inState('a', 'started');

        const bad = t.hv.getPlugin('bad')!;
        expect(bad.state).toBe('dead');
        expect(t.hv.getPlugin('http')!.state).toBe('started');
        expect(errors().join('\n')).toContain(message);
    });
});
