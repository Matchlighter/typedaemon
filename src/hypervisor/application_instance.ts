
import { mapStackTrace } from "../app_transformer/source_maps";
import { appTranspiler } from "../app_transformer/transpiler";
import chalk from 'chalk';
import type { AppLifecycle } from '../common/shared_types';
import deepEqual from 'deep-eql';
import extract_comments from 'extract-comments';
import * as fs from 'fs';
import { exists } from 'fs-extra';
import md5 from 'md5';
import * as path from 'path';
import { AsyncReturnType } from 'type-fest';

import { TYPEDAEMON_PATH, fileExists, timeoutPromise, trim } from '../common/util';
import { PluginNotStartedError, flushPluginAnnotations } from '../plugins/base';
import { Application } from '../runtime/application';
import { RESUMABLE_STATE_FILE, ResumableStore, resumable } from '../runtime/resumable';
import { ScheduleRegistry } from '../runtime/schedule/registry';
import { ScriptRegistry } from '../runtime/script/registry';
import { getOrMakeMapEntry } from '../util';
import { AppConfiguration } from "./config_app";
import { persistenceFile } from './app_paths';
import type { PluginInstance } from './plugin_instance';
import { DestroyerStore } from './destroyer';
import { logTap } from './log_tap';
import type { LogLevel } from './logging';
import { BaseInstance, InstanceLogConfig } from './managed_apps';
import { RequireRestart, configChangeHandler } from './managed_config_events';
import { installDependencies } from './packages';
import { PersistentStorage } from './persistent_storage';
import { captureExceptionWithSourceMaps } from './sentry';
import { createApplicationVM, determineModuleContext } from './vm';

export interface ApplicationMetadata {
    applicationClass?: typeof Application;
    dependencies?: any;
}

export type { AppLifecycle };

export type MyConditionalKeys<Base, Condition> = {
    [Key in keyof Base]: Base[Key] extends Condition ? Base[Key] : never;
};

type LifecycleHookType = "started";

/**
 * An app, as a plugin sees it: what a plugin may use of the app calling into it. Get the calling app from
 * `current.application` (in the SDK's `current`) while app code runs, eg in an API method or a decorator hook.
 *
 * The daemon passes its own app instance; this type only limits what plugins rely on. Don't implement it yourself.
 */
export interface AppHandle {
    /** The app's id: its key in `apps` in the config */
    readonly id: string;
    /** A stable id for the app: `uuid` from its config, else its id. Use it in names outside the daemon (topics, routes, HA ids) */
    readonly uuid: string;
    /** Where the app is in its lifecycle. `'starting'` while its `initialize()` runs */
    readonly state: AppLifecycle;
    /** The directory of the app's entry file. Resolve paths the app passes in against it */
    readonly source_directory: string;
    /** What runs when the app stops. Register teardown of anything you set up for the app (subscriptions, routes, listeners) */
    readonly cleanups: {
        append(cleaner: () => void | Promise<void>): void;
        /**
         * A named set of teardowns, run together when the app stops. Its `addExposed(cleaner)` registers `cleaner` and
         * returns it wrapped: calling that runs it early and unregisters it (eg a subscription the app may cancel)
         */
        unorderedGroup(name: string): {
            addExposed<T extends () => void | Promise<void>>(cleaner: T): T;
        };
    };
    /** Call `func` as this app, so `current.application` is this app and errors and logs are attributed to it */
    invoke<F extends (...params: any[]) => any>(func: F, ...params: Parameters<F>): ReturnType<F>;
    /** Log to the app's log as TypeDaemon (a message about the app, filtered by its `logging.system_level`) */
    logMessage(level: LogLevel, ...message: any[]): void;
    /** Log to the app's log as the app itself (filtered by its `logging.level`) */
    logClientMessage(level: LogLevel, ...message: any[]): void;
    /** Run `hook` (as the app) once the app has started. Fires only if added before then: check `state` is `'starting'` */
    addLifeCycleHook(event: "started", hook: () => void): void;
    /** The app's settings for plugin `plugin_id` (its `plugins.<plugin_id>` config), if any. Plugins read theirs with `Plugin.appConfig()` */
    pluginConfig(plugin_id: string): unknown;
}

class ShuttingDown extends Error { };

const MessagingHandled = Symbol("MessagingHandled");

/** Max time an Application's `initialize()` may take before startup is considered failed */
const INITIALIZE_TIMEOUT = 60_000;

export class ApplicationInstance extends BaseInstance<AppConfiguration, Application, {}> implements AppHandle {
    get kind() { return "application" as const }

    get uuid() {
        return this.options.uuid || this.id;
    }

    pluginConfig(plugin_id: string): unknown {
        return this.options.plugins?.[plugin_id];
    }

    get app_config() {
        return this.options.config;
    }

    get entrypoint() {
        return path.resolve(this.hypervisor.working_directory, this.options.source)
    }

    resumableStore: ResumableStore;
    /** The scripts the app defines and their runs */
    readonly scripts = new ScriptRegistry();
    /** The schedules the app registered (`schedule`, `run_every`, `run_in`, `run_at`) and when they fire */
    readonly schedules = new ScheduleRegistry();
    persistedStorage: PersistentStorage;
    /** Ids of the plugins this instance has asked for (what it depends on, as far as it has run) */
    readonly usedPlugins = new Set<string>();
    destroyerStore: DestroyerStore;

    private _weakLocalStores: WeakMap<any, any> = new WeakMap();
    private _localStores: Map<any, any> = new Map();

    getLocalStore<T>(key: any, builder: () => T, { weak }: { weak?: boolean } = {}): T {
        weak ??= typeof key == "object";
        return getOrMakeMapEntry(weak ? this._weakLocalStores : this._localStores, key, builder);
    }

    protected loggerFile() {
        const lopts = this.options.logging;
        let file = lopts?.file;
        file ||= path.join(this.operating_directory, "logs/", "%DATE%.log");
        file = path.resolve(this.hypervisor.working_directory, file);
        return file;
    }

    protected loggerOptions(): InstanceLogConfig {
        const lopts = this.options.logging;
        const file = this.loggerFile();
        return {
            tag: chalk.blue`App: ${this.id}`,
            source: { kind: 'app', id: this.id },
            manager: {
                file: file,
                level: lopts?.system_level,
            },
            user: {
                file: file,
                level: lopts?.level,
                // domain: chalk.blue.italic`App: ${this.id}`,
                label_format: "[[%MSG%]]"
            },
        }
    }

    markFileDependency(file: string, calling_module?: string) {
        if (determineModuleContext(file) != "sandbox") return;
        if (file.includes("/node_modules/")) return;
        if (file.includes(TYPEDAEMON_PATH) && !file.includes(this.hypervisor.working_directory)) return;

        // Don't watch the new file if it was somehow hopped to
        // if (calling_module && !this.watchedDependencies.has(calling_module)) return;

        if (!this.noteSourceFile(file)) return;
        if (file == this.entrypoint) {
            this.logMessage("debug", `Watching entrypoint file (${chalk.green(file)}) for changes`);
        } else {
            this.logMessage("debug", `Noticed dependency on ${chalk.green(file)}, watching for changes`);
        }
    }

    lifecycle_hooks: Partial<Record<LifecycleHookType, (() => void)[]>> = {};

    private async fireLifecycleHooks(type: LifecycleHookType) {
        const hooks = this.lifecycle_hooks[type] || []

        await this.invoke(async () => {
            for (let hook of hooks) {
                await hook();
            }
        })
    }

    addLifeCycleHook(event: LifecycleHookType, hook: () => void) {
        const hooks = this.lifecycle_hooks[event] ||= [];
        hooks.push(hook);
    }

    appModule: any;

    private _lastError?: { message: string; phase: AppLifecycle; stack?: string[]; logId?: number };
    /** Why startup failed and in which phase. Instances are not reused across restarts, so this is only ever set while `dead` */
    get lastError() { return this._lastError }

    async _start() {
        // Log records at or below this id predate this start; the failure's log line is among the later ones
        const logMark = logTap.lastId;
        try {
            if (!await fileExists(this.entrypoint)) {
                throw new Error(`Application entrypoint '${this.entrypoint}' not found`)
            }

            await fs.promises.mkdir(this.operating_directory, { recursive: true });
            await fs.promises.mkdir(this.shared_operating_directory, { recursive: true });
            await fs.promises.mkdir(path.dirname(this.loggerFile()), { recursive: true });

            this.setSourceWatching(!!this.options.watch?.source);

            // Self-watch for config changes
            const handler = configChangeHandler(this, async ({ handle, invoke_client_handler, ncfg, ocfg }) => {
                if (!deepEqual(immutableConfigBits(ocfg), immutableConfigBits(ncfg))) {
                    this.logMessage("debug", `Configuration changed significantly, restarting`);
                    throw new RequireRestart()
                }

                await handle("logging", async () => {
                    this.options.logging = ncfg.logging;
                    this._updateLogConfig();
                })

                await handle("config", async (nappcfg, oappcfg) => {
                    if (this.state != 'started') throw new RequireRestart();
                    await invoke_client_handler(nappcfg, oappcfg);
                    this.options["config"] = nappcfg;
                })
            });
            const disposer = this.hypervisor.watchConfigEntry<AppConfiguration>(`apps.${this.id}`, handler);
            this.cleanups.append(disposer, { tags: ["watcher"] });

            // Watch the main entrypoint
            this.markFileDependency(this.entrypoint);

            await this.loadPersistedStorage();

            //#region Package Installation
            const moduleSource = (await fs.promises.readFile(this.entrypoint)).toString();

            this.logMessage("debug", `Parsing package dependencies`);
            const { dependencies } = parseAnnotations(moduleSource);

            // Items in the config override any that are in the source
            Object.assign(dependencies, this.options.dependencies || {});

            const packageFilePath = path.join(this.shared_operating_directory, "package.json");
            let packageJson: any = {};
            let shouldManagePackage = !await fileExists(packageFilePath);
            if (!shouldManagePackage) {
                packageJson = JSON.parse((await fs.promises.readFile(packageFilePath)).toString());
                if (packageJson['typedaemon_managed']) {
                    shouldManagePackage = true;
                } else if (Object.keys(dependencies).length > 0) {
                    this.logMessage("warn", `Source file includes dependency annotations, but a non-managed package.json file was found. In-file dependency annoations will be ignored.`)
                }
            }

            if (shouldManagePackage) {
                this.logMessage("debug", `Generating managed package.json`);
                // TODO Do not install items that are available in the Host
                packageJson = this.generateOpPackageJson({ dependencies });
                await fs.promises.writeFile(packageFilePath, JSON.stringify(packageJson));
            }

            // if (Object.keys(packageJson?.dependencies || {}).length > 0) {
            this.logMessage("info", `Installing packages`);
            // TODO Skip if unchanged
            //   - Add a file (eg .tdmeta) to the shared_operating_directory?
            await this.invoke(() => installDependencies({
                dir: this.shared_operating_directory,
                lockfile: this.isThickApp,
                devPackages: true,
            }));
            //#endregion

            // Abort if the app started shutting down
            this.assert_not_shutdown();

            // Setup Destroyer Store
            this.destroyerStore = new DestroyerStore(this);
            this.cleanups.append(() => this.destroyerStore.dispose());

            this.transitionState("compiling");

            // Initialize VM and execute entry module
            let module;
            try {
                module = await this.compileModule();
            } catch (ex) {
                this.handle_client_startup_error(ex);
                return;
            }

            this.appModule = module;

            this.cleanups.append(() => this._vm.removeAllListeners?.());

            // Abort if the app started shutting down
            this.assert_not_shutdown();

            this.transitionState("starting");

            this.resumableStore = new ResumableStore({
                file: path.join(this.operating_directory, RESUMABLE_STATE_FILE),
            }, {});

            if (this.options.export || module[this.options.export || 'default']) {
                const mainExport = module[this.options.export || 'default'];

                if (!mainExport) {
                    throw new Error(`Export '${this.options.export || 'default'}' not found in entry module!`)
                }

                const metadata: ApplicationMetadata = (typeof mainExport == 'object' && mainExport) || mainExport?.metadata || module.metadata || { applicationClass: mainExport, ...module, ...mainExport };

                // Instanciate App instance
                const AppClass = metadata.applicationClass;
                try {
                    this._instance = new AppClass(this);
                } catch (ex) {
                    this.handle_client_startup_error(ex);
                }

                resumable.register_context("APPLICATION", this._instance, true);
                this.resumableStore.context["APPLICATION"] = this._instance;

                this.cleanups.append(() => this.invoke(() => this.instance.shutdown?.()));

                // Invoke App initialize method
                try {
                    await timeoutPromise(INITIALIZE_TIMEOUT, Promise.resolve(this.invoke(() => this.instance.initialize?.())), () => {
                        throw new Error(`initialize() did not complete within ${INITIALIZE_TIMEOUT / 1000}s`);
                    });
                } catch (ex) {
                    // If shutdown began while initialize was pending, don't clobber the stopping/stopped state
                    this.assert_not_shutdown();
                    this.handle_client_startup_error(ex);
                }
            } else {
                // "Script" mode where AppClass is not required and the module itself is the instance.
                // Would be more limited but nice for simple use cases
                this._instance = {} as any;
            }

            // Abort if the app started shutting down
            this.assert_not_shutdown();

            // Apply Plugin Annotations and load Resumables
            await this.invoke(async () => {
                // TODO Skip if initialize already did this
                await flushPluginAnnotations(this.instance);
                const resumed = await this.resumableStore.load();
                if (resumed.length) this.hypervisor.emit('app_resumed', this, resumed.map(r => r.method));
            })

            // We want this to run before the userspace app has completely shutdown
            this.cleanups.append(async () => {
                this.logMessage("info", "Suspending Resumables")
                const { failed } = await this.invoke(() => this.resumableStore.save());
                if (failed.length) {
                    this.logMessage("warn", `${failed.length} resumable(s) could not be suspended and will not be resumed (see the errors above); those started by the app are listed as failed until discarded`);
                }
            });

            // Abort if the app started shutting down
            this.assert_not_shutdown();

            this.transitionState('started');

            await this.hypervisor.crossCallStore.handleAppStart(this);

            // Abort if the app started shutting down
            this.assert_not_shutdown();

            await this.fireLifecycleHooks("started");
        } catch (ex) {
            if (ex instanceof ShuttingDown) return;

            if (!ex[MessagingHandled]) {
                this.logClientMessage("error", `Failed while starting up: `, ex);

                captureExceptionWithSourceMaps(ex, {
                    tags: {
                        application: this.id,
                    }
                }, 'app');
            }

            // The newest error this app logged during this start (usually the line above; a plugin error logs its own)
            const logRecord = logTap.findLast({ sources: [{ kind: 'app', id: this.id }], afterId: logMark, match: r => r.level === 'error' });
            this._lastError = { message: ex?.message ?? String(ex), phase: this.state, stack: ex instanceof Error ? mapStackTrace(ex) : undefined, logId: logRecord?.id };

            // There's "dead" and "mostly dead" - we go for "mostly dead" so that watchers are kept live and can trigger a restart
            this.transitionState("dead");
            await this.cleanups.cleanup({ except_tags: ["watcher"] });

            throw ex;
        }
    }

    private async loadPersistedStorage() {
        this.logMessage("debug", `Loading PersistentStorage`);
        this.persistedStorage = new PersistentStorage(this.persistence_file);
        await this.persistedStorage.load();
        this.cleanups.append(() => this.persistedStorage.dispose());
    }

    /**
     * Run the destroyers an earlier run registered for this app (eg remove its entities from HA), then release what they
     * acquired. The instance must not have been started. Rejects if any destroyer failed. Does not delete the operating directory.
     */
    async run_destroyers() {
        if (this.state != "initializing") throw new Error(`Cannot destroy an application that has been started`);

        try {
            await this.loadPersistedStorage();

            this.destroyerStore = new DestroyerStore(this);
            await this.destroyerStore.load();
            this.cleanups.append(() => this.destroyerStore.dispose());

            await this.invoke(async () => {
                await this.destroyerStore.destroyApplication();
            })
        } finally {
            // Release anything acquired by the destroyers (eg MQTT connections) and flush storage before deleting it
            await this._shutdown();
        }
    }

    private generateOpPackageJson({ dependencies }) {
        return {
            "name": this.source_name,
            "version": "0.0.1",
            "license": "UNLICENSED",
            "typedaemon_managed": true,
            "dependencies": dependencies,
        }
    }

    get isLiteApp() {
        return !this.isThickApp;
    }

    private _isThickApp;
    get isThickApp() {
        if (this._isThickApp == null) {
            this._isThickApp = fs.existsSync(path.join(this.source_directory, 'package.json'));
        }
        return this._isThickApp;
    }

    get shared_operating_directory() {
        if (this.isThickApp) return this.source_directory;

        // TODO Cleanup this directory automatically when no apps are using it?
        return path.resolve(this.hypervisor.operations_directory, "source_environments", this.source_name)
    }

    private get source_name() {
        const entrypoint = path.relative(this.hypervisor.working_directory, this.entrypoint);
        const uname = entrypoint.replace(/\.\.\\/g, "").replace(/\.[tj]s$/, "").replace(/\//g, "_") + "-" + md5(entrypoint).slice(0, 6);
        return uname;
    }

    get operating_directory() {
        const wd = this.hypervisor.working_directory;

        if (this.options.operating_directory) {
            return path.resolve(wd, this.options.operating_directory);
        }

        // Nice but conflicting if there are multiple app instances
        // if (this.isThickApp) {
        //     return path.dirname(this.entrypoint);
        // }

        return this.hypervisor.defaultAppOperatingDirectory(this.id);
    }

    /** The file this app's persisted storage lives in */
    get persistence_file() {
        return persistenceFile(this.operating_directory);
    }

    get source_directory() {
        return path.dirname(this.entrypoint);
    }

    private async compileModule() {
        // Off the main thread, which other apps are running on
        await appTranspiler.prepare(this.entrypoint);
        this.assert_not_shutdown();

        return await this.invoke(async () => {
            const vm = await this.vm();
            return vm.runFile(this.entrypoint);
        })
    }

    private _vm: AsyncReturnType<typeof createApplicationVM>;
    private async vm() {
        if (this._vm) return this._vm;
        const vm = await createApplicationVM(this);
        return this._vm = vm;
    }

    get unsafe_vm() {
        return this._vm;
    }

    private handle_client_startup_error(err: Error) {
        if (err instanceof PluginNotStartedError) {
            this.logClientMessage("warn", `Tried to use a plugin (${err.plugin_id}) that hasn't started yet. Will retry app startup later`)

            // Watch by id, not the current instance: a plugin config change replaces the instance, and only the new one starts
            const handler = (plugin: PluginInstance, state: AppLifecycle) => {
                if (plugin.id == err.plugin_id && state == "started") {
                    this.hypervisor.off("plugin_lifecycle", handler);
                    this.namespace.reinitializeInstance(this, 'plugin_started');
                }
            }

            this.hypervisor.on("plugin_lifecycle", handler);

            this.cleanups.append(() => {
                this.hypervisor.off("plugin_lifecycle", handler);
            }, { tags: ["watcher"] })

            err[MessagingHandled] = true;

            throw err;
        } else {
            // this.invoke(() => {
            //     this.logClientMessage("error", `Failed while starting up: `, err);
            // })
            throw err;
        }
    }

    private assert_not_shutdown() {
        if (this.state == "stopping" || this.state == "stopped" || this.state == "dead") {
            throw new ShuttingDown();
        }
    }
}

function immutableConfigBits(cfg: AppConfiguration): Partial<AppConfiguration> {
    const immutable = { ...cfg };
    delete immutable.config;
    delete immutable.logging;
    delete immutable.watch;
    return immutable
}

function parseAnnotations(code: string) {
    const dependencies = {}

    const noteDependency = (pkg: string, version: string) => {
        pkg = trim(pkg, /[\s'"]/);
        version = trim(version || '*', /[\s'"]/);
        if (dependencies[pkg] && dependencies[pkg] != version) {
            throw new Error(`A different version of '${pkg}' is already required!`)
        }
        dependencies[pkg] = version;
    }

    for (let comment of extract_comments(code) as { type: string, value: string }[]) {
        if (comment.type != "BlockComment") continue;

        const { value } = comment;

        // @dependencies { package: 0.1.2, package2: 3.4.5 }
        for (let m of value.matchAll(/@dependencies\s*\{(.*)\}/sg)) {
            const items = m[1].trim().split(/[,\n]+/).map(l => l.trim())
            for (let d of items) {
                if (!d) continue;
                const [pkg, version] = d.split(/[ :]+/);
                noteDependency(pkg, version);
            }
        }

        // @dependency package 0.1.2
        for (let m of value.matchAll(/@dependency\s+([\w-_]+)(:|\s+)(.+)\s*$/mg)) {
            noteDependency(m[1], m[3]);
        }
    }

    return { dependencies }
}
