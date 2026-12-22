import { useRealHypervisor } from '../../test/helpers/real_hypervisor';
import type { CrossCallEvent } from './cross_call';

/** Call lifecycle events and the finished-call history, through real apps */
describe('cross-app call events and history', () => {
    const t = useRealHypervisor();
    const store = () => t.hv.crossCallStore;
    let events: CrossCallEvent[];

    const call = (method: string, params: any[] = [], cfg?: any) => {
        const src = t.hv.getApplication('src')!;
        return src.invoke(() => store().makeCrossAppCall(src, 'dst', method, params, cfg)) as PromiseLike<any>;
    };
    const types = () => events.map(e => e.type);
    const lastDone = () => new Promise<CrossCallEvent>(resolve => { const off = store().onEvent(e => { if (e.done) { off(); resolve(e) } }) });

    beforeEach(async () => {
        t.writeApp('src', `export default class Src { }`);
        t.writeApp('dst', `
            export default class Dst {
                add(a, b) { return a + b }
                boom() { throw new Error("kaput") }
                reject() { return Promise.reject({ code: 7 }) }
            }`);
        t.writeConfig({ src: { source: 'src.ts' }, dst: { source: 'dst.ts' } });
        await t.hv.start();
        await Promise.all([t.inState('src', 'started'), t.inState('dst', 'started')]);
        events = [];
        store().onEvent(e => events.push(e));
    });

    it('a call is made, started, finished and returned, then logged with its timestamps and result', async () => {
        await expect(call('add', [2, 3])).resolves.toBe(5);
        expect(types()).toEqual(['made', 'started', 'finished', 'returned']);
        expect(events.map(e => e.done)).toEqual([false, false, false, true]);
        const [rec] = store().history.list();
        expect(rec).toMatchObject({ source: 'src', target: 'dst', method: 'add', args: '2, 3', result: '5', outcome: 'ok', awaited: true, resumed: false });
        for (const k of ['madeAt', 'startedAt', 'finishedAt', 'returnedAt'] as const) expect(rec[k]).toEqual(expect.any(Number));
    });

    it('records threw and rejected outcomes', async () => {
        await expect(call('boom')).rejects.toThrow(/kaput/);
        await expect(call('reject')).rejects.toEqual({ code: 7 });
        expect(store().history.list().map(r => [r.outcome, r.result])).toEqual([['threw', 'Error: kaput'], ['rejected', '{"code":7}']]);
    });

    it('a fire-and-forget call ends at its finish, never returned', async () => {
        const done = lastDone();
        call('add', [1, 1], { fire_and_forget: true });
        expect((await done).type).toBe('finished');
        expect(store().history.list()[0]).toMatchObject({ awaited: false, outcome: 'ok', result: '2' });
        expect(store().history.list()[0]).not.toHaveProperty('returnedAt');
    });

    describe('while the destination is dead', () => {
        beforeEach(async () => {
            t.writeApp('dst', `throw new Error("down")`);
            await t.hv.restartApplication('dst');
            await t.inState('dst', 'dead');
            events = [];
        });

        it('a cancelled call is cancelled, then returned; never started', async () => {
            const result = call('add', [1, 2]);
            const assertion = expect(result).rejects.toThrow(/Cancelled/);
            store().cancelCall(store().listCalls()[0].uuid);
            await assertion;
            expect(types()).toEqual(['made', 'cancelled', 'returned']);
            expect(store().history.list()[0]).toMatchObject({ outcome: 'cancelled' });
            expect(store().history.list()[0]).not.toHaveProperty('startedAt');
        });

        it('a call past its pending_timeout times out when the target starts', async () => {
            const now = Date.now();
            const result = call('add', [1, 2], { pending_timeout: 1000 });
            const assertion = expect(result).rejects.toThrow(/Timedout/);
            vi.spyOn(Date, 'now').mockReturnValue(now + 5000);
            t.writeApp('dst', `export default class Dst { add(a, b) { return a + b } }`);
            await t.hv.restartApplication('dst');
            await assertion;
            expect(types()).toEqual(['made', 'timed_out', 'returned']);
            expect(store().history.list()[0].outcome).toBe('timed_out');
        });
    });

    it('readProperty reads are not events', () => {
        const src = t.hv.getApplication('src')!;
        src.invoke(() => store().crossQueryProperty(src, 'dst', 'add'));
        expect(events).toEqual([]);
    });
});
