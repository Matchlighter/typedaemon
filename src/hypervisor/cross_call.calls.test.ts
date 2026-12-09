import { useRealHypervisor } from '../../test/helpers/real_hypervisor';
import { CrossCallError } from './cross_call';

/** Cross-app calls and property reads between real apps, through the real CrossCallStore */
describe('cross-app calls', () => {
    const t = useRealHypervisor();

    const store = () => t.hv.crossCallStore;
    const call = (method: string, params: any[] = [], cfg?: any, target = 'dst') => {
        const src = t.hv.getApplication('src')!;
        return src.invoke(() => store().makeCrossAppCall(src, target, method, params, cfg)) as PromiseLike<any>;
    };
    const read = (property: string, cfg?: any) => {
        const src = t.hv.getApplication('src')!;
        return src.invoke(() => store().crossQueryProperty(src, 'dst', property, cfg));
    };

    beforeEach(async () => {
        t.writeApp('src', `export default class Src { }`);
        t.writeApp('dst', `
            export default class Dst {
                label = "hello";
                add(a, b) { return a + b }
                async slow(v) { await new Promise(r => setTimeout(r, 5)); return v * 2 }
                boom() { throw new Error("kaput") }
                reject() { return Promise.reject({ code: 7 }) }
                circular() { const o: any = {}; o.self = o; return o }
            }`);
        t.writeConfig({ src: { source: 'src.ts' }, dst: { source: 'dst.ts' } });
        await t.hv.start();
        await Promise.all([t.inState('src', 'started'), t.inState('dst', 'started')]);
    });

    it('calls a method on a started app and resolves with its return value (sync and async)', async () => {
        await expect(call('add', [2, 3])).resolves.toBe(5);
        await expect(call('slow', [21])).resolves.toBe(42);
        expect(store().listCalls()).toEqual([]);
    });

    it('rejects with a CrossCallError when the method throws, or does not exist', async () => {
        await expect(call('boom')).rejects.toThrow(CrossCallError);
        await expect(call('boom')).rejects.toThrow(/kaput/);
        await expect(call('nope')).rejects.toThrow(CrossCallError);
        await expect(call('nope')).rejects.toThrow(/No method 'nope'/);
    });

    it('passes a raw (non-Error) rejection through untouched', async () => {
        await expect(call('reject')).rejects.toEqual({ code: 7 });
    });

    it('rejects a result that is not JSON serializable', async () => {
        await expect(call('circular')).rejects.toThrow(/JSON serializable/);
    });

    it('throws for an unknown destination app', () => {
        expect(() => call('add', [], undefined, 'ghost')).toThrow(/Unknown application "ghost"/);
    });

    it('fire_and_forget leaves nothing persisted once the call finishes', async () => {
        const finished = new Promise<void>(resolve => {
            const off = store().onChange(() => { if (!store().listCalls().length) { off(); resolve() } });
        });
        call('slow', [1], { fire_and_forget: true });
        expect(store().listCalls()).toHaveLength(1);
        await finished;
    });

    describe('while the destination is not started', () => {
        // A dead app stays registered, so calls to it are held as pending
        const killDst = async () => {
            t.writeApp('dst', `throw new Error("down")`);
            await t.hv.restartApplication('dst');
            await t.inState('dst', 'dead');
        };
        const reviveDst = async () => {
            t.writeApp('dst', `export default class Dst { add(a, b) { return a + b } }`);
            await t.hv.restartApplication('dst');
            await t.inState('dst', 'started');
        };

        it('holds a call as pending, and runs it once the app starts', async () => {
            await killDst();
            const result = call('add', [4, 5]);
            expect(store().listCalls()).toMatchObject([{ status: 'pending', target_app: 'dst', method: 'add', parameters: [4, 5] }]);
            await reviveDst();
            await expect(result).resolves.toBe(9);
            expect(store().listCalls()).toEqual([]);
        });

        it('rejects a pending call whose pending_timeout passed before the app started', async () => {
            await killDst();
            const now = Date.now();
            const result = call('add', [1, 2], { pending_timeout: 1000 });
            const assertion = expect(result).rejects.toThrow(/Timedout while pending/);
            jest.spyOn(Date, 'now').mockReturnValue(now + 5000);
            await reviveDst();
            await assertion;
        });

        it('a pending call can be cancelled from outside', async () => {
            await killDst();
            const result = call('add', [1, 2]);
            const assertion = expect(result).rejects.toThrow(/Cancelled/);
            store().cancelCall(store().listCalls()[0].uuid);
            await assertion;
        });
    });

    describe('reading properties', () => {
        it('reads a property of a started app', () => {
            expect(read('label')).toBe('hello');
        });

        it('returns undefined, the fallback value, or throws, when the app is not started', async () => {
            t.writeApp('dst', `throw new Error("down")`);
            await t.hv.restartApplication('dst');
            await t.inState('dst', 'dead');
            expect(read('label')).toBeUndefined();
            expect(read('label', { fallback: () => 'fb' })).toBe('fb');
            expect(() => read('label', { fallback: 'throw' })).toThrow(/is not running/);
        });

        it('fallback "keep" is only valid inside a derivation', () => {
            expect(() => read('label', { fallback: 'keep' })).toThrow(/only valid in @computeds/);
        });
    });
});
