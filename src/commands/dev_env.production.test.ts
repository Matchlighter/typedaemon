import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// An installed (production) TypeDaemon: types come from TD_MODULES_PATH, and builds share package.json's version
const env = vi.hoisted(() => ({ modules: '', precise: 'edge-build1' }));

vi.mock('../common/util', async (importOriginal) => {
    const actual = await importOriginal<any>();
    return {
        ...actual,
        TD_DEVELOPER_MODE: false,
        get TD_MODULES_PATH() { return env.modules },
        get TD_VERSION_PRECISE() { return env.precise },
    };
});
vi.mock('../hypervisor/logging', async (importOriginal) => ({ ...await importOriginal<any>(), createDomainLogger: () => ({ logMessage() { }, close() { } }), setFallbackLogger: vi.fn() }));

import { syncDevEnv } from './dev_env';

describe('syncDevEnv (installed TypeDaemon)', () => {
    let wd: string;
    const types = () => path.join(wd, '.typedaemon', 'node_modules');
    const manifest = () => JSON.parse(fs.readFileSync(path.join(types(), '.td-types.json'), 'utf8'));
    const installTd = (marker: string) => {
        const pkg = path.join(env.modules, 'typedaemon');
        fs.mkdirSync(pkg, { recursive: true });
        fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'typedaemon', version: '0.7.1' }));
        fs.writeFileSync(path.join(pkg, 'index.d.ts'), marker);
    };

    beforeEach(() => {
        vi.spyOn(console, 'log').mockImplementation(() => { });
        wd = fs.mkdtempSync(path.join(os.tmpdir(), 'td-devenv-prod-'));
        env.modules = fs.mkdtempSync(path.join(os.tmpdir(), 'td-modules-'));
        fs.writeFileSync(path.join(wd, 'typedaemon_config.json'), JSON.stringify({ apps: {} }));
    });
    afterEach(() => {
        fs.rmSync(wd, { recursive: true, force: true });
        fs.rmSync(env.modules, { recursive: true, force: true });
    });

    it('re-copies typedaemon types for a new build with the same package.json version', async () => {
        env.precise = 'edge-build1';
        installTd('export declare const build: 1;');
        await syncDevEnv(wd);
        expect(manifest()['typedaemon']).toBe('edge-build1');

        env.precise = 'edge-build2';
        installTd('export declare const build: 2;');
        await syncDevEnv(wd);
        expect(manifest()['typedaemon']).toBe('edge-build2');
        expect(fs.readFileSync(path.join(types(), 'typedaemon', 'index.d.ts'), 'utf8')).toContain('build: 2');
    });
});
