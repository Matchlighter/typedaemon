import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { localPluginSource, packagePluginSource, pluginDefinitionFromModule } from './external';
import { PluginLoadError } from './resolver';

function tmpdir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'td-plugin-src-'));
}

function write(dir: string, files: Record<string, string>) {
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), content);
    }
}

// Plugin files here avoid TypeDaemon imports: under vitest the daemon isn't in Node's module cache (see external.node.test.ts)
const PLUGIN_TS = `
    import { greeting } from "./lib/greeting";
    function tag(_v: any, ctx: ClassFieldDecoratorContext) { ctx.addInitializer(function () { (this as any).tagged = String(ctx.name) }) }
    class Hello {
        @tag accessor name: string = "x";
        greet() { return greeting }
    }
    export default { manifest: { internalKeyPrefixes: ["hello:"] }, load: () => Hello };
`;

describe('localPluginSource', () => {
    it('loads a TS plugin file (relative imports, standard decorators) relative to the base directory', async () => {
        const dir = tmpdir();
        write(dir, { 'plugins/hello.ts': PLUGIN_TS, 'plugins/lib/greeting.ts': `export const greeting: string = "hi";` });

        const res = await localPluginSource(() => dir).resolve({ source: './plugins/hello.ts' });
        const Hello = await res!.definition.load() as any;
        const hello = new Hello();
        expect(hello.greet()).toBe('hi');
        expect(hello.tagged).toBe('name');
        expect(res!.definition.manifest).toEqual({ internalKeyPrefixes: ['hello:'] });
        expect(res!.files).toEqual([path.join(dir, 'plugins/hello.ts'), path.join(dir, 'plugins/lib/greeting.ts')]);
    });

    it('finds the file without an extension, or a directory index', async () => {
        const dir = tmpdir();
        write(dir, { 'a.js': `module.exports = { load: () => class A {} };`, 'b/index.ts': `export default { load: () => class B {} };` });
        const src = localPluginSource(() => dir);
        expect((await (await src.resolve({ source: 'a' }))!.definition.load()).name).toBe('A');
        expect((await (await src.resolve({ source: './b' }))!.definition.load()).name).toBe('B');
    });

    it('loads afresh on each resolve, so a restart sees edits', async () => {
        const dir = tmpdir();
        const src = localPluginSource(() => dir);
        write(dir, { 'p.ts': `import { v } from "./v"; export default { load: () => class { v = v } };`, 'v.ts': `export const v = 1;` });
        const first = new ((await src.resolve({ source: 'p.ts' }))!.definition.load() as any)();
        write(dir, { 'v.ts': `export const v = 2;` });
        const second = new ((await src.resolve({ source: 'p.ts' }))!.definition.load() as any)();
        expect([first.v, second.v]).toEqual([1, 2]);
    });

    it('does not handle entries without `source`', async () => {
        expect(await localPluginSource(() => '/').resolve({ type: 'mqtt' })).toBeUndefined();
    });

    it('a missing file is a clear error', async () => {
        const dir = tmpdir();
        const err = await Promise.resolve().then(() => localPluginSource(() => dir).resolve({ source: './nope.ts' })).catch(e => e);
        expect(err).toBeInstanceOf(PluginLoadError);
        expect(err.message).toContain(`Plugin source "./nope.ts" not found`);
        expect(err.files).toEqual([]);
    });

    it.each([
        ['no definition export', { 'p.ts': `export const x = 1;` }, /p\.ts does not export a plugin definition/],
        ['a failing import', { 'p.ts': `import "./broken"; export default { load: () => class {} };`, 'broken.ts': `throw new Error("kaboom")` }, /Failed to load plugin source .*p\.ts: kaboom/],
        ['a syntax error', { 'p.ts': `export default {` }, /Failed to load plugin source .*p\.ts/],
    ])('%s is a clear error naming the files it got to', async (_n, files, message) => {
        const dir = tmpdir();
        write(dir, files);
        const err = await Promise.resolve().then(() => localPluginSource(() => dir).resolve({ source: 'p.ts' })).catch(e => e);
        expect(err).toBeInstanceOf(PluginLoadError);
        expect(err.message).toMatch(message);
        expect(err.files).toEqual(Object.keys(files).map(f => path.join(dir, f)));
    });
});

describe('packagePluginSource', () => {
    const pkg = (name: string, files: Record<string, string>, json: object = {}) => ({
        [`node_modules/${name}/package.json`]: JSON.stringify({ name, version: '1.0.0', main: 'index.js', ...json }),
        ...Object.fromEntries(Object.entries(files).map(([f, c]) => [`node_modules/${name}/${f}`, c])),
    });

    it('loads the plugin type an installed package (plain or scoped) exports, and names it as the hosted package', async () => {
        const dir = tmpdir();
        write(dir, {
            ...pkg('td-plugin-hello', { 'index.js': `const { greeting } = require("greeter"); exports.default = { load: () => class Hello { greet() { return greeting } } };` }),
            'node_modules/td-plugin-hello/node_modules/greeter/index.js': `exports.greeting = "hi";`,
            ...pkg('@acme/td-plugin', { 'lib/main.js': `module.exports = { load: () => class Acme {} };` }, { main: 'lib/main.js' }),
        });
        const src = packagePluginSource(() => dir);

        const hello = await src.resolve({ type: 'td-plugin-hello' });
        expect(new (await hello!.definition.load() as any)().greet()).toBe('hi');
        expect(hello!.files).toBeUndefined();
        expect(hello!.hostedPackage).toBe('td-plugin-hello');
        const acme = await src.resolve({ type: '@acme/td-plugin' });
        expect((await acme!.definition.load()).name).toBe('Acme');
        expect(acme!.hostedPackage).toBe('@acme/td-plugin');
    });

    it('leaves entries with `source`, or types that are no package name, to other sources', async () => {
        const dir = tmpdir();
        write(dir, pkg('p', { 'index.js': `module.exports = { load: () => class {} };` }));
        const src = packagePluginSource(() => dir);
        expect(await src.resolve({ type: 'p', source: './p.ts' })).toBeUndefined();
        for (const type of [null, undefined, '../p', '/abs', 'node_modules/p', 'Has Space']) {
            expect(await src.resolve({ type })).toBeUndefined();
        }
    });

    it('a package that is not installed in the config directory is not resolved, with a hint', async () => {
        const dir = tmpdir();
        const src = packagePluginSource(() => dir);
        expect(await src.resolve({ type: 'td-plugin-nope' })).toBeUndefined();
        expect(src.unresolvedHint!({ type: 'td-plugin-nope' })).toBe(`no package "td-plugin-nope" is installed in ${path.join(dir, 'node_modules')} (add it to \`dependencies\`)`);
        expect(src.unresolvedHint!({ type: 'nope', source: './x.ts' })).toBeUndefined();
        expect(src.unresolvedHint!({ type: '../x' })).toBeUndefined();
    });

    it.each([
        ['exports no definition', { 'index.js': `exports.x = 1;` }, /td-plugin-bad does not export a plugin definition/],
        ['throws when loaded', { 'index.js': `throw new Error("kaboom")` }, /Failed to load plugin package "td-plugin-bad": kaboom/],
    ])('a package that %s is a clear error', async (_n, files, message) => {
        const dir = tmpdir();
        write(dir, pkg('td-plugin-bad', files));
        const err = await Promise.resolve().then(() => packagePluginSource(() => dir).resolve({ type: 'td-plugin-bad' })).catch(e => e);
        expect(err).toBeInstanceOf(PluginLoadError);
        expect(err.message).toMatch(message);
    });

    it('a failed load names the files a fix touches, and leaves nothing cached so the fix loads afresh', async () => {
        const dir = tmpdir();
        write(dir, pkg('td-plugin-bad', { 'index.js': `require("./lib"); module.exports = { load: () => class {} };`, 'lib.js': `exports.ok = 1;` }));
        const src = packagePluginSource(() => dir);
        write(dir, { 'node_modules/td-plugin-bad/lib.js': `throw new Error("v1")` });
        const err = await Promise.resolve().then(() => src.resolve({ type: 'td-plugin-bad' })).catch(e => e);
        expect(err).toBeInstanceOf(PluginLoadError);
        expect(err.package).toBe('td-plugin-bad');
        const root = fs.realpathSync(path.join(dir, 'node_modules/td-plugin-bad'));
        expect(err.files.map((f: string) => fs.realpathSync(f))).toEqual([path.join(root, 'package.json'), path.join(root, 'index.js')]);

        write(dir, { 'node_modules/td-plugin-bad/lib.js': `exports.ok = 2;` });
        expect(await src.resolve({ type: 'td-plugin-bad' })).toBeDefined();
    });

    // No fix-then-load step: Node caches package.json for the life of the process, so fixing `exports` needs a daemon restart
    it('a package whose `exports` the loader cannot resolve (only an `import` condition) watches its package.json', async () => {
        const dir = tmpdir();
        write(dir, pkg('td-plugin-esm', { 'index.mjs': `export default { load: () => class {} };` }, { exports: { import: './index.mjs' } }));
        const err = await Promise.resolve().then(() => packagePluginSource(() => dir).resolve({ type: 'td-plugin-esm' })).catch(e => e);
        expect(err).toBeInstanceOf(PluginLoadError);
        expect(err.package).toBe('td-plugin-esm');
        expect(err.files).toEqual([path.join(dir, 'node_modules/td-plugin-esm/package.json')]);
    });

    it('warns when the package depends on its own copy of TypeDaemon instead of a peerDependency', async () => {
        const dir = tmpdir();
        const def = { 'index.js': `module.exports = { load: () => class {} };` };
        write(dir, {
            ...pkg('ok', def, { peerDependencies: { typedaemon: '>=0.9' } }),
            ...pkg('bundled', def, { dependencies: { typedaemon: '*' } }),
        });
        const src = packagePluginSource(() => dir);
        expect((await src.resolve({ type: 'ok' }))!.warnings).toBeUndefined();
        expect((await src.resolve({ type: 'bundled' }))!.warnings).toEqual([`Plugin package "bundled" lists typedaemon in \`dependencies\`; make it a peerDependency (the running daemon's copy is used either way)`]);
    });
});

describe('pluginDefinitionFromModule'
, () => {
    const def = { load: () => class { } };
    it('takes the default export, or the module itself', () => {
        expect(pluginDefinitionFromModule({ default: def }, 'm')).toBe(def);
        expect(pluginDefinitionFromModule(def, 'm')).toBe(def);
    });
    it('rejects anything else', () => {
        expect(() => pluginDefinitionFromModule({ default: class { } }, 'my-plugin')).toThrow(/my-plugin does not export a plugin definition/);
        expect(() => pluginDefinitionFromModule(undefined, 'm')).toThrow(PluginLoadError);
    });
});
