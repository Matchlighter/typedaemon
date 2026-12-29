import { AsyncLocalStorage } from "async_hooks";
import chalk from "chalk";
import { ListenerSignature, TypedEmitter } from "tiny-typed-emitter";
import { ConditionalKeys, Merge } from "type-fest";

import { debounce } from "@matchlighter/common_library/limit";
import { upcaseFirstChar } from "@matchlighter/common_library/strings";

import { LifecycleHelper } from "../common/lifecycle_helper";
import type { StartCause } from "../common/shared_types";
import { timeoutPromise, watchFile } from "../common/util";
import type { AppLifecycle } from "./application_instance";
import type { Hypervisor } from "./hypervisor";
import { ExtendedLoger, LogLevel, LoggerOptions, createDomainLogger } from "./logging";
import type { LogSource } from "./log_tap";

interface LifecycleEvents {
    // started: () => void;
    // stopping: () => void;
    // stopped: () => void;
    lifecycle: (state: AppLifecycle) => void;
    issues: (issues: ReadonlyMap<string, InstanceIssue>) => void;
}

/** A standing problem with an instance that needs attention (eg for display in a UI) */
export interface InstanceIssue {
    level: "warn" | "error";
    message: string;
    since: number;
}

export type { StartCause };

export const HyperWrapper = Symbol("Hypervisor Application");
export const CurrentInstanceStack = new AsyncLocalStorage<BaseInstance<any, any, any>[]>()
/** The Hypervisor of code running outside any instance (eg during boot) */
export const CurrentHypervisor = new AsyncLocalStorage<Hypervisor>()

export class BaseInstanceClient<I extends BaseInstance<C>, C = any> {
    /** @internal TypeDaemon constructs apps; don't call this yourself */
    constructor(hyper_wrapper: I) {
        this[HyperWrapper] = hyper_wrapper;
    }

    /** Runs when the app starts. May be async: it must finish within 60 seconds or startup fails */
    initialize() { }

    /**
     * Add logic for destructing this application.
     * 
     * Called _after_ any cleanups that were registered by initialize, but _before_ any system cleanups
     * 
     * It is recommended to use `on_shutdown` instead when possible.
     */
    shutdown() { }

    /**
     * Access the underlying Instance object in the Hypervisor.
     * 
     * IF YOU ARE DEVELOPING AN APPLICATION, YOU SHOULD PROBABLY AVOID THIS
     * @internal
     */
    [HyperWrapper]: I;
}

interface InstanceContext {
    hypervisor: Hypervisor;
    id: string;
    namespace: AppNamespace;
}

interface LoggerTypeOptions extends LoggerOptions {
    level: LogLevel;
    file: string;
}

export interface InstanceLogConfig {
    tag: string;
    /** Who the instance's loggers speak for: their output is also kept for the dashboard */
    source?: LogSource;
    user?: LoggerTypeOptions;
    manager?: LoggerTypeOptions;
}

export abstract class BaseInstance<C, A extends BaseInstanceClient<any> = BaseInstanceClient<any>, const L extends ListenerSignature<L> = any> extends TypedEmitter<Merge<L, LifecycleEvents>> {
    /** What this is, without an `instanceof` that would import the subclass (and its import graph) */
    abstract get kind(): "application" | "plugin";

    constructor(readonly context: InstanceContext, readonly options: C) {
        super()

        this._updateLogConfig();
        this.cleanups.append(() => this.setSourceWatching(false), { tags: ["watcher"] });
    }

    protected _instance: A;
    get instance() { return this._instance }

    readonly cleanups = new LifecycleHelper();

    get id() { return this.context.id }
    get hypervisor() { return this.context.hypervisor }
    get namespace() { return this.context.namespace }

    protected logPrefix: string;

    private _logger: ExtendedLoger;
    get logger() { return this._logger }

    private _userSpaceLogger: ExtendedLoger;
    get userSpaceLogger() { return this._userSpaceLogger }

    /** Why this instance exists in place of a previous one; undefined for a plain (first or after-stop) start */
    startCause?: StartCause;
    /** Dotted config paths whose change restarted this instance (with `startCause: 'config_change'`), where known */
    startChanged?: string[];

    /** A restart that a hold is keeping back (see `AppNamespace.holdRestarts`): this instance runs outdated source or config */
    heldRestart?: { cause: StartCause; changed?: string[] };

    /** Every file this instance's code came from, with its watcher while source watching is on */
    private readonly sourceFiles = new Map<string, { close(): void } | undefined>();
    private sourceWatching = false;

    /**
     * Note that this instance's code came from `file`: while source watching is on, a change to it restarts the
     * instance (debounced). `true` if that started a watcher (one per file). Watchers are closed by a cleanup tagged
     * `watcher`, so they outlive a failed start ("mostly dead") and a fix restarts the instance.
     */
    protected noteSourceFile(file: string): boolean {
        if (this.sourceFiles.has(file)) return false;
        this.sourceFiles.set(file, this.sourceWatching ? this.openSourceWatcher(file) : undefined);
        return this.sourceWatching;
    }

    /** Start or stop watching the source files, those already noted included */
    protected setSourceWatching(on: boolean) {
        if (this.sourceWatching === on) return;
        this.sourceWatching = on;
        for (const [file, watcher] of this.sourceFiles) {
            watcher?.close();
            this.sourceFiles.set(file, on ? this.openSourceWatcher(file) : undefined);
        }
    }

    private openSourceWatcher(file: string) {
        return watchFile(file, () => this.restartAfterSourceChange());
    }

    /** Apply a changed `watch` config to the running instance */
    applyWatchConfig(watch: BaseInstanceConfig["watch"]) {
        (this.options as BaseInstanceConfig).watch = watch;
        this.setSourceWatching(!!watch?.source);
    }

    @debounce({ timeToStability: 2000, unref: true })
    private restartAfterSourceChange() {
        this.logMessage("info", `Source updated`);
        this.namespace.reinitializeInstance(this, 'source_change');
    }

    abstract _start(): Promise<any>

    /** Enter `stopping` (once). Called as soon as a shutdown is requested, so a pending start does not hide it, and an in-flight start aborts */
    beginShutdown() {
        if (this.state === 'stopping' || this.state === 'stopped') return;
        this.transitionState('stopping');
    }

    async _shutdown() {
        this.beginShutdown();
        await this.invoke(() => this.cleanups.cleanup())
        this.transitionState('stopped')

        this._logger?.close();
        this._userSpaceLogger?.close();
    }

    logMessage(level: LogLevel, ...rest) {
        this.logger.logMessage(level, rest);
    }

    logClientMessage(level: LogLevel, ...rest) {
        this.userSpaceLogger.logMessage(level, rest);
    }

    protected _updateLogConfig() {
        const { tag: domain, manager, user, ...rest } = this.loggerOptions();

        this._logger?.close();
        this._userSpaceLogger?.close();

        this._logger = createDomainLogger({
            level: "warn",
            domain,
            channel: 'manager',
            ...rest,
            ...manager,
        })

        this._userSpaceLogger = createDomainLogger({
            level: "debug",
            domain,
            channel: 'user',
            ...rest,
            ...user,
        })
    }

    /**
     * Prepare for calling client-side methods.
     * This sets up contexts/globals so that the global APIs can implicitly reference the calling application
     */
    // @ts-ignore
    invoke<K extends ConditionalKeys<this, ((...params: any[]) => any)>>(what: K, ...parameters: Parameters<this[K]>): ReturnType<this[K]>
    invoke<F extends (...params: any[]) => any>(func: F, ...params: Parameters<F>): ReturnType<F>
    invoke(what, ...params) {
        if (!what) throw new Error("Must pass a method to invoke");

        if (typeof what == 'function') {
            const curStack = CurrentInstanceStack.getStore() || [];

            if (curStack[curStack.length - 1] == this) return what.call(this.instance, ...params);

            return CurrentInstanceStack.run([...curStack, this], () => {
                return what.call(this.instance, ...params);
            })
        } else {
            return this.invoke(this.instance[what], ...params);
        }
    }

    private _state: AppLifecycle = "initializing";
    private _stateSince = Date.now();
    protected transitionState(nstate: AppLifecycle) {
        this._state = nstate;
        this._stateSince = Date.now();
        this.logClientMessage("lifecycle", upcaseFirstChar(nstate))
        // @ts-ignore
        this.emit("lifecycle", nstate);
        // @ts-ignore
        // this.emit(nstate as any);
    }
    get state() { return this._state }
    /** Epoch ms of the last lifecycle transition (instance creation, until the first one) */
    get stateSince() { return this._stateSince }

    private _issues = new Map<string, InstanceIssue>();
    get issues(): ReadonlyMap<string, InstanceIssue> { return this._issues }

    /** Flag (or update) a standing issue, identified by `key` */
    raiseIssue(key: string, level: InstanceIssue["level"], message: string) {
        const existing = this._issues.get(key);
        if (existing?.level == level && existing.message == message) return;
        this._issues.set(key, { level, message, since: existing?.since ?? Date.now() });
        // @ts-ignore
        this.emit("issues", this._issues);
    }

    clearIssue(key: string) {
        if (!this._issues.delete(key)) return;
        // @ts-ignore
        this.emit("issues", this._issues);
    }

    protected loggerOptions(): InstanceLogConfig {
        return { tag: '???' }
    }
}

export interface BaseInstanceConfig {
    /** Which changes restart the instance */
    watch?: { config?: boolean; source?: boolean };
}

/** Restarts for these causes only pick up an edit, so a hold may keep them back. The others must happen for the instance to work */
const HOLDABLE_CAUSES: ReadonlySet<StartCause | undefined> = new Set<StartCause>(["source_change", "config_change"]);

/** Who keeps an instance's restarts back: a hold on it alone, or the one on all instances (which wins if both are set) */
export type RestartHold = "app" | "all";

export interface InstanceConstructor<T extends BaseInstance<C, any>, C extends BaseInstanceConfig> {
    new(context: InstanceContext, options: C): T;
}

export type AppNamespaceEvents<T extends BaseInstance<any, any, any>> = {
    instance_lifecycle: (instance: T, event: AppLifecycle) => void;
    /** The runtime state of `id` changed: stop override, restart hold or a held restart. Without `id`: possibly of every id */
    override_changed: (id?: string) => void;
}

export class AppNamespace<C extends BaseInstanceConfig = BaseInstanceConfig, A extends BaseInstanceClient<any> = BaseInstanceClient<any>, T extends BaseInstance<C> = BaseInstance<C>>
    extends TypedEmitter<AppNamespaceEvents<T>>
{
    constructor(
        readonly hypervisor: Hypervisor,
        readonly name: string,
        readonly options: {
            Host: InstanceConstructor<T, C>,
            getInstanceConfig: (id: string) => C,
            summarizeInstance?: (config: C) => string,
        },
    ) {
        super();
        this.logMessage = this.hypervisor.logMessage.bind(this.hypervisor);
    }

    protected logMessage;
    protected instances: Record<string, T> = {};

    getInstance(id: string): T {
        return this.instances[id];
    }

    listInstances(): T[] {
        return Object.values(this.instances);
    }

    private stoppedOverrides = new Set<string>();

    // Instances started with an explicit config (not in the config file); `sync` leaves them alone
    private dynamicConfigs = new Map<string, C>();

    /** True if `id` was started with an explicit config (see `startInstance`) */
    isDynamic(id: string) { return this.dynamicConfigs.has(id) }

    private configFor(id: string): C | undefined {
        return this.dynamicConfigs.get(id) ?? this.options.getInstanceConfig(id);
    }

    /** Stopped at runtime (e.g. from the dashboard): `sync` leaves it alone until the override is cleared */
    isStoppedOverride(id: string) { return this.stoppedOverrides.has(id) }

    private setOverride(id: string, stopped: boolean) {
        if (this.stoppedOverrides.has(id) === stopped) return;
        if (stopped) this.stoppedOverrides.add(id); else this.stoppedOverrides.delete(id);
        this.emit("override_changed", id);
    }

    private heldIds = new Set<string>();
    private allHeld = false;

    /** What keeps restarts of `id` back, if anything */
    restartHold(id: string): RestartHold | undefined {
        return this.allHeld ? "all" : this.heldIds.has(id) ? "app" : undefined;
    }

    /**
     * Keep restarts caused by source or config changes back until `resumeRestarts`, for `id` or (without it) for all
     * instances. The two are independent. Explicit starts, stops and restarts still work, and do not end the hold.
     */
    holdRestarts(id?: string) {
        if (id === undefined) {
            this.allHeld = true;
        } else {
            if (!this.configFor(id)) throw new Error(`${this.name} '${id}' is not configured`);
            this.heldIds.add(id);
        }
        this.emit("override_changed", id);
    }

    /** End the hold on `id`, or (without it) the one on all instances. Restarts, once, those that had changes and are no longer held; returns their ids */
    resumeRestarts(id?: string): string[] {
        if (id === undefined) {
            this.allHeld = false;
        } else {
            if (!this.configFor(id)) throw new Error(`${this.name} '${id}' is not configured`);
            this.heldIds.delete(id);
        }

        const restarted: string[] = [];
        for (const instance of this.listInstances()) {
            const held = instance.heldRestart;
            if (!held || this.restartHold(instance.id)) continue;
            instance.heldRestart = undefined;
            restarted.push(instance.id);
            this.reinitializeInstance(instance, held.cause, held.changed)
                .catch(ex => this.logMessage("error", `Failed to restart ${this.name} '${instance.id}':`, ex));
        }
        this.emit("override_changed", id);
        return restarted;
    }

    /** Forget the overrides of `ids` (their config changed). Returns those that were overridden. */
    clearOverrides(ids: Iterable<string>): string[] {
        const cleared = [...ids].filter(id => this.stoppedOverrides.has(id));
        for (const id of cleared) this.setOverride(id, false);
        return cleared;
    }

    /**
     * Shut an instance down and keep it down until `startInstance`/`restartInstance` or its config entry changes.
     * An instance that was started with an explicit config is forgotten entirely.
     */
    async stopInstance(id: string) {
        const dynamic = this.dynamicConfigs.has(id);
        if (dynamic) {
            this.dynamicConfigs.delete(id);
            this.heldIds.delete(id);
        } else {
            this.setOverride(id, true);
        }
        const instance = this.instances[id];
        if (instance) await this._shutdownInstance(instance);
    }

    /**
     * Clear any override and start the instance if it is not running. Throws if the id is not in the config.
     *
     * With `config`, start an instance that is not in the config file, using that config. Throws if `id` is in the
     * config file or already running. It lives until stopped (or the Hypervisor shuts down); config reloads leave it alone.
     */
    async startInstance(id: string, config?: C) {
        if (config) {
            if (this.options.getInstanceConfig(id)) throw new Error(`${this.name} '${id}' is already configured`);
            if (this.instances[id]) throw new Error(`${this.name} '${id}' is already running`);
            this.dynamicConfigs.set(id, config);
            try {
                await this._startInstance(id, config);
            } catch (ex) {
                this.dynamicConfigs.delete(id);
                throw ex;
            }
            return;
        }
        const options = this.configFor(id);
        if (!options) throw new Error(`${this.name} '${id}' is not configured`);
        this.setOverride(id, false);
        if (!this.instances[id]) await this._startInstance(id, options);
    }

    /** Shut down (if running) and start a fresh instance, immediately (no debounce) */
    async restartInstance(id: string, cause: StartCause = 'manual') {
        const options = this.configFor(id);
        if (!options) throw new Error(`${this.name} '${id}' is not configured`);
        this.setOverride(id, false);
        await this._restart(id, this.instances[id], cause, options);
    }

    /** Shut `instance` down (if any) then start a fresh one, tagged with `cause` */
    private async _restart(id: string, instance: T | undefined, cause: StartCause | undefined, options?: C, changed?: string[]) {
        if (instance) await this._shutdownInstance(instance);
        await this._startInstance(id, options, cause, changed);
    }

    async shutdown() {
        for (let [id, instance] of Object.entries(this.instances)) {
            this._shutdownInstance(instance);
        }
        await timeoutPromise(15000, Promise.all(this.shutdownPromises), () => {
            this.logMessage("error", `At least one ${this.name} has not shutdown after 15 seconds. Taking drastic action.`);
            // TODO Drastic action
        });
    }

    /** Replace an instance with a fresh one (debounced), unless `cause` is one that a hold keeps back */
    async reinitializeInstance(instance: string | T, cause?: StartCause, changed?: string[]) {
        if (typeof instance == "string") {
            instance = this.instances[instance];
        }

        // Before the debounce, so a held restart can't swallow a needed one that came just before it
        if (HOLDABLE_CAUSES.has(cause) && this.restartHold(instance.id)) {
            if (instance.state == 'stopping' || instance.state == 'stopped') return;
            instance.logMessage("info", `Restart held (${cause}); it will happen when restarts are resumed`);
            instance.heldRestart = { cause: cause!, changed };
            this.emit("override_changed", instance.id);
            return;
        }

        await this.debouncedRestart(instance, cause, changed);
    }

    @debounce({ timeToStability: 100, key_on: ([instance]) => instance.id, unref: true })
    private async debouncedRestart(instance: T, cause?: StartCause, changed?: string[]) {
        if (instance.state == 'stopping' || instance.state == 'stopped') return;

        await this._restart(instance.id, instance, cause, undefined, changed);
    }

    /** Starts in flight, by instance */
    private readonly startups = new Map<T, Promise<void>>();

    // Tail of the queue of exclusive-access work per id; starts wait for it
    private exclusive = new Map<string, Promise<void>>();
    // Starts that got past the exclusive gate and are still running
    private pastGate = new Map<string, { instance: T; done: Promise<void> }>();

    private async waitForExclusiveAccess(id: string) {
        let tail: Promise<void> | undefined;
        while ((tail = this.exclusive.get(id))) await tail;
    }

    /**
     * Run `fn` while nothing can start or shut down an instance `id` (they wait until `fn` is done), so it may safely use files the
     * instance owns (eg its persisted storage). `live` is the instance if it is up or was already starting (its start is
     * awaited first); it is undefined when there is none, in which case no one else has the files open.
     * Work for one id runs one at a time. `fn` must not start/stop/restart the instance (that would wait on itself).
     */
    async withExclusiveAccess<R>(id: string, fn: (live: T | undefined) => Promise<R> | R): Promise<R> {
        const prev = this.exclusive.get(id) ?? Promise.resolve();
        let release: () => void;
        const mine = new Promise<void>(r => { release = r });
        const tail = prev.then(() => mine);
        this.exclusive.set(id, tail);
        await prev;
        try {
            await this.pastGate.get(id)?.done;
            return await fn(this.startedInstance(id));
        } finally {
            release!();
            tail.then(() => { if (this.exclusive.get(id) === tail) this.exclusive.delete(id) });
        }
    }

    /** The registered instance, unless it is still waiting at the exclusive gate (then it owns nothing yet) */
    private startedInstance(id: string): T | undefined {
        const instance = this.instances[id];
        return instance && instance.state !== 'initializing' ? instance : undefined;
    }

    private _startInstance(id: string, options?: C, cause?: StartCause, changed?: string[]) {
        options ||= this.configFor(id);

        let summary = this.options.summarizeInstance?.(options) || '';
        if (summary) summary = ` (${summary})`;
        this.logMessage("info", chalk`Starting ${this.name}: '${id}'${summary}...`)

        const instance: T = new this.options.Host({
            id,
            hypervisor: this.hypervisor,
            namespace: this,
        }, options);

        instance.startCause = cause;
        if (changed?.length) instance.startChanged = changed;
        instance.on("lifecycle", (levent) => {
            this.emit("instance_lifecycle", instance, levent);
        })

        this.instances[id] = instance;

        const prom = (async () => {
            await this.waitForExclusiveAccess(id);
            let markDone: () => void;
            this.pastGate.set(id, { instance, done: new Promise<void>(r => { markDone = r }) });
            try {
                await instance._start();
            } catch (ex) {
                this.logMessage("error", `${this.name} '${id}' failed while starting up: `, ex.message);
                // We're intentionally forgoing immediate shutdown and cleanup - this allows the app's config watcher to remain active and restart the app
            }
            if (this.pastGate.get(id)?.instance === instance) this.pastGate.delete(id);
            markDone!();
            this.startups.delete(instance);
        })();
        this.startups.set(instance, prom);

        return prom;
    }

    private shutdownPromises = new Set<Promise<any>>();
    private _shutdownInstance(instance: string | T) {
        if (typeof instance == "string") {
            instance = this.instances[instance];
        }

        if (instance.state == 'stopping' || instance.state == 'stopped') return;

        const id = instance?.id;

        this.logMessage("info", `Stopping ${this.name}: '${id}'...`)

        if (instance != this.instances[id]) throw new Error(`Attempt to reinitialize an inactive ${this.name}`);

        delete this.instances[id];

        const prom = (async () => {
            try {
                // Don't tear down files that exclusive work is using
                await this.waitForExclusiveAccess(id);
                // Show (and enforce) `stopping` now: a start still in flight aborts at its next checkpoint instead of running on for up to the wait below
                instance.beginShutdown();
                // Let its own start finish (or abort) first. Other instances' starts don't matter here
                const startup = this.startups.get(instance);
                if (startup) {
                    try {
                        await timeoutPromise(5000, startup, () => {
                            this.logMessage("warn", `Shutting down ${this.name} '${id}', which never finished startup`);
                        })
                    } catch (ex) { }
                }
                await instance._shutdown();
            } catch (ex) {
                this.logMessage("error", `${this.name} '${id}' failed while shutting down: `, ex.message);
                throw ex;
            } finally {
                this.shutdownPromises.delete(prom)
            }
        })();

        this.shutdownPromises.add(prom);

        return prom;
    }

    sync(desired: Record<string, C>) {
        if (this.hypervisor.state != "running") return;

        const syncPromises: Promise<any>[] = [];

        const currentInstances = { ...this.instances }

        // TODO Better support for dependencies.
        //   Each app to await other_app.state == 'started'.
        //   Restart apps here when one of it's deps change
        //   (This may be resolved by the cross-call subsystem)

        // A removed app that comes back later should not still be held
        for (const id of this.heldIds) {
            if (!desired[id] && !this.dynamicConfigs.has(id)) this.heldIds.delete(id);
        }

        // Kill running apps that shouldn't be
        for (let [id, instance] of Object.entries(currentInstances)) {
            if (!desired[id] && !this.dynamicConfigs.has(id)) {
                const p = this._shutdownInstance(instance);
                syncPromises.push(p);
            }
        }

        // Notify apps of config changes. Allow app to decide if it can handle it, or if it needs a reboot.
        // (Each application manages this for itself)

        // Startup apps that should be running, but aren't
        for (let [id, options] of Object.entries(desired)) {
            if (!this.instances[id] && !this.stoppedOverrides.has(id)) {
                const p = this._startInstance(id, options);
                syncPromises.push(p);
            }
        }

        return syncPromises
    }
}
