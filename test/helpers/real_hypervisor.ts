/**
 * Import (first) to boot a real Hypervisor over real app files in a temp dir (sandbox VM and all), with the parts that
 * touch the outside world stubbed: logging files, Sentry, package installs, the dashboard listener and process signal handlers.
 * Use `useRealHypervisor()` inside a `describe`.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

vi.mock('../../src/hypervisor/logging', async (importOriginal) => ({ ...await importOriginal<any>(), createDomainLogger: () => ({ logMessage() { }, close() { } }), setFallbackLogger: vi.fn() }));
vi.mock('../../src/hypervisor/sentry', () => ({ captureExceptionWithSourceMaps: vi.fn(), configureSentry: vi.fn(), registerPluginSentry: vi.fn(() => ({ update: vi.fn(), dispose: vi.fn() })) }));
vi.mock('../../src/hypervisor/packages', () => ({ installChangedDependencies: vi.fn(async () => { }), installConfigDependencies: vi.fn(async () => { }) }));
vi.mock('../../src/dashboard/listener', () => ({ startDashboardListener: vi.fn(async () => ({ port: 0, dispose: async () => { } })) }));

import type { ApplicationInstance } from '../../src/hypervisor/application_instance';
import { Hypervisor } from '../../src/hypervisor/hypervisor';

/** `watching`: watch config and source files as in production (default off) */
export function useRealHypervisor({ watching = false }: { watching?: boolean } = {}) {
    const ctx = {
        /** The temp config directory; app sources live directly in it */
        wd: '',
        hv: undefined as unknown as Hypervisor,
        /** Write an app source file `<name>.ts` */
        writeApp(name: string, code: string) { fs.writeFileSync(path.join(ctx.wd, `${name}.ts`), code) },
        /** Rewrite the config file (http plugin is pinned to an ephemeral port) */
        writeConfig(apps: Record<string, any>) {
            fs.writeFileSync(path.join(ctx.wd, 'typedaemon_config.json'), JSON.stringify({ apps, plugins: { http: { type: 'http', port: 0 } } }));
        },
        /** Resolves once app `id` has a live instance in one of `states` */
        inState(id: string, ...states: string[]) {
            return new Promise<ApplicationInstance>(resolve => {
                const check = () => {
                    const inst = ctx.hv.getApplication(id);
                    if (inst && states.includes(inst.state)) { ctx.hv.off('app_lifecycle', check); resolve(inst); return true }
                };
                if (!check()) ctx.hv.on('app_lifecycle', check);
            });
        },
    };

    beforeEach(() => {
        vi.spyOn(process, 'on').mockImplementation((() => process) as any);
        ctx.wd = fs.mkdtempSync(path.join(os.tmpdir(), 'td-hv-'));
        ctx.hv = new Hypervisor({ working_directory: ctx.wd, no_watching: !watching });
    });

    afterEach(async () => {
        await ctx.hv.shutdown();
        fs.rmSync(ctx.wd, { recursive: true, force: true });
    });

    return ctx;
}
