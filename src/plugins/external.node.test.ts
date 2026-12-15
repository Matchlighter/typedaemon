import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { runNodeHypervisor } from '../../test/helpers/node_hypervisor';

function write(dir: string, files: Record<string, string>) {
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), content);
    }
}

// End to end in a plain Node process: plugin files `require` TypeDaemon through Node's module cache, as in production
describe('a local plugin file, in a real daemon', () => {
    let wd: string;
    beforeEach(() => { wd = fs.mkdtempSync(path.join(os.tmpdir(), 'td-local-plugin-')) });
    afterEach(() => fs.rmSync(wd, { recursive: true, force: true }));

    it('defines its type with the SDK and shares the daemon\'s instance of it', async () => {
        write(wd, {
            'typedaemon_config.ts': `
                import type { Configuration } from "@td";
                export default {
                    dashboard: { port: 0 },
                    sentry: { system_dsn: null },
                    plugins: {
                        http: { type: "http", port: 0 },
                        counter: { type: "counter", source: "./plugins/counter.ts", start: 3 },
                    },
                    apps: {},
                } satisfies Configuration;
            `,
            'plugins/counter.ts': `
                import * as sdk from "typedaemon/plugin";
                import { Plugin, definePlugin } from "typedaemon/plugin";
                import * as td from "@td";
                import { step } from "./step";

                interface CounterConfig { type: "counter"; start?: number }

                export class CounterPlugin extends Plugin<CounterConfig> {
                    value = 0;
                    seen = { sdk, td };
                    async initialize() { this.value = this.config.start ?? 0 }
                    bump() { return this.value += step }
                    configuration_updated() { }
                }

                export const counterPlugin = definePlugin<CounterConfig>({ load: () => CounterPlugin });
                export default counterPlugin;

                declare module "typedaemon/plugin" {
                    interface PluginRegistry { counter: sdk.PluginRegistration<typeof counterPlugin> }
                }
            `,
            'plugins/step.ts': `export const step: number = 2;`,
            'check.ts': `
                import * as sdk from "typedaemon/plugin";
                import * as td from "@td";
                import { Plugin } from "typedaemon/plugin";
                export default (hv) => {
                    const inst = hv.getPlugin("counter");
                    const plugin = inst.instance;
                    return {
                        state: inst.state,
                        isDaemonPlugin: plugin instanceof Plugin,
                        sameSdk: plugin.seen.sdk === sdk,
                        sameTd: plugin.seen.td === td,
                        sameCurrent: plugin.seen.sdk.current === sdk.current,
                        wrapper: plugin[sdk.HyperWrapper] === inst,
                        bumped: plugin.bump(),
                    };
                };
            `,
        });

        expect(await runNodeHypervisor(wd, path.join(wd, 'check.ts'))).toEqual({
            state: 'started',
            isDaemonPlugin: true,
            sameSdk: true,
            sameTd: true,
            sameCurrent: true,
            wrapper: true,
            bumped: 5,
        });
    }, 40000);
});
