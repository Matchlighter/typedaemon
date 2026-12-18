import { current } from "../hypervisor/current";
import { appmobx } from "../plugins/mobx";
import { ResumablePromise } from "./resumable";
import { ResumableMethod } from "./resumable/resumable_method";
import { SerializeContext, type ResumableWait } from "./resumable/resumable_promise";
import { toMs, type Duration } from "../common/duration";
import { _requireNextDate, _parseTimeOrDuration, type ScheduleOpts } from "./schedule";
import { sleep, sleep_until } from "./sleep";

/** Options for `wait(condition)` */
export interface WaitOptions {
    /** Milliseconds or a duration string (eg `"10m"`) to wait before rejecting with an error. Default: no limit */
    timeout?: Duration;
    /** Milliseconds or a duration string (eg `"30s"`) the condition must stay true before resolving */
    for?: Duration;
}

/**
 * Wait for a time. Resumable: inside a `@resumable` method it is saved at shutdown and continues after a restart.
 *
 * @param time A time in the `schedule.schedule` format (eg `"7:00 AM"`, `"sunset-30m"`), which waits until its next
 *   occurrence, or else a duration (`"5m"`, `"1h 30m"`; see `schedule.parseDuration`). Throws if it is neither, or if the
 *   time has no future occurrence
 * @param options Timezone and location for a time; see `schedule.ScheduleOpts`
 */
export function wait(time: string, options?: ScheduleOpts): ResumablePromise<any>;
/** Wait `ms` milliseconds. Resumable */
export function wait(ms: number): ResumablePromise<any>;
/**
 * Wait until `expr` returns true, resolving `true`. `expr` is tracked with MobX, so it re-runs when the observables it
 * reads change (eg `ha.states`). Resolves at once if it is already true. See `wait.within` to get `false` on timeout instead of an error.
 *
 * Resumable: inside a `@resumable` method, `expr` is saved as its source text and evaluated again after a restart.
 * It may use `this`, the method's parameters and module-level imports, but not other local variables. A `timeout`
 * keeps its original deadline across a restart. So does a `for` hold: if the condition is still true when resumed, the
 * time it held before the restart counts (it is assumed to have held while TypeDaemon was down).
 */
export function wait(expr: (() => boolean), options?: WaitOptions): ResumablePromise<true>;
export function wait(a, b?): ResumablePromise<any> {
    if (typeof a == 'function') {
        return new StateWaiter(a, b || {});
    } else if (typeof a == 'number') {
        return sleep(a);
    } else if (typeof a == 'string') {
        const when = _parseTimeOrDuration(a, b);
        return when.kind == 'time' ? sleep_until(_requireNextDate(when.time, a)) : sleep(when.ms);
    }
}

/**
 * Wait until `expr` returns true, for at most `timeout`. Resolves `true` if it came true in time, `false` if not (where
 * `wait(expr, { timeout })` would reject). Resumable, like `wait(expr)`.
 *
 * ```ts
 * if (await wait.within(() => ha.states["binary_sensor.door"]?.state == "on", "30m")) return;
 * ```
 */
function within(expr: (() => boolean), timeout: Duration, options?: Omit<WaitOptions, "timeout">): ResumablePromise<boolean> {
    return new StateWaiter(expr, { ...options, timeout }, { timeout_result: false });
}

wait.within = within;

interface WaiterState {
    /** Absolute deadline (epoch ms), so a resumed wait keeps its original timeout rather than restarting it */
    timeout_at?: number;
    /** Resolve with this on timeout instead of rejecting */
    timeout_result?: false;
    /** When (epoch ms) the condition last became true, while holding `for`; saved so a resumed hold continues */
    held_since?: number;
}

class StateWaiter extends ResumablePromise<boolean> {
    private readonly state: WaiterState;

    constructor(private expr: (() => boolean) | string, private options: WaitOptions = {}, state: WaiterState = {}) {
        super();
        this.options ??= {};
        const timeoutMs = toMs(this.options.timeout);
        this.state = { ...state, timeout_at: state.timeout_at ?? (timeoutMs ? Date.now() + timeoutMs : undefined) };
    }

    static {
        ResumablePromise.defineClass({
            type: 'wait',
            resumer: (data) => {
                // State saved before `timeout_at` has a relative `timeout`, which restarts from now
                const { expr, timeout_at, timeout_result, held_since, ...options } = data;
                return new StateWaiter(expr, options, { timeout_at, timeout_result, held_since });
            },
        })
    }

    private evaluate_expression(context: ResumableMethod<any>) {
        if (typeof this.expr === "string") {
            try {
                const executor = context.executor;
                const scope = {
                    ...executor.options.parameter_scope,
                    _this: context?.scope?.owner,
                    [executor.options.context_name]: executor,
                }
                const res = current.application.appModule._eval_in_module(this.expr, scope);
                return res();
            } catch (e) {
                // NB: This should result in the promise hanging in limbo, and then being saved as is (so it has another chance to work after reboot)
                console.error("Error evaluating wait expression:", e);
                return null;
            }
        } else {
            return this.expr();
        }
    }

    describeWait(): ResumableWait {
        return { kind: 'condition', condition: typeof this.expr === "string" ? this.expr : this.expr.toString(), since: this.createdAt };
    }

    isCancellable(): boolean {
        return true;
    }

    protected _cancel(reason?: any) {
        this.teardown?.();
        super._cancel(reason);
    }

    private _initialized = false;
    /** Stops watching (the reaction and timers); set while the wait is live */
    private teardown?: () => void;

    then<TResult1 = boolean, TResult2 = never>(onfulfilled?: (value: boolean) => TResult1 | PromiseLike<TResult1>, onrejected?: (reason: any) => TResult2 | PromiseLike<TResult2>, resumable?: ResumablePromise<any> | boolean): Promise<TResult1 | TResult2> {
        if (!this._initialized && resumable !== true) {
            this._initialized = true;
            this.watch(resumable instanceof ResumableMethod ? resumable : undefined);
        }
        return super.then(onfulfilled, onrejected, resumable);
    }

    private watch(strexec_context: ResumableMethod<any> | undefined) {
        const forMs = toMs(this.options.for);
        const { timeout_at, timeout_result } = this.state;

        let hold: any;
        let deadline: any;
        let dispose: () => void;
        let done = false;

        const finish = (settle: () => void) => {
            if (done) return;
            done = true;
            this.teardown = undefined;
            clearTimeout(hold);
            clearTimeout(deadline);
            // Unset when the condition holds at once (no `for`): disposed below, once `reaction` returns
            dispose?.();
            settle();
        }

        dispose = appmobx.reaction(() => this.evaluate_expression(strexec_context), (value) => {
            if (!value) {
                clearTimeout(hold);
                hold = null;
                this.state.held_since = undefined;
            } else if (!forMs) {
                finish(() => this._resolve(true));
            } else if (hold == null) {
                const held_since = this.state.held_since ??= Date.now();
                hold = setTimeout(() => finish(() => this._resolve(true)), Math.max(0, held_since + forMs - Date.now()));
            }
        }, { fireImmediately: true });

        if (done) {
            dispose();
            return;
        }

        if (timeout_at != null) {
            // At least 1ms, so a wait resumed past its deadline still gets one evaluation (above) before timing out
            deadline = setTimeout(() => finish(() => {
                if (timeout_result === false) this._resolve(false);
                else this._reject(new Error("Timeout"));
            }), Math.max(1, timeout_at - Date.now()));
        }

        this.teardown = () => finish(() => { });
    }

    serialize(ctx: SerializeContext) {
        ctx.set_type("wait");
        ctx.side_effects(false);
        return {
            expr: typeof this.expr === "string" ? this.expr : this.expr.toString(),
            for: this.options.for,
            ...this.state,
        }
    }
}
