import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

jest.mock('./logging', () => ({ ...jest.requireActual('./logging'), createDomainLogger: () => ({ logMessage() { }, close() { } }), setFallbackLogger: jest.fn() }));
jest.mock('./sentry', () => ({ captureExceptionWithSourceMaps: jest.fn(), configureSentry: jest.fn() }));
jest.mock('./packages', () => ({ installDependencies: jest.fn(async () => { }), installConfigDependencies: jest.fn(async () => { }) }));
jest.mock('../dashboard/server', () => ({ startDashboardListener: jest.fn(async () => ({ port: 0, dispose: async () => { } })) }));

import { ApplicationInstance } from './application_instance';
import { Hypervisor } from './hypervisor';

describe('Hypervisor with real apps', () => {
    let wd: string;
    let h: Hypervisor;
    const writeConfig = (apps: Record<string, any>) =>
        fs.writeFileSync(path.join(wd, 'typedaemon_config.json'), JSON.stringify({ apps, plugins: { http: { type: 'http', port: 0 } } }));

    /** Resolves once app `id` has a live instance in one of `states` */
    const inState = (id: string, ...states: string[]) => new Promise<ApplicationInstance>(resolve => {
        const check = () => {
            const inst = h.getApplication(id);
            if (inst && states.includes(inst.state)) { h.off('app_lifecycle', check); resolve(inst); return true }
        };
        if (!check()) h.on('app_lifecycle', check);
    });
    const gone = (id: string) => new Promise<void>(resolve => {
        const check = () => { if (!h.getApplication(id)) { h.off('app_lifecycle', check); resolve() } };
        check();
        h.on('app_lifecycle', check);
    });

    beforeEach(async () => {
        jest.spyOn(process, 'on').mockImplementation((() => process) as any);
        wd = fs.mkdtempSync(path.join(os.tmpdir(), 'td-hv-'));
        for (const n of ['a', 'b']) fs.writeFileSync(path.join(wd, `${n}.ts`), `export default class ${n.toUpperCase()} { }`);
        writeConfig({ a: { source: 'a.ts' } });
        h = new Hypervisor({ working_directory: wd, no_watching: true });
    });

    afterEach(async () => {
        await h.shutdown();
        fs.rmSync(wd, { recursive: true, force: true });
    });

    it('start() resolves only once boot is done (apps registered)', async () => {
        await h.start();
        expect(h.getApplication('a')).toBeDefined();
        await inState('a', 'started');
    });

    it('start() rejects when boot fails', async () => {
        fs.writeFileSync(path.join(wd, 'typedaemon_config.json'), '{ not json');
        await expect(h.start()).rejects.toThrow();
        h.shutdown = async () => { }; // a Hypervisor that never booted cannot be shut down
    });

    it('a config reload starts added apps and shuts down removed ones', async () => {
        await h.start();
        const a = await inState('a', 'started');

        writeConfig({ b: { source: 'b.ts' } });
        await h.reloadConfig();

        await inState('b', 'started');
        await gone('a');
        if (a.state !== 'stopped') await new Promise(r => a.on('lifecycle' as any, s => s === 'stopped' && r(null)));
        expect(h.listApplications().map(x => x.id)).toEqual(['b']);
    });

    it('stop marks the app stopped, start brings it back, restart replaces the instance', async () => {
        await h.start();
        const first = await inState('a', 'started');

        await h.stopApplication('a');
        expect(h.isApplicationStopped('a')).toBe(true);
        expect(h.getApplication('a')).toBeUndefined();
        expect(first.state).toBe('stopped');

        await h.startApplication('a');
        expect(h.isApplicationStopped('a')).toBe(false);
        const second = await inState('a', 'started');
        expect(second).not.toBe(first);

        await h.restartApplication('a');
        const third = await inState('a', 'started');
        expect(third).not.toBe(second);
        expect(third.startCause).toBe('manual');
        expect(second.state).toBe('stopped');
    });

    it('starts an app that is not in the config from an explicit config, and rejects configured ids', async () => {
        await h.start();
        await h.startApplication('extra', { source: 'b.ts' });
        await inState('extra', 'started');
        await expect(h.startApplication('a', { source: 'b.ts' })).rejects.toThrow(/already configured/);
        await expect(h.startApplication('x', {} as any)).rejects.toThrow(/needs a 'source'/);
    });

    it('a dead app (broken source) stays registered as dead, and a restart with fixed source revives it', async () => {
        fs.writeFileSync(path.join(wd, 'a.ts'), `throw new Error("bad")`);
        await h.start();
        const dead = await inState('a', 'dead');
        expect(dead.lastError?.message).toBe('bad');

        fs.writeFileSync(path.join(wd, 'a.ts'), `export default class A { }`);
        // no_watching: nothing restarts it on its own, so restart explicitly
        await h.restartApplication('a');
        const revived = await inState('a', 'started');
        expect(revived).not.toBe(dead);
    });

    it('shutdown stops every app', async () => {
        await h.start();
        const a = await inState('a', 'started');
        await h.shutdown();
        expect(a.state).toBe('stopped');
    });
});
