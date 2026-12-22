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
            bumped: 5,
        });
    }, 40000);

    it('runs its constructor, initialize() and shutdown() as the current plugin', async () => {
        write(wd, {
            'typedaemon_config.ts': `
                export default {
                    dashboard: { port: 0 },
                    sentry: { system_dsn: null },
                    plugins: { probe: { type: "probe", source: "./plugins/probe.ts" } },
                    apps: {},
                };
            `,
            'plugins/probe.ts': `
                import { Plugin, definePlugin, current } from "typedaemon/plugin";
                export class ProbePlugin extends Plugin {
                    seen: Record<string, unknown> = { construct: current.plugin };
                    async initialize() { this.seen.initialize = current.plugin }
                    async shutdown() { this.seen.shutdown = current.plugin }
                    configuration_updated() { }
                }
                export default definePlugin({ load: () => ProbePlugin });
            `,
            'check.ts': `
                export default async (hv) => {
                    const inst = hv.getPlugin("probe");
                    const { seen } = inst.instance;
                    await inst._shutdown();
                    return {
                        state: inst.state,
                        construct: seen.construct === inst,
                        initialize: seen.initialize === inst,
                        shutdown: seen.shutdown === inst,
                    };
                };
            `,
        });

        expect(await runNodeHypervisor(wd, path.join(wd, 'check.ts'))).toEqual({
            state: 'stopped',
            construct: true,
            initialize: true,
            shutdown: true,
        });
    }, 40000);
});

describe('a plugin package, in a real daemon', () => {
    let wd: string;
    beforeEach(() => { wd = fs.mkdtempSync(path.join(os.tmpdir(), 'td-package-plugin-')) });
    afterEach(() => fs.rmSync(wd, { recursive: true, force: true }));

    it('loads from the config dir\'s node_modules; it, its dependencies and apps importing it share the daemon\'s instances', async () => {
        const pkg = 'node_modules/td-plugin-counter';
        write(wd, {
            'typedaemon_config.ts': `
                export default {
                    dashboard: { port: 0 },
                    sentry: { system_dsn: null },
                    plugins: {
                        http: { type: "http", port: 0 },
                        counter: { type: "td-plugin-counter", start: 3 },
                    },
                    apps: { a: { source: "./a.ts" } },
                };
            `,
            [`${pkg}/package.json`]: JSON.stringify({
                name: 'td-plugin-counter', version: '1.0.0', main: 'index.js',
                peerDependencies: { typedaemon: '*' }, dependencies: { 'counter-base': '1.0.0' },
            }),
            [`${pkg}/index.js`]: `
                const { definePlugin } = require("typedaemon/plugin");
                const { CounterBase } = require("counter-base");
                const td = require("@td");
                class CounterPlugin extends CounterBase {
                    seen = { td, sdk: require("typedaemon/plugin") };
                    async initialize() { this.value = this.config.start ?? 0 }
                    configuration_updated() { }
                }
                exports.default = definePlugin({ load: () => CounterPlugin });
            `,
            [`${pkg}/api.js`]: `exports.shared = { name: "shared" };`,
            // A transitive dependency, with its own (stale) copy of typedaemon installed next to it
            [`${pkg}/node_modules/counter-base/package.json`]: JSON.stringify({ name: 'counter-base', version: '1.0.0', main: 'index.js' }),
            [`${pkg}/node_modules/counter-base/index.js`]: `
                const { Plugin } = require("typedaemon/plugin");
                class CounterBase extends Plugin { value = 0; bump() { return this.value += 2 } }
                exports.CounterBase = CounterBase;
                exports.sdk = require("typedaemon/plugin");
            `,
            [`${pkg}/node_modules/typedaemon/package.json`]: JSON.stringify({ name: 'typedaemon', version: '0.0.1', main: 'index.js' }),
            [`${pkg}/node_modules/typedaemon/index.js`]: `throw new Error("stale typedaemon copy loaded")`,
            [`${pkg}/node_modules/typedaemon/plugin.js`]: `throw new Error("stale typedaemon copy loaded")`,
            'a.ts': `
                import { shared } from "td-plugin-counter/api";
                export default class A { shared = shared }
            `,
            'check.ts': `
                import * as sdk from "typedaemon/plugin";
                import * as td from "@td";
                import { Plugin } from "typedaemon/plugin";
                import { shared } from "td-plugin-counter/api";
                import { sdk as baseSdk } from "td-plugin-counter/node_modules/counter-base";
                export default async (hv) => {
                    const inst = hv.getPlugin("counter");
                    const plugin = inst.instance;
                    let app;
                    for (let i = 0; i < 100 && (app = hv.getApplication("a"))?.state != "started"; i++) await new Promise(r => setTimeout(r, 50));
                    return {
                        state: inst.state,
                        appState: app?.state,
                        isDaemonPlugin: plugin instanceof Plugin,
                        sameSdk: plugin.seen.sdk === sdk,
                        sameSdkInDependency: baseSdk === sdk,
                        sameTd: plugin.seen.td === td,
                        appSharesPackage: app?.instance?.shared === shared,
                        bumped: plugin.bump(),
                    };
                };
            `,
        });

        expect(await runNodeHypervisor(wd, path.join(wd, 'check.ts'))).toEqual({
            state: 'started',
            appState: 'started',
            isDaemonPlugin: true,
            sameSdk: true,
            sameSdkInDependency: true,
            sameTd: true,
            appSharesPackage: true,
            bumped: 5,
        });
    }, 40000);
});
