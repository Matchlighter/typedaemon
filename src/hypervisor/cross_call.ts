import * as path from "path";
import { randomUUID } from "crypto";

import { _isComputingDerivation, computed, createAtom, onBecomeUnobserved } from "mobx";
import type { Atom, IComputedValue } from "mobx/dist/internal";

import type { CrossCallOutcome } from "../common/shared_types";
import { isThenable, serializable } from "../common/util";
import { ResumablePromise } from "../runtime/resumable";
import { SerializeContext } from "../runtime/resumable/resumable_promise";
import { ApplicationInstance } from "./application_instance";
import { current } from "./current";
import { Hypervisor } from "./hypervisor";
import { logMessage } from "./logging";
import { PersistentStorage } from "./persistent_storage";
import { sharedListener } from "../common/shared_listener";
import { CrossCallHistory } from "./cross_call_history";

export interface CrossAppCall {
    uuid: string;
    source_app: string;
    target_app: string;
    method: string;
    parameters?: any[];
    value?: any;
    result?: 'accept' | 'reject_raw' | 'reject_error';
    status: "pending" | "started" | "returning";
    awaited: boolean;
    start_by?: number;
    /** epoch ms the call was made (absent on calls persisted by older versions) */
    created_at?: number;
    /** epoch ms the target started running it */
    started_at?: number;
    /** epoch ms it finished (ran, timed out or was cancelled) */
    finished_at?: number;
    /** Set once finished */
    outcome?: CrossCallOutcome;
    /** epoch ms the source got the result. Only on the `returned` event: the call is gone from the store by then */
    returned_at?: number;
}

/**
 * A step in a call's life: `made`; `started` (the target runs it); `finished`, `cancelled` or `timed_out`; then `returned`
 * (the source got the result). A call whose awaiter is gone is `dropped` at any point
 */
export type CrossCallEventType = 'made' | 'started' | 'finished' | 'cancelled' | 'timed_out' | 'returned' | 'dropped';

export interface CrossCallEvent {
    type: CrossCallEventType;
    /** The call as of this event */
    call: Readonly<CrossAppCall>;
    /** epoch ms */
    at: number;
    /** The call left the store: its last event (`returned`, `dropped`, or the finish of a fire-and-forget call) */
    done: boolean;
    /** The call was made before TypeDaemon last started */
    resumed: boolean;
}

/** Options for {@link "@td"!ApplicationReference.callMethod} */
export interface CrosscallConfig {
    /**
     * Milliseconds the target app has to start the call. A call to an app that isn't running is saved and started
     * when the app starts; if that is later than this, the call is rejected instead. Default: no limit
     */
    pending_timeout?: number;
    /** Don't wait for the result. The call still runs */
    fire_and_forget?: boolean;
}

/** Options for {@link "@td"!ApplicationReference.readProperty} */
export interface CrossqueryConfig {
    /**
     * What to return while the target app isn't running:
     * - `"undefined"` (default): `undefined`
     * - `"throw"`: throw an error
     * - `"keep"`: the last value seen. Only inside a MobX derivation (eg `@computed`, `when()`); throws elsewhere
     * - a function: its return value
     */
    fallback?: "keep" | "throw" | "undefined" | (() => any);
    // reloading?: "keep" | "fallback" | "undefined" | (() => any);
}

export class UnknownCrossCallError extends Error { }
export class CrossCallError extends Error { }

class AppScopedStore {
    touchedCalls = new WeakSet<CrossAppCall>();
    pendingPromises: Record<string, CrossCallPromise> = {};
}

export class CrossCallStore {
    constructor(readonly hypervisor: Hypervisor) {
        this.storage = new PersistentStorage(path.join(hypervisor.operations_directory, ".cross_calls.jkv"))
        this.history = new CrossCallHistory(() => hypervisor.currentConfig?.dashboard?.cross_call_history);
    }

    /** The last finished calls (`dashboard.cross_call_history`) */
    readonly history: CrossCallHistory;

    /** Calls made before this run, until their last event */
    private resumed = new Set<string>();
    private listeners = new Set<(e: CrossCallEvent) => void>();

    /** `cb` gets every call event from now on (`readProperty` reads are not calls); returns a disposer */
    onEvent(cb: (e: CrossCallEvent) => void): () => void {
        const l = (e: CrossCallEvent) => cb(e);
        this.listeners.add(l);
        return () => { this.listeners.delete(l) };
    }

    private emit(type: CrossCallEventType, call: CrossAppCall, done = false) {
        const event: CrossCallEvent = { type, call, at: Date.now(), done, resumed: this.resumed.has(call.uuid) };
        if (done) {
            this.resumed.delete(call.uuid);
            this.history.add(event);
        }
        for (const l of this.listeners) {
            try { l(event) } catch (ex) { logMessage("error", "CrossAppCall event listener failed:", ex) }
        }
    }

    /** Delete a call that is over, as its last event */
    private finishCall(call: CrossAppCall, type: CrossCallEventType) {
        this.writeCall(call.uuid, undefined);
        this.emit(type, call, true);
    }

    /** Every persisted call that has not completed yet */
    listCalls(): CrossAppCall[] {
        return this.storage.keys.map(k => this.storage.getValue<CrossAppCall>(k)).filter(Boolean);
    }

    /** Give up a call still `pending` (not yet run by its target); the caller's promise rejects. Throws when it is not pending */
    cancelCall(uuid: string) {
        const call = this.storage.getValue<CrossAppCall>(uuid);
        if (!call) throw new UnknownCrossCallError(`No such cross-app call: ${uuid}`);
        if (call.status != "pending") throw new CrossCallError(`Call is ${call.status}, only pending calls can be cancelled`);
        this._awaiterCompleted(uuid, "reject", new Error("Cancelled from the dashboard"), "cancelled");
    }

    /** `cb` fires whenever a call is created, changes status or is dropped; returns a disposer */
    onChange(cb: () => void): () => void {
        return sharedListener(this.storage, 'change', cb);
    }

    private _appData = new WeakMap<ApplicationInstance, AppScopedStore>();

    private readonly storage: PersistentStorage;

    async load() {
        await this.storage.load();
        for (const uuid of this.storage.keys) this.resumed.add(uuid);
    }

    private app_state_atoms: Record<string, ReturnType<typeof createAtom>> = {};
    private query_observers: Record<string, IComputedValue<any>> = {};

    crossQueryProperty(source: ApplicationInstance, dest: string | ApplicationInstance, property: string, config: CrossqueryConfig = {}) {
        const destApp = dest instanceof ApplicationInstance ? dest : this.hypervisor.getApplication(dest);

        if (!destApp) throw new Error(`Unknown application "${dest}"`);

        const _fallback = () => {
            if (config.fallback == "throw") {
                throw new Error(`Application "${destApp.uuid}" is not running`)
            } else if (config.fallback == "undefined") {
                return undefined;
            } else if (typeof config.fallback == "function") {
                return config.fallback();
            }
        }

        if (_isComputingDerivation()) {
            // Get/create Atom that listens to App state
            if (!this.app_state_atoms[destApp.uuid]) {
                let dispose: (() => void) | undefined;
                let hot = false;
                const atom = this.app_state_atoms[destApp.uuid] = createAtom(`AppState-${destApp.uuid}`, () => {
                    hot = this.hypervisor.getApplication(destApp.uuid)?.state == "started";
                    // Only the destination's own lifecycle matters (`on` returns the emitter, not a disposer)
                    const listener = (app: ApplicationInstance, levent: string) => {
                        if (app.uuid != destApp.uuid) return;
                        const nhot = levent == "started";
                        if (nhot != hot) {
                            hot = nhot;
                            atom.reportChanged();
                        }
                    };
                    this.hypervisor.on("app_lifecycle", listener);
                    dispose = () => this.hypervisor.off("app_lifecycle", listener);
                }, () => {
                    delete this.app_state_atoms[destApp.uuid];
                    dispose?.();
                    dispose = undefined;
                })
            }
            const atom = this.app_state_atoms[destApp.uuid];

            // Get/create a computed that observes atom and dest[property]
            const key = `${destApp.uuid}-${property}`;
            if (!this.query_observers[key]) {
                let lastValue;
                this.query_observers[key] = computed(() => {
                    atom.reportObserved();
                    const cdestapp = this.hypervisor.getApplication(destApp.uuid);
                    if (cdestapp.state != "started") {
                        if (config.fallback == "keep") return lastValue;
                        return _fallback();
                    } else {
                        lastValue = cdestapp.invoke(() => cdestapp.instance[property]);
                        // TODO Assert POJSO
                        return lastValue;
                    }
                }, {});

                onBecomeUnobserved(this.query_observers[key], () => {
                    delete this.query_observers[key];
                })
            }
            const computed_value = this.query_observers[key];
            return computed_value.get();
        } else {
            if (config.fallback == "keep") throw new Error("fallback: keep is only valid in @computeds");
            if (destApp.state == 'started') {
                // TODO Assert POJSO
                return destApp.invoke(() => destApp.instance[property]);
            } else {
                return _fallback();
            }
        }
    }

    makeCrossAppCall(source: ApplicationInstance, dest: string | ApplicationInstance, method: string, parameters: any[] = [], config: CrosscallConfig = {}) {
        const destApp = dest instanceof ApplicationInstance ? dest : this.hypervisor.getApplication(dest);

        if (!destApp) throw new Error(`Unknown application "${dest}"`);

        const cac: CrossAppCall = {
            uuid: randomUUID(),
            source_app: source.uuid,
            target_app: destApp.uuid,
            method,
            parameters,
            status: "pending",
            awaited: !config.fire_and_forget,
            created_at: Date.now(),
        }

        if (config.pending_timeout) {
            cac.start_by = Date.now() + config.pending_timeout;
        }

        this.writeCall(cac);
        this.emit('made', cac);

        if (destApp?.state == 'started') {
            this.dispatchCallInDest(cac, destApp);
        }

        return new CrossCallPromise(cac.uuid);
    }

    async handleAppStart(app: ApplicationInstance) {
        const appuuid = app.uuid;
        const appData = this.appData(app);
        const touches = appData.touchedCalls;

        // This is called _after_ Resumables have been loaded (so touchedCalls and pendingPromises have been rebuilt)

        for (let uuid of this.storage.keys) {
            const call = this.storage.getValue(uuid) as CrossAppCall;
            if (!call) continue;
            if (call.target_app == appuuid) {
                if (call.status == "pending") {
                    // Start "pending" items where app is dest
                    if (call.start_by && call.start_by < Date.now()) {
                        app.logMessage("debug", `Expired Pending CrossCall observed. Returning: ${JSON.stringify(call)}`);
                        this._awaiterCompleted(uuid, "reject", new Error(`Timedout while pending`), "timed_out");
                    } else {
                        app.logMessage("debug", `Pending CrossCall observed. Starting: ${JSON.stringify(call)}`);
                        this.dispatchCallInDest(call, app);
                    }
                } else if (call.status == "started") {
                    // Clean dead (not awaiting anything) "started" where app is dest
                    if (!touches.has(call)) {
                        app.logMessage("debug", `Dropping dead (not awaiting) CrossCall: ${JSON.stringify(call)}`);
                        this.finishCall(call, 'dropped');
                    }
                }
            } else if (call.source_app == appuuid) {
                if (call.status == "returning") {
                    // Clean dead (not awaited by anything) "returning" where app is source
                    if (!touches.has(call)) {
                        app.logMessage("debug", `Dropping dead (not awaited) CrossCall: ${JSON.stringify(call)}`);
                        this.finishCall(call, 'dropped');
                    }
                }
            }
        }
    }

    /** `outcome`: why it ended, when not by running (`timed_out`, `cancelled`) */
    _awaiterCompleted(call_uuid: string, status: "accept" | "reject", value, outcome?: "timed_out" | "cancelled") {
        let call = this.storage.getValue<CrossAppCall>(call_uuid);
        if (!call) {
            logMessage("error", "Received CrossAppCall completion for an unknown call");
            return
        }

        call = { ...call, finished_at: Date.now() }
        if (status == "accept") {
            call.result = "accept";
            call.outcome = "ok";
            if (!serializable(value, [])) {
                if (call.awaited) logMessage("error", `CrossAppCall to ${call.target_app}.${call.method}() return non-JSON-serialiable`, value);
                call.result = "reject_error";
                call.outcome = "threw";
                value = "Cross-App Call returns must be JSON serializable";
            }
        } else {
            // Errors thrown inside an app's sandbox are of another realm, so `instanceof` alone misses them
            if (value instanceof Error || Object.prototype.toString.call(value) == "[object Error]") {
                if (call.awaited) logMessage("error", `CrossAppCall ${call.source_app}->${call.target_app}.${call.method}() threw:`, value);
                value = String(value);
                call.result = "reject_error";
                call.outcome = "threw";
            } else {
                call.result = "reject_raw";
                call.outcome = "rejected";
            }
        }
        if (outcome) call.outcome = outcome;
        call.value = value;
        const type = outcome ?? 'finished';

        // Fire-and-forget mode: nobody picks the result up
        if (!call.awaited) {
            this.finishCall(call, type);
            return;
        }

        call.status = "returning";

        const destApp = this.hypervisor.getApplication(call.source_app);
        if (destApp && destApp.state == 'started') {
            const adata = this.appData(destApp);
            const prom = adata.pendingPromises[call_uuid];

            if (prom) {
                this.emit(type, call);
                this.dispatchCallResolution(call, prom);
                return;
            }
        }

        this.writeCall(call);
        this.emit(type, call);
    }

    _setClientPromise(app: ApplicationInstance, call_uuid: string, prom: CrossCallPromise) {
        const call = this.storage.getValue<CrossAppCall>(call_uuid);
        if (!call) {
            prom.reject(new UnknownCrossCallError());
        } else if (call.status == "returning") {
            this.dispatchCallResolution(call, prom);
        } else {
            this.appData(app).pendingPromises[call_uuid] = prom;
        }
    }

    protected appData(by: ApplicationInstance) {
        if (!this._appData.has(by)) {
            this._appData.set(by, new AppScopedStore());
        }
        return this._appData.get(by);
    }

    _markCallTouched(by: ApplicationInstance, call_uuid: string) {
        const call = this.storage.getValue<CrossAppCall>(call_uuid);
        if (!call) return;
        this.appData(by).touchedCalls.add(call);
    }

    private dispatchCallInDest(call: CrossAppCall, dest: ApplicationInstance) {
        if (call.status != "pending") return;

        call = { ...call, status: 'started', started_at: Date.now() };
        this.writeCall(call);
        this.emit('started', call);

        dest.invoke(() => {
            try {
                const mthd = dest.instance[call.method] as Function;
                if (!mthd) {
                    throw new Error(`No method '${call.method}'`);
                }
                const iret = mthd.call(dest.instance, ...call.parameters);
                if (isThenable(iret)) {
                    new CrossCallWrapper(iret, call.uuid);
                } else {
                    this._awaiterCompleted(call.uuid, "accept", iret);
                }
            } catch (ex) {
                this._awaiterCompleted(call.uuid, "reject", ex);
            }
        })
    }

    private dispatchCallResolution(call: CrossAppCall, prom: CrossCallPromise) {
        if (call.result == "accept") {
            prom.resolve(call.value);
        } else if (call.result == "reject_error") {
            prom.reject(new CrossCallError(call.value));
        } else {
            prom.reject(call.value);
        }
        this.finishCall({ ...call, returned_at: Date.now() }, 'returned');
    }

    private writeCall(call: CrossAppCall)
    private writeCall(call_uuid: string, call: CrossAppCall)
    private writeCall(call_uuid: string | CrossAppCall, call?: CrossAppCall) {
        if (typeof call_uuid == 'object') {
            call = call_uuid;
            call_uuid = call.uuid;
        }
        this.storage.setValue(call_uuid, call, { min_time_to_disk: 0, max_time_to_disk: 1000 });
    }

    async dispose() {
        await this.storage.dispose();
    }
}

/**
 * Wraps a Promise in the CrossCall Server/Dest. Handles awaiting the server/dest logic and returning the result to CrossCallStore
 */
class CrossCallWrapper extends ResumablePromise<any> {
    constructor(readonly await_for: PromiseLike<any>, readonly call_uuid: string) {
        super();

        if (await_for instanceof ResumablePromise) {
            await_for.then(this.resolve.bind(this), this.reject.bind(this), this);
        } else {
            await_for.then(this.resolve.bind(this), this.reject.bind(this));
        }

        current.hypervisor.crossCallStore._markCallTouched(current.application, call_uuid);

        this.then(
            (result) => current.hypervisor.crossCallStore._awaiterCompleted(this.call_uuid, "accept", result),
            (err) => current.hypervisor.crossCallStore._awaiterCompleted(this.call_uuid, "reject", err),
            true
        );
    }

    static {
        ResumablePromise.defineClass<CrossCallWrapper>({
            type: 'cross-call-awaiter',
            resumer: (data, { require }) => {
                return new this(require(data.await_for), data.call_uuid);
            },
        })
    }

    protected awaiting_for(): Iterable<PromiseLike<any>> {
        return [this.await_for]
    }

    serialize(ctx: SerializeContext) {
        ctx.set_type('cross-call-awaiter');
        ctx.side_effects(true);
        return {
            call_uuid: this.call_uuid,
            await_for: ctx.ref(this.await_for),
        }
    }
}

/**
 * ResumablePromise returned when making a CrossAppCall. Links with CrossCallStore and waits for the call to return
 */
class CrossCallPromise extends ResumablePromise<any> {
    constructor(readonly call_uuid: string) {
        super();

        this.application = current.application;
        current.hypervisor.crossCallStore._markCallTouched(current.application, call_uuid);

        this.do_unsuspend();
    }

    readonly application: ApplicationInstance;

    static {
        ResumablePromise.defineClass<CrossCallPromise>({
            type: 'cross-call-awaitee',
            resumer: (data) => {
                return new this(data.call_uuid);
            },
        })
    }

    resolve(arg: any): void {
        return super.resolve(arg)
    }
    reject(arg: any): void {
        return super.reject(arg)
    }

    protected do_unsuspend() {
        current.hypervisor.crossCallStore._setClientPromise(this.application, this.call_uuid, this);
    }

    protected do_suspend() {
        current.hypervisor.crossCallStore._setClientPromise(this.application, this.call_uuid, null);
    }

    serialize(ctx: SerializeContext) {
        ctx.set_type('cross-call-awaitee');
        ctx.side_effects(false);
        return {
            call_uuid: this.call_uuid,
        }
    }
}
