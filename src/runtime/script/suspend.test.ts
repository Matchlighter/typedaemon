import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';

const app: any = {};
vi.mock('../../hypervisor/current', () => ({ current: { get application() { return app; } } }));
vi.mock('../../hypervisor/logging', () => ({ logMessage: vi.fn(), logPluginClientMessage: vi.fn() }));

import { flushPluginAnnotations } from '../../plugins/base';
import { script } from './index';
import { ResumableScriptStoreManager } from './resumable';

function setupApp() {
    const locals = new Map();
    Object.assign(app, {
        operating_directory: fs.mkdtempSync(path.join(os.tmpdir(), 'script-suspend-')),
        cleanups: { append: vi.fn() },
        getLocalStore: (k: any, f: () => any) => { if (!locals.has(k)) locals.set(k, f()); return locals.get(k); },
        scripts: { define: vi.fn(), attach: vi.fn(), detach: vi.fn() },
    });
}

/** Decorate a method the way TS does, and run its initializers against `instance` */
function decorateMethod(options: any, name: string) {
    const initializers: Function[] = [];
    const context = { kind: 'method', name, addInitializer: (f: Function) => initializers.push(f) } as any;
    script(options)(function* () { }, context);
    const instance = {};
    initializers.forEach(f => f.call(instance));
    return instance;
}

describe("script({ shutdown: 'suspend' })", () => {
    beforeEach(setupApp);

    it('defines its sub-store when the application flushes plugin annotations', async () => {
        const instance = decorateMethod({ mode: 'single', shutdown: 'suspend' }, 'my_script');
        await flushPluginAnnotations(instance);
        expect(() => ResumableScriptStoreManager.current().lookupStore('my_script', '-')).not.toThrow();
    });
});
