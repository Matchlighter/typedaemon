import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { EventEmitter } from 'events';

jest.mock('./logging', () => ({ createDomainLogger: () => ({ logMessage() { }, close() { } }), NUMERIC_LOG_LEVELS: {}, logMessage: jest.fn(), logPluginClientMessage: jest.fn(), CONSOLE_METHODS: ['log', 'info', 'warn', 'error', 'debug'] }));
jest.mock('./sentry', () => ({ captureExceptionWithSourceMaps: jest.fn() }));
// No real package installs
jest.mock('./packages', () => ({ installDependencies: jest.fn(async () => { }) }));

import { PluginNotStartedError } from '../plugins/base';
import { ApplicationInstance } from './application_instance';
import { AppNamespace } from './managed_apps';

/**
 * Real AppNamespace + ApplicationInstance + sandbox VM over real app files; only the Hypervisor around them is faked.
 */
describe('ApplicationInstance lifecycle (real app files)', () => {
    let wd: string;
    let config: Record<string, any>;
    let configWatchers: Record<string, (n: any, o: any) => Promise<void>>;
    let plugin: EventEmitter;
    let hypervisor: any;
    let ns: AppNamespace<any, any, ApplicationInstance>;

    const writeApp = (name: string, code: string) => fs.writeFileSync(path.join(wd, name), code);
    /** Resolves once `inst`'s start has finished one way or the other */
    const settled = (inst: ApplicationInstance) => new Promise<void>(resolve => {
        const done = () => inst.state === 'started' || inst.state === 'dead';
        if (done()) return resolve();
        inst.on('lifecycle' as any, () => { if (done()) resolve() });
    });
    const app = () => ns.getInstance('a')!;

    beforeEach(() => {
        wd = fs.mkdtempSync(path.join(os.tmpdir(), 'td-lifecycle-'));
        config = { a: { source: 'a.ts', watch: { config: true } } };
        configWatchers = {};
        plugin = new EventEmitter();
        hypervisor = Object.assign(new EventEmitter(), {
            state: 'running',
            working_directory: wd,
            operations_directory: path.join(wd, '.ops'),
            currentConfig: {},
            defaultAppOperatingDirectory: (id: string) => path.join(wd, '.ops', 'app_environments', id),
            logMessage: jest.fn(),
            crossCallStore: { handleAppStart: jest.fn(async () => { }) },
            getPlugin: () => plugin,
            watchConfigEntry: (key: string, handler: any) => {
                configWatchers[key] = handler;
                return () => { delete configWatchers[key] };
            },
        });
        ns = new AppNamespace(hypervisor, 'Application', {
            Host: ApplicationInstance as any,
            getInstanceConfig: id => config[id],
        });
    });

    afterEach(async () => {
        jest.useRealTimers();
        await ns.shutdown();
        fs.rmSync(wd, { recursive: true, force: true });
    });

    it('starts an app class: initialize runs, state is started, cross-call start is told', async () => {
        writeApp('a.ts', `
            export default class A {
                inited = false;
                async initialize() { this.inited = true }
            }`);
        await ns.startInstance('a');
        expect(app().state).toBe('started');
        expect((app().instance as any).inited).toBe(true);
        expect(hypervisor.crossCallStore.handleAppStart).toHaveBeenCalledWith(app());
    });

    it('runs lifecycle hooks added before start once started', async () => {
        writeApp('a.ts', `export default class A { initialize() {} }`);
        const hook = jest.fn();
        const origStart = ApplicationInstance.prototype._start;
        jest.spyOn(ApplicationInstance.prototype, '_start').mockImplementation(function (this: ApplicationInstance) {
            this.addLifeCycleHook('started', hook);
            return origStart.call(this);
        });
        await ns.startInstance('a');
        expect(hook).toHaveBeenCalledTimes(1);
    });

    it('runs a script-mode module (no default export) and still starts', async () => {
        writeApp('a.ts', `export const x = 1;`);
        await ns.startInstance('a');
        expect(app().state).toBe('started');
    });

    it('goes dead when the entrypoint is missing, and keeps the failure', async () => {
        await ns.startInstance('a');
        expect(app().state).toBe('dead');
        expect(app().lastError?.message).toMatch(/not found/);
    });

    it('goes dead when initialize() throws, recording the phase', async () => {
        writeApp('a.ts', `export default class A { initialize() { throw new Error("nope") } }`);
        await ns.startInstance('a');
        expect(app().state).toBe('dead');
        expect(app().lastError).toMatchObject({ message: 'nope', phase: 'starting' });
    });

    it('goes dead on a module that fails to load, in the compiling phase', async () => {
        writeApp('a.ts', `throw new Error("load failure");`);
        await ns.startInstance('a');
        expect(app().state).toBe('dead');
        expect(app().lastError).toMatchObject({ message: 'load failure', phase: 'compiling' });
    });

    it('goes dead when the configured export is missing', async () => {
        config.a.export = 'Nope';
        writeApp('a.ts', `export default class A { }`);
        await ns.startInstance('a');
        expect(app().state).toBe('dead');
        expect(app().lastError?.message).toMatch(/Export 'Nope' not found/);
    });

    it('runs the app shutdown() when stopped', async () => {
        writeApp('a.ts', `
            export default class A { down = false; shutdown() { this.down = true } }`);
        await ns.startInstance('a');
        const inst = app();
        await ns.stopInstance('a');
        expect(inst.state).toBe('stopped');
        expect((inst.instance as any).down).toBe(true);
    });

    describe('restarts', () => {
        beforeEach(() => jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] }));
        // Advance past the restart debounce, then wait for the replacement's start
        const flush = async (ms = 200) => {
            await jest.advanceTimersByTimeAsync(ms);
            await settled(app());
        };

        it('a dead app restarts (fresh instance) when its config changes, and comes up once the code is fixed', async () => {
            writeApp('a.ts', `export default class A { initialize() { throw new Error("broken") } }`);
            await ns.startInstance('a');
            const dead = app();
            expect(dead.state).toBe('dead');

            writeApp('a.ts', `export default class A { }`);
            const old = config.a;
            config.a = { ...old, source: 'a.ts', export: 'default' };
            await configWatchers['apps.a'](config.a, old);
            await flush();

            expect(app()).not.toBe(dead);
            expect(app().state).toBe('started');
            expect(app().startCause).toBe('config_change');
        });

        it('a config change the app handles in place does not restart it', async () => {
            writeApp('a.ts', `
                export default class A { updated = 0; configuration_updated() { this.updated++ } }`);
            config.a.config = { x: 1 };
            await ns.startInstance('a');
            const first = app();
            const old = config.a;
            config.a = { ...old, config: { x: 2 } };
            await configWatchers['apps.a'](config.a, old);
            await flush();
            expect(app()).toBe(first);
            expect((first.instance as any).updated).toBe(1);
            expect(first.app_config).toEqual({ x: 2 });
        });

        it('a change to a non-config key (source) restarts the app', async () => {
            writeApp('a.ts', `export default class A { }`);
            writeApp('b.ts', `export default class B { }`);
            await ns.startInstance('a');
            const first = app();
            const old = config.a;
            config.a = { ...old, source: 'b.ts' };
            await configWatchers['apps.a'](config.a, old);
            await flush();
            expect(app()).not.toBe(first);
            expect(first.state).toBe('stopped');
            expect(app().state).toBe('started');
        });

        it('a plugin-not-started failure retries startup when the plugin starts', async () => {
            writeApp('a.ts', `export default class A { }`);
            const orig = (ApplicationInstance.prototype as any).compileModule;
            let first = true;
            jest.spyOn(ApplicationInstance.prototype as any, 'compileModule').mockImplementation(function (this: any) {
                if (first) { first = false; throw new PluginNotStartedError('mqtt'); }
                return orig.call(this);
            });
            await ns.startInstance('a');
            const dead = app();
            expect(dead.state).toBe('dead');

            hypervisor.emit('plugin_lifecycle', { id: 'mqtt' }, 'started');
            await flush();
            expect(app()).not.toBe(dead);
            expect(app().state).toBe('started');
            expect(app().startCause).toBe('plugin_started');
        });

        it('a plugin-not-started failure retries when a replacement instance of the plugin starts (its config changed)', async () => {
            writeApp('a.ts', `export default class A { }`);
            const orig = (ApplicationInstance.prototype as any).compileModule;
            let first = true;
            jest.spyOn(ApplicationInstance.prototype as any, 'compileModule').mockImplementation(function (this: any) {
                if (first) { first = false; throw new PluginNotStartedError('mqtt'); }
                return orig.call(this);
            });
            await ns.startInstance('a');
            const dead = app();

            // The instance that was not started is replaced and never starts itself
            plugin.emit('lifecycle', 'stopped');
            hypervisor.emit('plugin_lifecycle', { id: 'other' }, 'started');
            await flush();
            expect(app()).toBe(dead);

            hypervisor.emit('plugin_lifecycle', { id: 'mqtt' }, 'started');
            await flush();
            expect(app()).not.toBe(dead);
            expect(app().state).toBe('started');
        });

        it('a started app restarts after its source file changes (debounced)', async () => {
            writeApp('a.ts', `export default class A { }`);
            await ns.startInstance('a');
            const first = app();
            (first as any).restartAfterSourceChange();
            await flush(2500);
            expect(app()).not.toBe(first);
            expect(app().startCause).toBe('source_change');
        });
    });
});
