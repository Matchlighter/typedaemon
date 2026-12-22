import * as fs from 'fs';
import * as path from 'path';

import { useRealHypervisor } from '../../test/helpers/real_hypervisor';
import { registerPluginSentry } from './sentry';

const AUTHOR = 'https://k@o0.ingest.sentry.io/3';

// Plugin files avoid TypeDaemon imports: under vitest the daemon isn't in Node's module cache (see plugins/external.node.test.ts)
const pluginSource = `
    class Probe {
        constructor(readonly instance: any) { }
        async initialize() { }
        configuration_updated() { }
    }
    export default { load: () => Probe, manifest: { sentry_dsn: ${JSON.stringify(AUTHOR)} } };
`;

describe('plugin Sentry routing', () => {
    // Watching: plugins apply config changes only with `watch.config`, which `no_watching` forces off
    const t = useRealHypervisor({ watching: true });
    const register = vi.mocked(registerPluginSentry);

    const writeConfig = (probe: object) => fs.writeFileSync(path.join(t.wd, 'typedaemon_config.json'), JSON.stringify({
        apps: {}, plugins: { http: { type: 'http', port: 0 }, probe: { source: './probe.ts', watch: { config: true }, ...probe } },
    }));

    beforeEach(() => {
        register.mockClear();
        fs.writeFileSync(path.join(t.wd, 'probe.ts'), pluginSource);
    });

    const registration = (id: string) => {
        const i = register.mock.calls.findIndex(c => c[0] === id);
        return { source: register.mock.calls[i]?.[1], handle: register.mock.results[i]?.value as ReturnType<typeof registerPluginSentry> };
    };

    it('registers each plugin on start: built-in or external, the author\'s DSN, the user\'s sentry_dsn', async () => {
        writeConfig({ sentry_dsn: null });
        await t.hv.start();
        await vi.waitFor(() => expect(t.hv.getPlugin('probe')?.state).toBe('started'));
        expect(registration('probe').source).toEqual({ builtin: false, author_dsn: AUTHOR, sentry_dsn: null });
        expect(registration('http').source).toEqual({ builtin: true, author_dsn: undefined, sentry_dsn: undefined });
    });

    it('re-routes on a sentry_dsn change without a restart, and disposes on stop', async () => {
        writeConfig({});
        await t.hv.start();
        await vi.waitFor(() => expect(t.hv.getPlugin('probe')?.state).toBe('started'));
        const { handle } = registration('probe');
        const instance = t.hv.getPlugin('probe');

        writeConfig({ sentry_dsn: 'https://k@o0.ingest.sentry.io/4' });
        await t.hv.reloadConfig();
        await vi.waitFor(() => expect(handle.update).toHaveBeenCalledWith({ builtin: false, author_dsn: AUTHOR, sentry_dsn: 'https://k@o0.ingest.sentry.io/4' }));
        expect(t.hv.getPlugin('probe')).toBe(instance);
        expect(handle.dispose).not.toHaveBeenCalled();

        fs.writeFileSync(path.join(t.wd, 'typedaemon_config.json'), JSON.stringify({ apps: {}, plugins: { http: { type: 'http', port: 0 } } }));
        await t.hv.reloadConfig();
        await vi.waitFor(() => expect(handle.dispose).toHaveBeenCalled());
    });
});
