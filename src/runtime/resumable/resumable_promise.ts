
import { ExtensiblePromise } from "@matchlighter/common_library/promises";

import { ResumableStore } from ".";
import { decodeGraph } from "../../common/graph_json";
import { isThenable, serializable } from "../../common/util";
import { current } from "../../hypervisor/current";
import { logMessage } from "../../hypervisor/logging";

export interface FullySerializedResumable {
    id: string;
    type: string;
    dependencies?: string[];
    sideeffect_free?: boolean;
    /** Times a resume of this failed so far; kept so the dashboard can say how long it has been failing */
    failed_attempts?: number;
    data: any;
}

/** What a resumable is blocked on */
export type ResumableWait =
    | { kind: 'sleep'; until: number }
    | { kind: 'condition'; condition: string; since: number };

/** User-visible description of a resumable (a `@resumable` method call, a suspend-script run, or one that failed to resume) */
export interface ResumableDescription {
    type: 'resumable' | 'script';
    /** Resumable context id of the owner (`APPLICATION` for the app itself) */
    owner: string;
    method: string;
    params: unknown[];
    /** epoch ms */
    startedAt: number;
    /** App restarts survived */
    restarts: number;
    wait?: ResumableWait;
    failure?: { error: string; attempts: number };
}

type PromiseReference = number;

interface ResumerContext {
    require: (key: PromiseReference) => ResumablePromise;
    metadata?: FullySerializedResumable;
}
export interface SerializeContext {
    ref: (rp: PromiseLike<any>) => PromiseReference;
    set_type: (type: string) => void;
    side_effects: (has: boolean) => void;
}

interface Resumer<T extends ResumablePromise, S = ReturnType<T['serialize']>> {
    (data: S, context: ResumerContext): T;
}

interface ResumablePromiseClass<C extends ResumablePromise<any> = ResumablePromise> {
    type: string;
    resumer: Resumer<C>;
    // /** pure resumables are just waiters - there are no side-effects, so if nothing depends on one, it can just be dropped */
    // pure?: boolean;
}

export interface CanSuspendContext {
    link: (prom: PromiseLike<any>) => void
}

/**
 * A promise that a `@resumable` method can await and still be saved at shutdown: returned by `sleep`,
 * `sleep_until`, `wait`, `@resumable` methods, suspend-mode `@script` runs and cross-app calls.
 * Outside a resumable it behaves like an ordinary promise.
 */
export abstract class ResumablePromise<T = any> extends ExtensiblePromise<T> {
    /** @internal */
    static all<const T extends readonly PromiseLike<any>[]>(promises: T) {
        return ResumableAllPromise.create(promises as any) as ResumableAllPromise<T>;
    }

    /** @internal */
    static allSettled<const T extends readonly PromiseLike<any>[]>(promises: T) {
        return ResumableAllSettledPromise.create(promises as any) as ResumableAllSettledPromise<T>;
    }

    private static classifications: Record<string, ResumablePromiseClass> = {};
    /** @internal */
    static defineClass<C extends ResumablePromise>(cfg: ResumablePromiseClass<C>, cls?: C) {
        this.classifications[cfg.type] = cfg;
    }

    /** @internal */
    static resumePromises(data: FullySerializedResumable[]) {
        const by_id: Record<number, FullySerializedResumable> = {};
        const loaded_promises: Record<string, ResumablePromise> = {};

        const load = (key: string) => {
            if (!key) return null;

            let loaded = loaded_promises[key];

            if (!loaded) {
                const pdata = by_id[key] as FullySerializedResumable;
                if (!pdata) throw new Error(`No ResumablePromise with key ${key} in file`);
                const classif = this.classifications[pdata.type];

                const cdata = pdata.data;

                try {
                    loaded = classif.resumer(cdata, {
                        require: (dep_index) => load(pdata.dependencies[dep_index]),
                        metadata: pdata,
                    });
                } catch (ex) {
                    loaded = new FailedResume(
                        ex,
                        pdata,
                        pdata.dependencies.map(dep => load(dep)),
                        (pdata.failed_attempts ?? 0) + 1,
                    );
                }

                loaded_promises[key] = loaded;
            }

            return loaded;
        }

        for (let v of data) by_id[v.id] = v;
        for (let [k, v] of Object.entries(by_id)) {
            try {
                load(k);
            } catch (ex) { }
        }

        return loaded_promises
    }

    /** @internal */
    static serialize_all(promises: ResumablePromise[] | Generator<ResumablePromise>) {
        // Discovery Phase
        const promise_to_serialized = new Map<ResumablePromise, FullySerializedResumable>();

        function discover(obj: ResumablePromise) {
            if (!obj) return;
            if (promise_to_serialized.has(obj)) return;

            const id = String(cuid++);

            const srepr: FullySerializedResumable = {
                id,
                type: null,
                dependencies: [],
                sideeffect_free: false,
                data: {},
            };
            promise_to_serialized.set(obj, srepr as any);

            const context: SerializeContext = {
                ref: (prom) => {
                    if (!prom) return null;
                    if (!(prom instanceof ResumablePromise)) {
                        // Non-resumable promises shouldn't reach this point. If they do, that means
                        //   `can_suspend` logic is missing them
                        prom = new SettledPromise({ result: "reject_error", value: "Cannot suspend non-resumable Promise" });
                    }
                    const rp = prom as ResumablePromise;
                    discover(rp);
                    const dep_entry = promise_to_serialized.get(rp);
                    srepr.dependencies.push(dep_entry.id);
                    return srepr.dependencies.length - 1;
                },
                side_effects: (has: boolean) => {
                    srepr.sideeffect_free = !has;
                },
                set_type: (type: string) => {
                    srepr.type = type;
                }
            }

            if (obj.settled) {
                // Serialize settled promises as SettledPromise. A settled one needn't have been paused: eg. one held (not
                //   awaited) by a resumable, which nothing re-assesses once it settles
                if (!SettledPromise.can_suspend(obj)) {
                    obj = new SettledPromise({ result: "reject_error", value: "Promise result can't be persisted" });
                } else if (!(obj instanceof SettledPromise)) {
                    obj = SettledPromise.for_resumable(obj);
                }
            } else if (!obj.suspended || obj.force_suspended) {
                // If not suspended, convert to error SettledPromise
                obj = new SettledPromise({ result: "reject_error", value: "Promise would not suspend" });
            }

            let sdata;
            try {
                sdata = obj.serialize(context);
                JSON.stringify(sdata);
            } catch (ex) {
                logMessage("error", "Failed to serialize resumable", ex);

                // If a serialization error occurs, store as error-type SettledPromise
                sdata = new SettledPromise({ result: "reject_error", value: "Error serializing promise during suspension" }).serialize(context);
            }
            srepr.data = sdata;
            if (obj instanceof FailedResume) srepr.failed_attempts = obj.attempts;

            for (let aw of obj.awaited_by()) {
                discover(aw);
            }
        }

        let cuid = 0;
        for (let rp of promises) {
            discover(rp);
        }

        // Commit Phase
        const serialized_by_id: Record<string, FullySerializedResumable> = {};
        for (let [promise, serialized] of promise_to_serialized.entries()) {
            serialized_by_id[serialized.id] = serialized;
        }

        const commit_ids = new Set<string>();

        function commit_item(id: string) {
            if (commit_ids.has(id)) return;

            commit_ids.add(id);

            const info = serialized_by_id[id];
            for (let depid of info.dependencies) {
                commit_item(depid);
            }
        }

        for (let [promise, serialized] of promise_to_serialized.entries()) {
            if (!serialized.sideeffect_free) {
                commit_item(serialized.id);
            }
        }

        return [...commit_ids].map(id => serialized_by_id[id])
    }

    /** @internal */
    static get_store = () => {
        return current.application.resumableStore;
    }

    constructor() {
        super();
        this._store = ResumablePromise.get_store();
        this._store.track(this);
    }

    protected readonly _store: ResumableStore;

    /**
     * Plumbing (sleepers, callbacks, `all`) is nothing a user started: only resumables worth listing describe themselves
     * @internal
     */
    describe(): ResumableDescription | undefined { return undefined }

    /**
     * What this is blocked on, if it is: its own wait, else that of whatever it awaits
     * @internal
     */
    describeWait(): ResumableWait | undefined {
        for (const p of this.awaiting_for()) {
            const w = p instanceof ResumablePromise ? p.describeWait() : undefined;
            if (w) return w;
        }
    }

    /**
     * epoch ms this promise was created (or, if resumed, loaded)
     * @internal
     */
    readonly createdAt = Date.now();

    then<TResult1 = T, TResult2 = never>(
        onfulfilled?: (value: T) => TResult1 | PromiseLike<TResult1>,
        onrejected?: (reason: any) => TResult2 | PromiseLike<TResult2>,
        resumable: ResumablePromise<any> | boolean = false,
    ): Promise<TResult1 | TResult2> {
        if (!resumable) {
            this.has_non_resumable_awaiters = true;
        } else if (resumable instanceof ResumablePromise) {
            this.resumable_awaiters.push(resumable);
        }
        return super.then(onfulfilled, onrejected);
    }

    catch<TResult1 = T>(
        onrejected?: (reason: any) => TResult1 | PromiseLike<TResult1>,
        resumable: ResumablePromise<any> | boolean = false,
    ): Promise<TResult1> {
        return this.then(null, onrejected, resumable);
    }

    finally(
        handle: () => void,
        resumable: ResumablePromise<any> | boolean = false,
    ) {
        return this.then(handle, async (err) => {
            await handle();
            throw err;
        }, resumable);
    }

    /** @internal */
    isCancellable() {
        return false;
    }

    protected _cancel(reason?: any) {
        this.force_suspend();
        this.reject(reason);
    }

    /** @internal */
    protected cancel(reason: any = new PromiseCancelled()) {
        if (!this.isCancellable()) {
            throw new Error("Cannot cancel a ResumablePromise that is not cancellable");
        }

        for (let awaiting of this.awaiting_for()) {
            // Cancel any sub-promises as well.
            // TODO Should we inject at all levels, or just the deepest level?
            // TODO Only cancel the inner promise if we're the only awaiter?
            //   Cancel all cancellable that have only this awaiter?
            if (awaiting instanceof ResumablePromise && awaiting.isCancellable() && awaiting.awaited_by().length <= 1) {
                awaiting.cancel(reason);
            }
        }

        if (!reason || typeof reason === 'string') {
            reason = new PromiseCancelled(reason);
        }

        this._cancel(reason);
    }

    private _promise_state: "accepted" | "rejected";
    private _promise_result: any;
    /** @internal */
    get settled() { return !!this._promise_state }
    /** @internal */
    get promise_state() { return this._promise_state }
    /** @internal */
    get promise_value() { return this._promise_result }

    /** @internal */
    protected resolve(arg: T) {
        this._promise_state = "accepted";
        this._promise_result = arg;
        return this._resolve(arg);
    }

    /** @internal */
    protected reject(reason: any) {
        this._promise_state = "rejected";
        this._promise_result = reason;
        return this._reject(reason);
    }

    /** @internal */
    protected awaited_by() {
        return this.resumable_awaiters;
    }

    /** @internal */
    protected awaiting_for(): Iterable<PromiseLike<any>> {
        return [];
    }

    /** @internal */
    protected can_suspend() {
        return true;
    }

    /**
     * Why this isn't suspended (while the store is shutting down), if it isn't: the first reason it can't be persisted
     *   as it stands. `undefined` when it is suspended, or only waits for whatever awaits it to suspend.
     * @internal
     */
    suspendBlocker(): string | undefined {
        if (this.suspended && !this.force_suspended) return;
        if (this.settled) {
            return SettledPromise.can_suspend(this) ? undefined : "its result can't be persisted";
        }
        if (this.has_non_resumable_awaiters) return "it is awaited by non-resumable code (eg. a plain async function, or a .then()/.catch())";
        for (const awaitee of this.awaiting_for()) {
            if (!(awaitee instanceof ResumablePromise)) return "it awaits a non-resumable Promise (eg. one returned by a plain async function)";
        }
        if (!this.can_suspend()) return this.cannot_suspend_reason();
    }

    /**
     * Why `can_suspend()` says no
     * @internal
     */
    protected cannot_suspend_reason() {
        return "it can't be suspended";
    }

    private has_non_resumable_awaiters = false;
    private resumable_awaiters: ResumablePromise<any>[] = [];

    private _suspended = false;
    /** @internal */
    get suspended() { return this._suspended }

    /** @internal */
    protected full_tree(history?: Set<PromiseLike<any>>) {
        history ||= new Set();
        if (history.has(this)) return;

        history.add(this);

        for (let p of this.awaited_by()) {
            if (p instanceof ResumablePromise) {
                p.full_tree(history);
            } else {
                history.add(p);
            }
        }
        for (let p of this.awaiting_for()) {
            if (p instanceof ResumablePromise) {
                p.full_tree(history);
            } else {
                history.add(p);
            }
        }

        return history;
    }

    /** @internal */
    protected do_suspend() { }
    /** @internal */
    protected do_unsuspend() { }

    private _force_suspended = false;
    /** @internal */
    get force_suspended() { return this._force_suspended }

    /** @internal */
    force_suspend() {
        this._suspended = true;
        this._force_suspended = true;
        this.do_suspend();
    }

    /**
     * Re-determine if this Promise should be paused or running
     * @internal
     */
    compute_paused() {
        let desired_pause = true;

        if (this._store.state == "active") {
            desired_pause = false;
        } else {
            if (this.settled) {
                desired_pause = SettledPromise.can_suspend(this);
            } else {
                if (this.has_non_resumable_awaiters) {
                    desired_pause = false;
                }
                for (let awaiter of this.awaited_by()) {
                    if (!awaiter.suspended) desired_pause = false;
                }
                for (let awaitee of this.awaiting_for()) {
                    if (!(awaitee instanceof ResumablePromise)) {
                        desired_pause = false;
                    }
                }
                if (!this.can_suspend()) {
                    desired_pause = false;
                }
            }
        }

        if (desired_pause != this.suspended) {
            this._store.computeBatcher.perform(() => {
                this._suspended = desired_pause;
                if (this.suspended) {
                    this.do_suspend();
                } else {
                    this.do_unsuspend();
                }

                // Re-assess to the right
                for (let awaitee of this.awaiting_for()) {
                    if (awaitee instanceof ResumablePromise) awaitee.compute_paused();
                }
            })
        }
    }

    /** @internal */
    abstract serialize(ctx: SerializeContext): any;
}

/** The error a cancelled promise rejects with when no other reason is given */
export class PromiseCancelled extends Error {
    constructor(reason?: any) {
        super(reason ?? "Promise was cancelled");
        this.name = "PromiseCancelled";
    }
}

/** A promise that can be cancelled: it rejects with `reason`, and what it was waiting on is stopped */
export interface ICancellablePromise {
    /** `reason` defaults to a `PromiseCancelled` */
    cancel(reason?: any): void;
}

/** A {@link ResumablePromise} that can be cancelled */
export abstract class CancellableResumablePromise<T = any> extends ResumablePromise<T> implements ICancellablePromise {
    isCancellable() {
        return true;
    }

    cancel(reason?: any) {
        super.cancel(reason);
    }
}

export class ResumableAllPromise<const T extends readonly PromiseLike<any>[]> extends ResumablePromise<T> {
    constructor(protected entries: PromiseLike<any>[]) {
        super();
        this.entries = entries.map(p => {
            if (isThenable(p)) {
                return p;
            } else {
                return new SettledPromise({ result: 'accept', value: p });
            }
        })
        this.followPromises();
    }

    static create(promises: any[]) {
        return new this(promises.map(p => {
            if (isThenable(p)) {
                return p;
            } else {
                return new SettledPromise({ result: 'accept', value: p });
            }
        }))
    }

    static {
        ResumablePromise.defineClass<ResumableAllPromise<any>>({
            type: 'all',
            resumer: (data, { require }) => {
                const entries = data.entries.map((e) => require(e));
                return new this(entries);
            },
        })
    }

    protected followPromises() {
        trackPromiseList(this.entries, (settled) => {
            if (settled.promise_state != 'accepted') this.reject(settled.promise_value);
            this.check_all_settled();
        });

        this.check_all_settled();
    }

    protected check_all_settled() {
        if (allSettled(this.entries)) {
            this.resolve_from_entries();
        } else {
            this.compute_paused();
        }
    }

    protected resolve_from_entries() {
        this.resolve(this.entries.map(fp => {
            return (fp as SettledPromise<any>).promise_value;
        }) as any);
    }

    protected awaiting_for() {
        return this.entries;
    }

    serialize(ctx: SerializeContext) {
        ctx.set_type('all');
        ctx.side_effects(false);
        return {
            entries: this.entries.map(e => ctx.ref(e)),
        }
    }
}

type PromiseList = readonly PromiseLike<any>[]
type MappedPromiseSettledReult<T extends PromiseList> = { [K in keyof T]: PromiseSettledResult<T[K]> };

export class ResumableAllSettledPromise<const T extends PromiseList> extends ResumablePromise<MappedPromiseSettledReult<T>> {
    constructor(protected entries: PromiseLike<any>[]) {
        super();
        this.entries = entries.map(p => {
            if (isThenable(p)) {
                return p;
            } else {
                return new SettledPromise({ result: 'accept', value: p });
            }
        })
        this.followPromises();
    }

    static create(promises: any[]) {
        return new this(promises.map(p => {
            if (isThenable(p)) {
                return p;
            } else {
                return new SettledPromise({ result: 'accept', value: p });
            }
        }))
    }

    static {
        ResumablePromise.defineClass<ResumableAllSettledPromise<any>>({
            type: 'all_settled',
            resumer: (data, { require }) => {
                const entries = data.entries.map((e) => require(e));
                return new this(entries);
            },
        })
    }

    protected followPromises() {
        const entries = this.entries;
        trackPromiseList(entries, (settled) => {
            this.check_all_settled();
        });
        this.check_all_settled();
    }

    protected check_all_settled() {
        if (allSettled(this.entries)) {
            this.resolve_from_entries();
        } else {
            this.compute_paused();
        }
    }

    protected resolve_from_entries() {
        this.resolve(this.entries.map(p => {
            const fp = p as ResumablePromise<any>;
            if (fp.promise_state == 'accepted') return { status: "fulfilled", value: fp.promise_value };
            if (fp.promise_state == 'rejected') return { status: "rejected", reason: fp.promise_value };
        }) as any);
    }

    protected awaiting_for() {
        return this.entries;
    }

    serialize(ctx: SerializeContext) {
        ctx.set_type('all_settled');
        ctx.side_effects(false);
        return {
            entries: this.entries.map(e => ctx.ref(e)),
        }
    }
}

export class FailedResume extends ResumablePromise<any> {
    constructor(
        readonly error: Error,
        protected readonly serialized: FullySerializedResumable,
        protected readonly loaded_dependencies: ResumablePromise[],
        /** Resume attempts so far, this one included */
        readonly attempts = 1,
    ) {
        super();

        // Track promises, swapping them for SettledPromise when they settle
        trackPromiseList(loaded_dependencies, null, {
            always_swap: true,
        });
    }

    /** Other failed resumes that wait on this one */
    get dependencies(): readonly ResumablePromise[] { return this.loaded_dependencies }

    describe(): ResumableDescription | undefined {
        const data = this.serialized.data;
        if (!data?.scope?.method) return undefined;
        return {
            type: data.script ? 'script' : 'resumable',
            owner: String(data.scope.owner),
            method: data.scope.method,
            params: FailedResume.parameters(data),
            startedAt: data.started_at ?? this.createdAt,
            restarts: data.restarts ?? 0,
            failure: { error: this.error?.message ?? String(this.error), attempts: this.attempts },
        };
    }

    /**
     * The call parameters of `@resumable` data (see resumable_method decodeResumableFrame; older data has them in `scope`).
     *   The data failed to resume, possibly because it is corrupt: listing it must not fail too, so it shows none then.
     */
    private static parameters(data: any): unknown[] {
        try {
            // Promises in the frame (persisted as dependencies) show as undefined
            return (data.frame ? decodeGraph(data.frame, () => undefined).parameters : data.scope.parameters) ?? [];
        } catch {
            return [];
        }
    }

    /** Give up on it: whatever awaits it sees a cancellation, and it is no longer persisted */
    discard() {
        if (!this.settled) this.reject(new PromiseCancelled("Discarded"));
    }

    serialize(ctx: SerializeContext) {
        ctx.set_type(this.serialized.type);
        ctx.side_effects(!this.serialized.sideeffect_free);
        for (let p of this.loaded_dependencies) {
            ctx.ref(p);
        }
        return this.serialized.data;
    }
}

interface SerializedSettledPromise {
    value: any;
    result: 'accept' | 'reject_raw' | 'reject_error';
}

export class SettledPromise<T> extends ResumablePromise<T> {
    constructor(readonly state: SerializedSettledPromise) {
        super();
        // Silence unhandled reject errors
        this.then(() => { }, () => { }, true);
        this.settle();
    }

    static {
        ResumablePromise.defineClass<SettledPromise<any>>({
            type: 'settled',
            resumer: (data, { require }) => {
                return new this(data.state);
            },
        })
    }

    static can_suspend(resumable: ResumablePromise) {
        if (resumable.promise_state == "rejected" && resumable.promise_value instanceof Error) {
            return true
        } else {
            return serializable(resumable.promise_value, []);
        }
    }

    static for_resumable(resumable: ResumablePromise) {
        if (!resumable.settled) return resumable;
        if (resumable.promise_state == "accepted") {
            return new SettledPromise({ result: "accept", value: resumable.promise_value });
        } else if (resumable.promise_value instanceof Error) {
            return new SettledPromise({ result: "reject_error", value: resumable.promise_value.message });
        } else {
            return new SettledPromise({ result: "reject_raw", value: resumable.promise_value });
        }
    }

    protected settle() {
        const state = this.state;
        if (state.result == "accept") {
            this.resolve(state.value);
        } else if (state.result == "reject_error") {
            this.reject(new Error(state.value));
        } else {
            this.reject(state.value);
        }
    }

    protected can_suspend() {
        if (!super.can_suspend()) return false;
        return SettledPromise.can_suspend(this);
    }

    serialize(ctx: SerializeContext) {
        ctx.set_type('settled');
        ctx.side_effects(false);
        return {
            state: this.state,
        }
    }
}

function allSettled(promises: PromiseLike<any>[]) {
    for (let p of promises) {
        if (p instanceof ResumablePromise) {
            if (!p.settled) return false;
        } else {
            return false;
        }
    }
    return true;
}

function trackPromiseList(
    promises: PromiseLike<any>[],
    onSettle?: (settled: ResumablePromise<any>, listIndex: number) => void,
    { always_swap = false }: { always_swap?: boolean } = {},
) {
    promises.forEach((dep, idx) => {
        if (dep instanceof SettledPromise) return;

        // We can save some cycles if we only convert native promises to SettledPromise (and only let serialize_all convert if needed)
        const shouldConvert = always_swap || !(dep instanceof ResumablePromise);

        const then_args: any[] = [
            (result) => {
                if (shouldConvert) {
                    promises[idx] = new SettledPromise({ result: "accept", value: result });
                }
                onSettle?.(promises[idx] as any, idx);
            },
            (err) => {
                if (shouldConvert) {
                    if (err instanceof Error) {
                        promises[idx] = new SettledPromise({ result: "reject_error", value: err.message });
                    } else {
                        promises[idx] = new SettledPromise({ result: "reject_raw", value: err });
                    }
                }
                onSettle?.(promises[idx] as any, idx);
            },
        ]

        if (dep instanceof ResumablePromise) then_args.push(true);

        dep.then(...then_args);
    })
}

abstract class ResumableCallback<T> extends ResumablePromise<any> {
    constructor(readonly await_for: PromiseLike<any>, readonly state: T) {
        super();

        this.constructed();

        if (await_for instanceof ResumablePromise) {
            await_for.then(this.resolve.bind(this), this.reject.bind(this), this);
        } else {
            await_for.then(this.resolve.bind(this), this.reject.bind(this));
        }
    }

    protected constructed() { }

    protected awaiting_for(): Iterable<PromiseLike<any>> {
        return [this.await_for]
    }

    serialize(ctx: SerializeContext) {
        ctx.side_effects(true);
        return {
            await_for: ctx.ref(this.await_for),
            state: this.state,
        }
    }
}

export function resumableCallbackFactory<T>(
    id: string,
    construct: (state: T, promise: ResumableCallback<T>) => void,
) {
    class ResumableCallbackPromise extends ResumableCallback<T> {
        constructor(await_for: PromiseLike<any>, state: T) {
            super(await_for, state);
            construct(state, this);
        }

        serialize(ctx: SerializeContext) {
            ctx.set_type(`callback:${id}`);
            return super.serialize(ctx);
        }
    }

    ResumablePromise.defineClass<ResumableCallbackPromise>({
        type: `callback:${id}`,
        resumer: (data, { require }) => {
            return new ResumableCallbackPromise(require(data.await_for), data.state);
        }
    });

    return (await_for: PromiseLike<any>, state: T) => {
        return new ResumableCallbackPromise(await_for, state) as ResumablePromise<any>;
    }
}
