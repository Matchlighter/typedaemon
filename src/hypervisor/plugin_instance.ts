import * as path from "path";
import chalk from "chalk";
import deepEqual from "deep-eql";

import { PluginConfiguration } from "../hypervisor/config_plugin";
import { BaseInstance, InstanceLogConfig } from "../hypervisor/managed_apps";
import { Plugin } from "../plugins/base";
import { registerPluginManifest } from "../plugins/definition";
import { configChangeHandler } from "./managed_config_events";

export class PluginInstance extends BaseInstance<PluginConfiguration, Plugin> {
    get kind() { return "plugin" as const }

    protected loggerOptions(): InstanceLogConfig {
        const lopts = this.options.logging;
        const file = lopts.file && path.resolve(this.hypervisor.working_directory, lopts.file);
        return {
            tag: chalk.blueBright`Plugin: ${this.id}`,
            source: { kind: 'plugin', id: this.id },
            manager: { file, level: lopts?.level },
            user: { file, level: lopts?.level },
        }
    }

    async _start() {
        this.transitionState("starting");

        const definition = await this.hypervisor.pluginResolver.resolve(this.options, this.id);
        registerPluginManifest(definition);
        const PluginClass = await definition.load();
        this._instance = new PluginClass(this);

        // Self-watch for config changes
        if (this.options.watch?.config) {
            const handler = configChangeHandler(this, async ({ handle, invoke_client_handler, ncfg, ocfg }) => {
                await handle("logging", () => {
                    this.options.logging = ncfg.logging;
                    this._updateLogConfig();
                });

                await invoke_client_handler(ncfg, ocfg);
            });
            const disposer = this.hypervisor.watchConfigEntry<PluginConfiguration>(`plugins.${this.id}`, handler);
            this.cleanups.append(disposer);
        }

        this.cleanups.append(() => this.instance.shutdown?.());
        await this.instance?.initialize();

        this.transitionState('started');
    }
}
