import { EventEmitter } from 'events';

vi.mock('./logging', () => ({ createDomainLogger: () => ({ logMessage() { }, close() { } }), NUMERIC_LOG_LEVELS: {} }));

import { AppNamespace } from './managed_apps';
import { RequireRestart, configChangeHandler } from './managed_config_events';

const config: { apps: Record<string, any> } = { apps: {} };

/** Starts (or dies, per its config's `fail`) and answers config changes like an app: `config` is handled in place, `fail` needs a restart */
class FakeInstance extends EventEmitter {
    static created: FakeInstance[] = [];
    state = 'initializing';
    startCause?: string;
    startChanged?: string[];
    instance = { configuration_updated: vi.fn() };
    onConfig: (ncfg: any, ocfg: any) => Promise<void>;
    constructor(public context: any, public options: any) {
        super();
        FakeInstance.created.push(this);
        this.onConfig = configChangeHandler(this as any, async ({ handle, invoke_client_handler, ncfg, ocfg }) => {
            if (ncfg.fail !== ocfg.fail) throw new RequireRestart();
            await handle('config' as any, (n, o) => invoke_client_handler(n, o));
        });
    }
    get id() { return this.context.id }
    get namespace() { return this.context.namespace }
    logMessage() { }
    applyWatchConfig(watch: any) { this.options.watch = watch; }
    invoke(fn: () => any) { return fn() }
    async _start() {
        if (this.options.fail) {
            this.state = 'dead';
            throw new Error('boom');
        }
        this.state = 'started';
    }
    beginShutdown() { this.state = 'stopping'; }
    async _shutdown() { this.state = 'stopped'; }
}

function setup(cfg: any) {
    FakeInstance.created = [];
    config.apps = { a: { watch: { config: true }, ...cfg } };
    const ns = new AppNamespace<any, any, any>({ state: 'running', logMessage() { } } as any, 'Application', {
        Host: FakeInstance as any,
        getInstanceConfig: id => config.apps[id],
    });
    return ns;
}

/** Change the config entry and fire the instance's watcher, as a config reload does */
async function reload(instance: FakeInstance, cfg: any) {
    const old = config.apps.a;
    config.apps.a = { watch: { config: true }, ...cfg };
    await instance.onConfig(config.apps.a, old);
    await new Promise(r => setTimeout(r, 250)); // reinitializeInstance is debounced
}

describe('configChangeHandler', () => {
    it('restarts a dead app when its config changes, and it comes up if the new config lets it', async () => {
        const ns = setup({ fail: true, config: { x: 1 } });
        await Promise.all(ns.sync(config.apps));
        const dead = ns.getInstance('a') as FakeInstance;
        expect(dead.state).toBe('dead');

        await reload(dead, { config: { x: 2 } });

        const fresh = ns.getInstance('a') as FakeInstance;
        expect(fresh).not.toBe(dead);
        expect(dead.state).toBe('stopped');
        expect(fresh.state).toBe('started');
        expect(fresh.startCause).toBe('config_change');
        expect(fresh.startChanged).toEqual(expect.arrayContaining(['config.x']));
    });

    it('restarts a dead app even if only its `config` changed (the app cannot handle it in place)', async () => {
        const ns = setup({ fail: true, config: { x: 1 } });
        await Promise.all(ns.sync(config.apps));
        const dead = ns.getInstance('a') as FakeInstance;

        await reload(dead, { fail: true, config: { x: 2 } });

        expect(dead.instance.configuration_updated).not.toHaveBeenCalled();
        const fresh = ns.getInstance('a') as FakeInstance;
        expect(fresh).not.toBe(dead);
        expect(fresh.state).toBe('dead');
        expect(fresh.options.config).toEqual({ x: 2 });
    });

    it('lets a started app handle a `config` change in place', async () => {
        const ns = setup({ config: { x: 1 } });
        await Promise.all(ns.sync(config.apps));
        const live = ns.getInstance('a') as FakeInstance;

        await reload(live, { config: { x: 2 } });

        expect(ns.getInstance('a')).toBe(live);
        expect(live.instance.configuration_updated).toHaveBeenCalledWith({ x: 2 }, { x: 1 });
    });

    it('applies a `watch` change to a live or dead app without restarting it or telling it', async () => {
        for (const fail of [false, true]) {
            const ns = setup({ fail });
            await Promise.all(ns.sync(config.apps));
            const instance = ns.getInstance('a') as FakeInstance;

            await reload(instance, { fail, watch: { config: true, source: true } });

            expect(ns.getInstance('a')).toBe(instance);
            expect(instance.options.watch).toEqual({ config: true, source: true });
            expect(instance.instance.configuration_updated).not.toHaveBeenCalled();
        }
    });

    it('acts on other changes only while `watch.config` is on, which can be turned on live', async () => {
        const ns = setup({ watch: { config: false } });
        await Promise.all(ns.sync(config.apps));
        const first = ns.getInstance('a') as FakeInstance;

        await reload(first, { fail: true, watch: { config: false } });
        expect(ns.getInstance('a')).toBe(first);

        await reload(first, { fail: false, watch: { config: true } });
        expect(ns.getInstance('a')).not.toBe(first);
    });

    it('ignores changes for an instance that is shutting down', async () => {
        const ns = setup({ fail: true });
        await Promise.all(ns.sync(config.apps));
        const dead = ns.getInstance('a') as FakeInstance;
        await ns.stopInstance('a');

        await reload(dead, { config: { x: 2 } });

        expect(ns.getInstance('a')).toBeUndefined();
        expect(FakeInstance.created).toHaveLength(1);
    });
});
