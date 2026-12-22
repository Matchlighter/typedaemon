import * as path from "path";
import chalk from "chalk";
import deepEqual from "deep-eql";

import type { AppLifecycle } from "../common/shared_types";
import { PluginConfiguration } from "../hypervisor/config_plugin";
import { BaseInstance, InstanceLogConfig } from "../hypervisor/managed_apps";
import { Plugin } from "../plugins/base";
import { registerPluginManifest } from "../plugins/definition";
import { PluginLoadError, type PluginResolution } from "../plugins/resolver";
import type { LogLevel } from "./logging";
import { configChangeHandler } from "./managed_config_events";
import { registerPluginSentry, type PluginSentrySource } from "./sentry";

/**
 * A configured plugin, as plugin code sees it: the one running (`current.plugin`) or a peer
 * (`current.hypervisor.getPlugin(id)`).
 *
 * The daemon passes its own plugin instance; this type only limits what plugins rely on. Don't implement it yourself.
 */
export interface PluginHandle {
    /** The plugin's id: its key in `plugins` in the config */
    readonly id: string;
    /** Where the plugin is in its lifecycle. Its `instance` is usable once `'started'` */
    readonly state: AppLifecycle;
    /** The `Plugin` object built from the plugin's type. Unset until the plugin starts loading */
    readonly instance: Plugin | undefined;
    /** Log to the plugin's log */
    logMessage(level: LogLevel, ...message: any[]): void;
}

export class PluginInstance extends BaseInstance<PluginConfiguration, Plugin> implements PluginHandle {
    get kind() { return "plugin" as const }

    /** The npm package this plugin's type was loaded from, if any (see {@link PluginResolution.hostedPackage}) */
    private _hostedPackage?: string;
    get hostedPackage() { return this._hostedPackage }

    /** The npm package whose code failed this plugin's last start, if any: a (re)install of it may fix the plugin */
    private _failedPackage?: string;
    get failedPackage() { return this._failedPackage }

    /** `installed` packages were just (re)installed: start again if the last start failed in one of them */
    retryAfterInstall(installed: ReadonlySet<string>) {
        if (this.state != "dead" || !this._failedPackage || !installed.has(this._failedPackage)) return;
        this.logMessage("info", `Plugin package ${JSON.stringify(this._failedPackage)} was installed. Retrying`);
        this.namespace.reinitializeInstance(this, "dependency_change")
            .catch(ex => this.logMessage("error", "Failed to restart", ex));
    }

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
            if (ex instanceof PluginLoadError) {
                this._failedPackage = ex.package;
                this.watchSourceFiles(ex.files);
            }
            throw ex;
        }
        this.watchSourceFiles(resolution.files);
        this._hostedPackage = resolution.hostedPackage;
        // Until started, a failure may be in the package's own code
        this._failedPackage = resolution.hostedPackage;
        for (const warning of resolution.warnings ?? []) this.logMessage("warn", warning);

        const { definition } = resolution;
        registerPluginManifest(definition);
        const sentrySource = (cfg: PluginConfiguration): PluginSentrySource => ({
            builtin: !!resolution.builtin, author_dsn: definition.manifest?.sentry_dsn, sentry_dsn: cfg.sentry_dsn,
        });
        const sentry = registerPluginSentry(this.id, sentrySource(this.options));
        this.cleanups.append(() => sentry.dispose());
        const PluginClass = await definition.load();
        // Plugin code (construction, initialize, shutdown) runs in the plugin's context, as apps' does: `current.plugin`, log and Sentry attribution
        this._instance = this.invoke(() => new PluginClass(this));

        // Self-watch for config changes
        if (this.options.watch?.config) {
            const handler = configChangeHandler(this, async ({ handle, invoke_client_handler, ncfg, ocfg }) => {
                await handle("logging", () => {
                    this.options.logging = ncfg.logging;
                    this._updateLogConfig();
                });
                await handle("sentry_dsn", () => {
                    this.options.sentry_dsn = ncfg.sentry_dsn;
                    sentry.update(sentrySource(ncfg));
                });

                await invoke_client_handler(ncfg, ocfg);
            });
            const disposer = this.hypervisor.watchConfigEntry<PluginConfiguration>(`plugins.${this.id}`, handler);
            this.cleanups.append(disposer, { tags: ["watcher"] });
        }

        this.cleanups.append(() => this.invoke(() => this.instance.shutdown?.()));
        await this.invoke(() => this.instance.initialize());

        this._failedPackage = undefined;
        this.transitionState('started');
    }

    /** Restart on changes to the files the plugin type was loaded from */
    private watchSourceFiles(files: string[] | undefined) {
        if (!this.options.watch?.source) return;
        for (const file of files ?? []) {
            if (this.watchSourceFile(file)) this.logMessage("debug", `Watching plugin source ${chalk.green(file)} for changes`);
        }
    }
}
