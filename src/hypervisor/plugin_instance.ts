import * as path from "path";
import chalk from "chalk";
import deepEqual from "deep-eql";

import { debounce } from "@matchlighter/common_library/limit";

import { watchFile } from "../common/util";
import { PluginConfiguration } from "../hypervisor/config_plugin";
import { BaseInstance, InstanceLogConfig } from "../hypervisor/managed_apps";
import { Plugin } from "../plugins/base";
import { registerPluginManifest } from "../plugins/definition";
import { PluginLoadError, type PluginResolution } from "../plugins/resolver";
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
        try {
            await this._startUnguarded();
        } catch (ex) {
            // Same as apps: "mostly dead" - the config watcher stays live so a fix can restart the plugin
            this.transitionState("dead");
            await this.cleanups.cleanup({ except_tags: ["watcher"] });
            throw ex;
        }
    }

    private async _startUnguarded() {

        let resolution: PluginResolution;
        try {
            resolution = await this.hypervisor.pluginResolver.resolve(this.options, this.id);
        } catch (ex) {
            // Watch what a failed load got to, so fixing the file restarts the plugin
            if (ex instanceof PluginLoadError) this.watchSourceFiles(ex.files);
            throw ex;
        }
        this.watchSourceFiles(resolution.files);
        for (const warning of resolution.warnings ?? []) this.logMessage("warn", warning);

        const { definition } = resolution;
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
            this.cleanups.append(disposer, { tags: ["watcher"] });
        }

        this.cleanups.append(() => this.instance.shutdown?.());
        await this.instance?.initialize();

        this.transitionState('started');
    }

    /** Restart on changes to the files the plugin type was loaded from (watchers outlive a failed start) */
    private watchSourceFiles(files: string[] | undefined) {
        if (!files?.length || !this.options.watch?.source) return;
        for (const file of files) {
            this.logMessage("debug", `Watching plugin source ${chalk.green(file)} for changes`);
            const watcher = watchFile(file, () => this.restartAfterSourceChange());
            this.cleanups.append(() => watcher.close(), { tags: ["watcher"] });
        }
    }

    @debounce({ timeToStability: 2000, unref: true })
    private restartAfterSourceChange() {
        this.logMessage("info", `Plugin source updated. Restarting`);
        this.namespace.reinitializeInstance(this, 'source_change');
    }
}
