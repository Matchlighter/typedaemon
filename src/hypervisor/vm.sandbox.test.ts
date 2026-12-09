import * as fs from 'fs';
import * as path from 'path';

import { useRealHypervisor } from '../../test/helpers/real_hypervisor';
import { ApplicationInstance } from './application_instance';

/** What apps can and cannot see from inside the sandbox VM, with real files */
describe('application sandbox VM', () => {
    const t = useRealHypervisor();

    /** Run `code` as an app (script mode: the module itself is the app); returns the app and its module exports */
    async function runApp(code: string, files: Record<string, string> = {}) {
        for (const [name, content] of Object.entries(files)) {
            fs.mkdirSync(path.dirname(path.join(t.wd, name)), { recursive: true });
            fs.writeFileSync(path.join(t.wd, name), content);
        }
        t.writeApp('sbx', code);
        t.writeConfig({ sbx: { source: 'sbx.ts' } });
        await t.hv.start();
        const app = await t.inState('sbx', 'started', 'dead');
        return { app, exports: app.appModule };
    }

    it('transpiles TypeScript, including decorators-free class syntax and types', async () => {
        const { exports } = await runApp(`
            interface Shape { n: number }
            const s: Shape = { n: 2 };
            export const doubled: number = s.n * 2;`);
        expect(exports.doubled).toBe(4);
    });

    it('keeps host process capabilities (exit, binding, mainModule) out of the sandbox', async () => {
        const { app, exports } = await runApp(`
            export const isTd = (globalThis as any).IS_TYPEDAEMON_VM;
            const probe = (code: string) => { try { return String((0, eval)(code)) } catch (e) { return "blocked" } };
            export const hostMain = probe("typeof process.mainModule");
            export const bindingFn = probe("typeof process.binding");
            export const exitFn = probe("typeof process.exit");`);
        expect(app.state).toBe('started');
        expect(exports.isTd).toBe(true);
        for (const k of ['hostMain', 'bindingFn', 'exitFn']) expect(['undefined', 'blocked']).toContain(exports[k]);
    });

    it('routes console output into the app log at the matching level', async () => {
        const log = jest.spyOn(ApplicationInstance.prototype, 'logClientMessage');
        await runApp(`console.log("a"); console.warn("b"); console.error("c"); console.debug("d");`);
        const calls = log.mock.calls.filter(([level]) => ['info', 'warn', 'error', 'debug'].includes(level as string));
        expect(calls).toEqual(expect.arrayContaining([['info', 'a'], ['warn', 'b'], ['error', 'c'], ['debug', 'd']]));
    });

    it('lets apps use Node builtins', async () => {
        const { exports } = await runApp(`
            import * as path from "path";
            export const joined = path.join("a", "b");`);
        expect(exports.joined).toBe(path.join('a', 'b'));
    });

    it('loads relative TypeScript, JSON and YAML modules', async () => {
        const { app, exports } = await runApp(`
            import { helper } from "./lib/helper";
            import data from "./lib/data.json";
            import conf from "./lib/conf.yaml";
            export const result = { helper: helper(2), data, conf };`, {
            'lib/helper.ts': 'export const helper = (n: number) => n + 1;',
            'lib/data.json': '{ "a": 1, /* json5 comment */ b: [2] }',
            'lib/conf.yaml': 'name: x\nitems:\n  - 1\n  - 2\n',
        });
        expect(app.lastError).toBeUndefined();
        expect(exports.result).toMatchObject({ helper: 3, data: { a: 1, b: [2] }, conf: { name: 'x', items: [1, 2] } });
    });

    it('notes each file an app loads as a dependency to watch for changes', async () => {
        const mark = jest.spyOn(ApplicationInstance.prototype, 'markFileDependency');
        await runApp(`import { x } from "./dep"; export const y = x;`, { 'dep.ts': 'export const x = 1;' });
        const files = mark.mock.calls.map(([f]) => f);
        expect(files).toEqual(expect.arrayContaining([path.join(t.wd, 'sbx.ts'), path.join(t.wd, 'dep.ts')]));
    });

    it('an app that cannot resolve an import goes dead with that error', async () => {
        const { app } = await runApp(`import "./not-here";`);
        expect(app.state).toBe('dead');
        expect(app.lastError?.message).toMatch(/not-here/);
    });

    it('clears the app\'s timers when it stops, so none run afterward', async () => {
        const { app } = await runApp(`
            export let ticks = 0;
            setInterval(() => { ticks++ }, 1);`);
        const mod = app.appModule;
        await t.hv.stopApplication('sbx');
        const at = mod.ticks;
        await new Promise(r => setImmediate(r));
        await new Promise(r => setImmediate(r));
        expect(mod.ticks).toBe(at);
    });

    it('apps do not share module state or globals', async () => {
        t.writeApp('one', `(globalThis as any).shared = 1; export const seen = (globalThis as any).shared;`);
        t.writeApp('two', `export const seen = (globalThis as any).shared;`);
        t.writeConfig({ one: { source: 'one.ts' }, two: { source: 'two.ts' } });
        await t.hv.start();
        const [one, two] = await Promise.all([t.inState('one', 'started'), t.inState('two', 'started')]);
        expect(one.appModule.seen).toBe(1);
        expect(two.appModule.seen).toBeUndefined();
    });
});
