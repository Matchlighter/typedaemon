import { useRealHypervisor } from '../../test/helpers/real_hypervisor';

describe('Hypervisor with real apps', () => {
    const t = useRealHypervisor();

    const gone = (id: string) => new Promise<void>(resolve => {
        const check = () => { if (!t.hv.getApplication(id)) { t.hv.off('app_lifecycle', check); resolve() } };
        check();
        t.hv.on('app_lifecycle', check);
    });

    beforeEach(() => {
        for (const n of ['a', 'b']) t.writeApp(n, `export default class ${n.toUpperCase()} { }`);
        t.writeConfig({ a: { source: 'a.ts' } });
    });

    it('start() resolves only once boot is done (apps registered)', async () => {
        await t.hv.start();
        expect(t.hv.getApplication('a')).toBeDefined();
        await t.inState('a', 'started');
    });

    it('start() does not wait for a slow app, and warns about it after 30s', async () => {
        t.writeApp('a', `export default class A { async initialize() { await new Promise(() => { }) } }`);
        vi.useFakeTimers({ toFake: ['setTimeout'] });
        try {
            const warn = vi.spyOn(t.hv, 'logMessage');
            await t.hv.start();
            await t.inState('a', 'starting');
            vi.advanceTimersByTime(29_999);
            expect(warn).not.toHaveBeenCalledWith('warn', expect.stringContaining('still starting'));
            vi.advanceTimersByTime(1);
            expect(warn).toHaveBeenCalledWith('warn', 'Apps still starting after 30s: a');
        } finally {
            vi.useRealTimers();
        }
        t.hv.shutdown = async () => { }; // the hung app would hold shutdown
    });

    it('start() rejects when boot fails', async () => {
        require('fs').writeFileSync(require('path').join(t.wd, 'typedaemon_config.json'), '{ not json');
        await expect(t.hv.start()).rejects.toThrow();
        t.hv.shutdown = async () => { }; // a Hypervisor that never booted cannot be shut down
    });

    it('a config reload starts added apps and shuts down removed ones', async () => {
        await t.hv.start();
        const a = await t.inState('a', 'started');

        t.writeConfig({ b: { source: 'b.ts' } });
        await t.hv.reloadConfig();

        await t.inState('b', 'started');
        await gone('a');
        if (a.state !== 'stopped') await new Promise(r => a.on('lifecycle' as any, s => s === 'stopped' && r(null)));
        expect(t.hv.listApplications().map(x => x.id)).toEqual(['b']);
    });

    it('stop marks the app stopped, start brings it back, restart replaces the instance', async () => {
        await t.hv.start();
        const first = await t.inState('a', 'started');

        await t.hv.stopApplication('a');
        expect(t.hv.isApplicationStopped('a')).toBe(true);
        expect(t.hv.getApplication('a')).toBeUndefined();
        expect(first.state).toBe('stopped');

        await t.hv.startApplication('a');
        expect(t.hv.isApplicationStopped('a')).toBe(false);
        const second = await t.inState('a', 'started');
        expect(second).not.toBe(first);

        await t.hv.restartApplication('a');
        const third = await t.inState('a', 'started');
        expect(third).not.toBe(second);
        expect(third.startCause).toBe('manual');
        expect(second.state).toBe('stopped');
    });

    it('starts an app that is not in the config from an explicit config, and rejects configured ids', async () => {
        await t.hv.start();
        await t.hv.startApplication('extra', { source: 'b.ts' });
        await t.inState('extra', 'started');
        await expect(t.hv.startApplication('a', { source: 'b.ts' })).rejects.toThrow(/already configured/);
        await expect(t.hv.startApplication('x', {} as any)).rejects.toThrow(/needs a 'source'/);
    });

    it('a dead app (broken source) stays registered as dead, and a restart with fixed source revives it', async () => {
        t.writeApp('a', `throw new Error("bad")`);
        await t.hv.start();
        const dead = await t.inState('a', 'dead');
        expect(dead.lastError?.message).toBe('bad');

        t.writeApp('a', `export default class A { }`);
        // no_watching: nothing restarts it on its own, so restart explicitly
        await t.hv.restartApplication('a');
        const revived = await t.inState('a', 'started');
        expect(revived).not.toBe(dead);
    });

    it('shutdown stops every app', async () => {
        await t.hv.start();
        const a = await t.inState('a', 'started');
        await t.hv.shutdown();
        expect(a.state).toBe('stopped');
    });
});
