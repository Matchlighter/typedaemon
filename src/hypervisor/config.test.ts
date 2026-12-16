import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { debounce } from '@matchlighter/common_library/limit';

import { mapStackTrace } from '../app_transformer/source_maps';
import { ConfigLoadError, readConfigFile } from './config';

function tmpdir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'td-config-'));
}

function write(dir: string, files: Record<string, string>) {
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), content);
    }
}

describe('readConfigFile', () => {
    it('follows relative imports of TS, YAML and JSON files (and directory indexes)', async () => {
        const dir = tmpdir();
        write(dir, {
            'typedaemon_config.ts': `
                import type { Configuration } from "@td";
                import { announceApps } from "./config/announce";
                import plugins from "./config/plugins.yaml";
                const location = require("./config/location.json");
                export default async function (): Promise<Configuration> {
                    return { location, plugins, apps: { ...announceApps, misc: { source: "apps/misc" } } };
                }
            `,
            'config/announce/index.ts': `
                import { topics } from "../shared";
                export const announceApps = { router: { source: "apps/router", config: { topics } } };
            `,
            'config/shared.ts': `export const topics: string[] = ["a"];`,
            'config/plugins.yaml': `mqtt:\n  type: mqtt\n  host: localhost\n`,
            'config/location.json': `{ timezone: "UTC" }`,
        });

        const { config, files } = await readConfigFile(path.join(dir, 'typedaemon_config.ts'));
        expect(config).toEqual({
            location: { timezone: "UTC" },
            plugins: { mqtt: { type: "mqtt", host: "localhost" } },
            apps: {
                router: { source: "apps/router", config: { topics: ["a"] } },
                misc: { source: "apps/misc" },
            },
        });
        expect(files.sort()).toEqual([
            'config/announce/index.ts', 'config/location.json', 'config/plugins.yaml', 'config/shared.ts', 'typedaemon_config.ts',
        ].map(f => path.join(dir, f)).sort());
    });

    it('loads TypeDaemon imports (typedaemon/*, @td/*) from the running daemon', async () => {
        const dir = tmpdir();
        write(dir, {
            // Neither specifier resolves from the config dir; both name the daemon's runtime/util/func
            'typedaemon_config.ts': `
                import { debounce } from "@td/util/func";
                import * as viaPackage from "typedaemon/runtime/util/func";
                export default { debounce, same: debounce === viaPackage.debounce };
            `,
        });
        const { config } = await readConfigFile(path.join(dir, 'typedaemon_config.ts')) as any;
        expect(config.debounce).toBe(debounce);
        expect(config.same).toBe(true);
    });

    it('loads imported files afresh on every read', async () => {
        const dir = tmpdir();
        write(dir, {
            'typedaemon_config.ts': `import { apps } from "./apps"; export default { apps };`,
            'apps.ts': `export const apps = { a: { source: "a" } };`,
        });
        const file = path.join(dir, 'typedaemon_config.ts');
        expect((await readConfigFile(file)).config.apps).toEqual({ a: { source: "a" } });

        write(dir, { 'apps.ts': `export const apps = { b: { source: "b" } };` });
        expect((await readConfigFile(file)).config.apps).toEqual({ b: { source: "b" } });
    });

    it('still reads plain JSON and YAML config files', async () => {
        const dir = tmpdir();
        write(dir, { 'td.yaml': `apps:\n  a:\n    source: a\n`, 'td.json': `{ apps: { b: { source: "b" } } }` });
        expect((await readConfigFile(path.join(dir, 'td.yaml'))).config).toEqual({ apps: { a: { source: "a" } } });
        expect((await readConfigFile(path.join(dir, 'td.json'))).config).toEqual({ apps: { b: { source: "b" } } });
    });

    it('reports the files a failed read reached', async () => {
        const dir = tmpdir();
        write(dir, {
            'typedaemon_config.ts': `import { apps } from "./apps"; export default { apps };`,
            'apps.ts': `export const apps = {`,
        });
        const err = await readConfigFile(path.join(dir, 'typedaemon_config.ts')).catch(e => e);
        expect(err).toBeInstanceOf(ConfigLoadError);
        expect(err.files).toEqual([path.join(dir, 'typedaemon_config.ts'), path.join(dir, 'apps.ts')]);
    });

    it('source-maps stack traces of TS config files', async () => {
        const dir = tmpdir();
        const file = path.join(dir, 'typedaemon_config.ts');
        // Type-only lines vanish when transpiled, so an unmapped trace would point above line 7
        write(dir, {
            'typedaemon_config.ts': [
                `import type { Configuration } from "@td";`,
                `interface Unused {`,
                `    a: string;`,
                `    b: number;`,
                `}`,
                `export default async function (): Promise<Configuration> {`,
                `    throw new Error("boom");`,
                `}`,
            ].join("\n"),
        });
        const err = await readConfigFile(file).catch(e => e);
        expect(err).toBeInstanceOf(ConfigLoadError);
        const thrown = err.cause;
        expect(thrown.message).toBe("boom");
        expect(mapStackTrace(thrown).find(l => l.includes(file))).toContain(`${file}:7:`);
    });

    it('names a missing import', async () => {
        const dir = tmpdir();
        write(dir, { 'typedaemon_config.ts': `import { apps } from "./nope"; export default { apps };` });
        await expect(readConfigFile(path.join(dir, 'typedaemon_config.ts'))).rejects.toThrow(/Cannot find '.\/nope'/);
    });
});
