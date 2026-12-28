import { EventEmitter } from 'events';

vi.mock('./logging', () => ({ createDomainLogger: () => ({ logMessage() { }, close() { } }), NUMERIC_LOG_LEVELS: {} }));

import { AppNamespace } from './managed_apps';

class FakeInstance extends EventEmitter {
    static created: FakeInstance[] = [];
    state = 'initializing';
    constructor(public ctx: any, public options: any) {
        super();
        this.id = ctx.id;
        FakeInstance.created.push(this);
    }
    id: string;
    heldRestart?: any;
    logMessage() { }
    async _start() { this.state = 'started'; }
    beginShutdown() { this.state = 'stopping'; }
    async _shutdown() { this.state = 'stopped'; }
}

function setup(apps: Record<string, any> = { a: { source: 'a.ts' }, b: { source: 'b.ts' } }) {
    FakeInstance.created = [];
    const hypervisor: any = { state: 'running', logMessage() { } };
    const config = { apps };
    const ns = new AppNamespace<any, any, any>(hypervisor, 'Application', {
        Host: FakeInstance as any,
        getInstanceConfig: id => config.apps[id],
    });
    const overrides: string[] = [];
    ns.on('override_changed', (id: string) => overrides.push(id));
    return { ns, config, overrides };
}

describe('AppNamespace runtime stop override', () => {
    it('stopInstance shuts the app down and marks it overridden', async () => {
        const { ns, overrides } = setup();
        await Promise.all(ns.sync({ a: {}, b: {} }));
        await ns.stopInstance('a');
        expect(ns.getInstance('a')).toBeUndefined();
        expect(ns.isStoppedOverride('a')).toBe(true);
        expect(ns.isStoppedOverride('b')).toBe(false);
        expect(overrides).toEqual(['a']);
    });

    it("stops an app without waiting for another app's start", async () => {
        const { ns } = setup({ a: {} });
        await Promise.all(ns.sync({ a: {} }));
        vi.spyOn(FakeInstance.prototype, '_start').mockReturnValue(new Promise(() => { }));
        ns.sync({ a: {}, b: {} });
        const a = ns.getInstance('a');
        const outcome = await Promise.race([ns.stopInstance('a').then(() => 'stopped'), new Promise(r => setTimeout(r, 500, 'waiting'))]);
        expect(outcome).toBe('stopped');
        expect(a.state).toBe('stopped');
    });

    it('waits for the own start of an app before shutting it down', async () => {
        const { ns } = setup({ a: {} });
        let finish: () => void;
        vi.spyOn(FakeInstance.prototype, '_start').mockReturnValue(new Promise<void>(r => { finish = r }));
        ns.sync({ a: {} });
        const a = ns.getInstance('a');
        const stopped = ns.stopInstance('a');
        await new Promise(r => setTimeout(r, 20));
        expect(a.state).toBe('stopping');
        finish();
        await stopped;
        expect(a.state).toBe('stopped');
    });

    it('sync does not restart an overridden app', async () => {
        const { ns } = setup();
        await Promise.all(ns.sync({ a: {}, b: {} }));
        await ns.stopInstance('a');
        await Promise.all(ns.sync({ a: {}, b: {} }));
        expect(ns.getInstance('a')).toBeUndefined();
        expect(ns.getInstance('b')).toBeDefined();
    });

    it('startInstance clears the override and starts the app from current config', async () => {
        const { ns, overrides } = setup();
        await Promise.all(ns.sync({ a: {}, b: {} }));
        await ns.stopInstance('a');
        await ns.startInstance('a');
        expect(ns.isStoppedOverride('a')).toBe(false);
        expect(ns.getInstance('a').state).toBe('started');
        expect(overrides).toEqual(['a', 'a']);
    });

    it('restartInstance replaces a running instance with a fresh one', async () => {
        const { ns } = setup();
        await Promise.all(ns.sync({ a: {}, b: {} }));
        const before = ns.getInstance('a');
        await ns.restartInstance('a');
        expect(ns.getInstance('a')).not.toBe(before);
        expect(ns.getInstance('a').state).toBe('started');
    });

    it('restartInstance on an overridden app starts it (clears override)', async () => {
        const { ns } = setup();
        await Promise.all(ns.sync({ a: {}, b: {} }));
        await ns.stopInstance('a');
        await ns.restartInstance('a');
        expect(ns.isStoppedOverride('a')).toBe(false);
        expect(ns.getInstance('a').state).toBe('started');
    });

    it('rejects ids that are not configured', async () => {
        const { ns } = setup();
        await expect(ns.startInstance('nope')).rejects.toThrow(/not configured/);
    });

    it('clearOverrides clears only the given ids and returns those that were overridden', async () => {
        const { ns, overrides } = setup();
        await Promise.all(ns.sync({ a: {}, b: {} }));
        await ns.stopInstance('a');
        await ns.stopInstance('b');
        overrides.length = 0;
        expect(ns.clearOverrides(['a', 'zzz'])).toEqual(['a']);
        expect(ns.isStoppedOverride('a')).toBe(false);
        expect(ns.isStoppedOverride('b')).toBe(true);
        expect(overrides).toEqual(['a']);
    });
});

describe('AppNamespace.withExclusiveAccess (offline work on an instance\'s files)', () => {
    const tick = () => new Promise(r => setImmediate(r));

    it('holds back a start until the work is done', async () => {
        const { ns } = setup();
        let release: () => void;
        const order: string[] = [];
        const work = ns.withExclusiveAccess('a', async live => {
            expect(live).toBeUndefined();
            await new Promise<void>(r => { release = r });
            order.push('work done');
        });
        await tick();
        const started = ns.startInstance('a').then(() => order.push('started'));
        await tick(); await tick();
        expect(order).toEqual([]);
        release!();
        await Promise.all([work, started]);
        expect(order).toEqual(['work done', 'started']);
    });

    it('waits for a start already past the gate, then hands over the live instance', async () => {
        const { ns } = setup();
        let finishStart: () => void;
        const origStart = FakeInstance.prototype._start;
        FakeInstance.prototype._start = function () { return new Promise<void>(r => { finishStart = () => { this.state = 'started'; r() } }) };
        try {
            const starting = ns.startInstance('a');
            await tick();
            let seen: any = 'not called';
            const work = ns.withExclusiveAccess('a', async live => { seen = live });
            await tick();
            expect(seen).toBe('not called');
            finishStart!();
            await Promise.all([starting, work]);
            expect(seen).toBe(ns.getInstance('a'));
        } finally {
            FakeInstance.prototype._start = origStart;
        }
    });

    it('holds back a shutdown of the live instance until the work is done', async () => {
        const { ns } = setup();
        await Promise.all(ns.sync({ a: {}, b: {} }));
        let release: () => void;
        let stateInWork: string;
        const work = ns.withExclusiveAccess('a', async live => {
            await new Promise<void>(r => { release = r });
            stateInWork = live.state;
        });
        await tick();
        const stopped = ns.stopInstance('a');
        await tick(); await tick();
        release!();
        await Promise.all([work, stopped]);
        expect(stateInWork!).toBe('started');
        expect(ns.getInstance('a')).toBeUndefined();
    });

    it('runs the work of one id one at a time and does not block other ids or fail later work', async () => {
        const { ns } = setup();
        const order: string[] = [];
        const first = ns.withExclusiveAccess('a', async () => { await tick(); order.push('1'); throw new Error('x') });
        const second = ns.withExclusiveAccess('a', async () => { order.push('2') });
        await ns.withExclusiveAccess('b', async () => { order.push('b') });
        await expect(first).rejects.toThrow('x');
        await second;
        expect(order).toEqual(['b', '1', '2']);
    });
});

describe('AppNamespace start cause', () => {
    it('a first start has no cause', async () => {
        const { ns } = setup();
        await Promise.all(ns.sync({ a: {}, b: {} }));
        expect(ns.getInstance('a').startCause).toBeUndefined();
    });

    it('restartInstance records a manual restart', async () => {
        const { ns } = setup();
        await Promise.all(ns.sync({ a: {}, b: {} }));
        await ns.restartInstance('a');
        expect(ns.getInstance('a').startCause).toBe('manual');
    });

    it('reinitializeInstance records the given cause, and a later start does not inherit it', async () => {
        const { ns } = setup();
        await Promise.all(ns.sync({ a: {}, b: {} }));
        await ns.reinitializeInstance(ns.getInstance('a'), 'source_change');
        await new Promise(r => setTimeout(r, 250));
        expect(ns.getInstance('a').startCause).toBe('source_change');
        await ns.stopInstance('a');
        await ns.startInstance('a');
        expect(ns.getInstance('a').startCause).toBeUndefined();
    });
});

describe('AppNamespace startInstance with explicit config', () => {
    it('starts an app that is not in the config and survives sync', async () => {
        const { ns } = setup();
        await ns.startInstance('dyn', { source: 'd.ts' });
        expect(ns.getInstance('dyn').state).toBe('started');
        expect(ns.isDynamic('dyn')).toBe(true);
        await Promise.all(ns.sync({ a: {}, b: {} }));
        expect(ns.getInstance('dyn')).toBeDefined();
    });

    it('rejects configured or running ids', async () => {
        const { ns } = setup();
        await expect(ns.startInstance('a', { source: 'x.ts' })).rejects.toThrow(/already configured/);
        await ns.startInstance('dyn', { source: 'd.ts' });
        await expect(ns.startInstance('dyn', { source: 'd.ts' })).rejects.toThrow(/already running/);
    });

    it('restart reuses the explicit config; stop forgets it', async () => {
        const { ns } = setup();
        await ns.startInstance('dyn', { source: 'd.ts' });
        await ns.restartInstance('dyn');
        expect(ns.getInstance('dyn').options).toEqual({ source: 'd.ts' });
        await ns.stopInstance('dyn');
        expect(ns.getInstance('dyn')).toBeUndefined();
        expect(ns.isDynamic('dyn')).toBe(false);
        expect(ns.isStoppedOverride('dyn')).toBe(false);
        await expect(ns.startInstance('dyn')).rejects.toThrow(/not configured/);
    });
});

describe('AppNamespace shutdown', () => {
    it('marks a still-starting instance stopping right away instead of after its start finishes', async () => {
        const { ns } = setup();
        let finishStart!: () => void;
        vi.spyOn(FakeInstance.prototype, '_start').mockImplementation(function (this: FakeInstance) { return new Promise<void>(r => { finishStart = () => { this.state = 'started'; r() } }) });
        const starting = ns.sync({ a: {} });
        await new Promise(r => setImmediate(r));
        const inst = ns.getInstance('a');
        const stopping = ns.stopInstance('a');
        await new Promise(r => setImmediate(r));
        expect(inst.state).toBe('stopping');
        finishStart();
        await Promise.all([...starting, stopping]);
        expect(inst.state).toBe('stopped');
    });
});

describe('AppNamespace restart hold', () => {
    const settle = () => new Promise(r => setTimeout(r, 250)); // restarts are debounced
    async function started() {
        const t = setup();
        await Promise.all(t.ns.sync(t.config.apps));
        const change = async (id: string, cause: any = 'source_change') => { void t.ns.reinitializeInstance(t.ns.getInstance(id), cause); await settle(); };
        return { ...t, change };
    }

    it('holds back change restarts of the held app only, then restarts it once on resume', async () => {
        const { ns, change } = await started();
        const [a, b] = [ns.getInstance('a'), ns.getInstance('b')];
        ns.holdRestarts('a');
        await change('a'); await change('a', 'config_change'); await change('b');
        expect(ns.getInstance('a')).toBe(a);
        expect(ns.getInstance('b')).not.toBe(b);

        expect(ns.resumeRestarts('a')).toEqual(['a']);
        await settle();
        expect(ns.getInstance('a')).not.toBe(a);
        expect(ns.getInstance('a').startCause).toBe('config_change');
        expect(FakeInstance.created.filter(i => i.id === 'a')).toHaveLength(2);
    });

    it('resume without changes restarts nothing', async () => {
        const { ns } = await started();
        ns.holdRestarts();
        expect(ns.resumeRestarts()).toEqual([]);
    });

    it('the hold on all apps and the one on an app are independent', async () => {
        const { ns, change } = await started();
        ns.holdRestarts(); ns.holdRestarts('a');
        await change('a'); await change('b');
        expect(ns.restartHold('a')).toBe('all');
        expect(ns.resumeRestarts()).toEqual(['b']);
        expect(ns.restartHold('a')).toBe('app');
        expect(ns.resumeRestarts('a')).toEqual(['a']);
    });

    it('lets needed and manual restarts through; those pick up the change but keep the hold', async () => {
        const { ns, change } = await started();
        ns.holdRestarts('a');
        const first = ns.getInstance('a');
        await change('a');
        await change('a', 'plugin_started');
        const second = ns.getInstance('a');
        expect(second).not.toBe(first);
        await change('a');
        await ns.restartInstance('a');
        expect(ns.getInstance('a')).not.toBe(second);
        expect(ns.restartHold('a')).toBe('app');
        expect(ns.resumeRestarts('a')).toEqual([]);
    });

    it('a held change does not swallow a needed restart right before it', async () => {
        const { ns } = await started();
        const a = ns.getInstance('a');
        ns.holdRestarts('a');
        void ns.reinitializeInstance(a, 'plugin_started');
        void ns.reinitializeInstance(a, 'source_change');
        await settle();
        expect(ns.getInstance('a')).not.toBe(a);
    });

    it('rejects unknown ids and forgets the hold of a removed app', async () => {
        const { ns, config } = await started();
        expect(() => ns.holdRestarts('nope')).toThrow(/not configured/);
        ns.holdRestarts('a');
        const { b } = config.apps;
        await Promise.all(ns.sync({ b })!);
        expect(ns.restartHold('a')).toBeUndefined();
    });
});
