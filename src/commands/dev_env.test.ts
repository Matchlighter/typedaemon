import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

jest.mock('../hypervisor/logging', () => ({ ...jest.requireActual('../hypervisor/logging'), createDomainLogger: () => ({ logMessage() { }, close() { } }), setFallbackLogger: jest.fn() }));

import { UtilityHypervisor } from '../hypervisor/hypervisor';
import { syncDevEnv } from './dev_env';

describe('syncDevEnv', () => {
    let wd: string;
    const ops = () => path.join(wd, '.typedaemon');
    const types = () => path.join(ops(), 'node_modules');
    const manifest = () => JSON.parse(fs.readFileSync(path.join(types(), '.td-types.json'), 'utf8'));
    const sync = () => syncDevEnv(wd);

    beforeEach(() => {
        jest.spyOn(console, 'log').mockImplementation(() => { });
        wd = fs.mkdtempSync(path.join(os.tmpdir(), 'td-devenv-'));
        fs.writeFileSync(path.join(wd, 'typedaemon_config.json'), JSON.stringify({ apps: { demo: { source: 'demo.ts' } } }));
        fs.writeFileSync(path.join(wd, 'demo.ts'), 'export default class Demo { }');
    });
    afterEach(() => fs.rmSync(wd, { recursive: true, force: true }));

    it('generates the tsconfig and app registry, and copies type definitions (only .d.ts and package.json) with a version manifest', async () => {
        await sync();
        const tsconfig = JSON.parse(fs.readFileSync(path.join(ops(), 'gen.tsconfig.json'), 'utf8'));
        expect(tsconfig.compilerOptions).toBeDefined();
        const registry = fs.readdirSync(ops()).filter(f => /^gen\..*\.d\.ts$/.test(f)).map(f => fs.readFileSync(path.join(ops(), f), 'utf8'));
        expect(registry.some(c => c.includes('"demo.ts"'))).toBe(true);
        const m = manifest();
        expect(Object.keys(m)).toEqual(expect.arrayContaining(['typedaemon']));
        for (const pkg of Object.keys(m)) {
            expect(fs.existsSync(path.join(types(), pkg, 'package.json'))).toBe(true);
        }
        const stray: string[] = [];
        const walk = (dir: string) => {
            for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                const p = path.join(dir, e.name);
                if (e.isDirectory()) { if (e.name === 'node_modules') stray.push(p); else walk(p) }
                else if (!e.name.endsWith('.d.ts') && e.name !== 'package.json' && e.name !== '.td-types.json') stray.push(p);
            }
        };
        walk(types());
        expect(stray).toEqual([]);
    });

    it('leaves current packages alone, re-copies one whose version changed, and drops unwanted ones', async () => {
        await sync();
        const keep = path.join(types(), 'typedaemon', 'keep.d.ts');
        fs.writeFileSync(keep, '');
        await sync();
        expect(fs.existsSync(keep)).toBe(true);

        const m = manifest();
        m['typedaemon'] = '0.0.0-old';
        m['ghost'] = '1.0.0';
        fs.mkdirSync(path.join(types(), 'ghost'));
        fs.writeFileSync(path.join(types(), '.td-types.json'), JSON.stringify(m));
        await sync();
        expect(fs.existsSync(keep)).toBe(false);
        expect(manifest()['typedaemon']).not.toBe('0.0.0-old');
        expect(manifest()['ghost']).toBeUndefined();
        expect(fs.existsSync(path.join(types(), 'ghost'))).toBe(false);
    });

    it('starts clean when the manifest is missing or corrupt', async () => {
        await sync();
        fs.writeFileSync(path.join(types(), 'leftover.txt'), 'x');
        fs.writeFileSync(path.join(types(), '.td-types.json'), '{ nope');
        await sync();
        expect(fs.existsSync(path.join(types(), 'leftover.txt'))).toBe(false);
        expect(Object.keys(manifest())).toEqual(expect.arrayContaining(['typedaemon']));
    });

    it('accepts an already-started hypervisor and leaves it running', async () => {
        const hv = new UtilityHypervisor({ working_directory: wd });
        await hv.start();
        await syncDevEnv(hv);
        expect(fs.existsSync(path.join(types(), '.td-types.json'))).toBe(true);
        await hv.shutdown();
    });
});
