import { useRealHypervisor } from '../../test/helpers/real_hypervisor';
import { controlRequest } from '../common/control_socket';

/** Real files and watchers: hot-changing `watch.source`, and holding restarts */
describe('source watching of a running app', () => {
    const t = useRealHypervisor({ watching: true });
    const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
    /** Longer than the file watch and restart debounces together */
    const SETTLE = 3500;

    const app = (version: string) => `import { v } from "./lib"; export default class A { v = v; version = ${JSON.stringify(version)} }`;
    const lib = (v: string) => `export const v = ${JSON.stringify(v)};`;
    const code = () => { const i = t.hv.getApplication('a').instance as any; return [i.version, i.v] };

    async function start(watch?: any) {
        t.writeApp('a', app('1'));
        t.writeApp('lib', lib('1'));
        t.writeConfig({ a: { source: 'a.ts', watch } });
        await t.hv.start();
        return t.inState('a', 'started');
    }

    it('turns on and off without a restart, covering files imported before', async () => {
        const first = await start({ source: false });
        t.writeConfig({ a: { source: 'a.ts', watch: { source: true } } });
        await t.hv.reloadConfig();
        expect(t.hv.getApplication('a')).toBe(first);

        t.writeApp('lib', lib('2'));
        await sleep(SETTLE);
        const second = await t.inState('a', 'started');
        expect(second).not.toBe(first);
        expect(code()).toEqual(['1', '2']);

        t.writeConfig({ a: { source: 'a.ts', watch: { source: false } } });
        await t.hv.reloadConfig();
        t.writeApp('lib', lib('3'));
        await sleep(SETTLE);
        expect(t.hv.getApplication('a')).toBe(second);
    }, 20000);

    it('hold and resume over the control socket: many saves, one restart', async () => {
        const first = await start();
        await controlRequest(t.wd, 'apps.hold', {});
        t.writeApp('a', app('2'));
        t.writeApp('lib', lib('2'));
        await sleep(SETTLE);
        expect(t.hv.getApplication('a')).toBe(first);
        expect(first.heldRestart).toMatchObject({ cause: 'source_change' });

        expect(await controlRequest(t.wd, 'apps.resume', {})).toEqual({ restarted: ['a'], still_held: false });
        await sleep(500);
        await t.inState('a', 'started');
        expect(t.hv.getApplication('a')).not.toBe(first);
        expect(code()).toEqual(['2', '2']);
    }, 20000);
});
