import { current } from "../hypervisor/current";
import { appmobx } from "../plugins/mobx";
import { ResumablePromise } from "./resumable";
import { ResumableMethod } from "./resumable/resumable_method";
import { SerializeContext, type ResumableWait } from "./resumable/resumable_promise";
import { toMs, type Duration } from "../common/duration";
import { _parseTDFormatInternal } from "./schedule";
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
 * @param time A duration (`"5m"`, `"1h 30m"`; see `schedule.parseDuration`), or a time in the `schedule.schedule`
 *   format (any string with `:`, `/`, `AM`/`PM` or `sun`, eg `"7:00 AM"`, `"sunset+0:30"`), which waits until its next occurrence
 */
export function wait(time: string): ResumablePromise<any>;
/** Wait `ms` milliseconds. Resumable */
export function wait(ms: number): ResumablePromise<any>;
/**
 * Wait until `expr` returns true. `expr` is tracked with MobX, so it re-runs when the observables it reads change
 * (eg `ha.states`). Resolves at once if it is already true.
 *
 * Resumable: inside a `@resumable` method, `expr` is saved as its source text and evaluated again after a restart.
 * It may use `this`, the method's parameters and module-level imports, but not other local variables.
 */
export function wait(expr: (() => boolean), options?: WaitOptions): ResumablePromise<any>;
export function wait(a, b?) {
    if (typeof a == 'function') {
        return new StateWaiter(a, b || {});
    } else if (typeof a == 'number') {
        return sleep(a);
    } else if (typeof a == 'string') {
        if (a.match(/[:\/]|sun|AM|PM/)) {
            const p = _parseTDFormatInternal(a, {});
            return sleep_until(p.nextAfter(Date.now()).toDate());
        } else {
            return sleep(toMs(a));
        }
    }
}

class StateWaiter extends ResumablePromise<void> {
    constructor(private expr: (() => boolean) | string, private options: WaitOptions = {}) {
        super();
        this.options ??= {};
    }

    static {
        ResumablePromise.defineClass({
            type: 'wait',
            resumer: (data) => {
                const { expr, ...rest } = data;
                return new StateWaiter(expr, rest);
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

    private _initialized = false;

    then<TResult1 = void, TResult2 = never>(onfulfilled?: (value: void) => TResult1 | PromiseLike<TResult1>, onrejected?: (reason: any) => TResult2 | PromiseLike<TResult2>, resumable?: ResumablePromise<any> | boolean): Promise<TResult1 | TResult2> {
        if (!this._initialized && resumable !== true) {
            this._initialized = true;
            const strexec_context = resumable instanceof ResumableMethod ? resumable : undefined;
            const forMs = toMs(this.options.for);
            const timeoutMs = toMs(this.options.timeout);
            if (!forMs) {
                appmobx.when(() => this.evaluate_expression(strexec_context), {
                    timeout: timeoutMs || undefined,
                }).then(this._resolve, this._reject);
            } else {
                let tmr: any;

                const reaction = appmobx.reaction(() => this.evaluate_expression(strexec_context), (value) => {
                    if (value) {
                        tmr ??= setTimeout(() => {
                            reaction();
                            this._resolve();
                        }, forMs);
                    } else {
                        tmr && clearTimeout(tmr);
                        tmr = null;
                    }
                }, { fireImmediately: true });

                if (timeoutMs) {
                    const cancelTimer = setTimeout(() => {
                        tmr && clearTimeout(tmr);
                        tmr = null;
                        reaction();
                        this._reject(new Error("Timeout"));
                    }, timeoutMs);
                    this.finally(() => clearTimeout(cancelTimer));
                }
            }
        }
        return super.then(onfulfilled, onrejected, resumable);
    }

    serialize(ctx: SerializeContext) {
        ctx.set_type("wait");
        ctx.side_effects(false);
        return {
            expr: typeof this.expr === "string" ? this.expr : this.expr.toString(),
            // TODO: timeout should be converted to a timestamp
            timeout: this.options.timeout,
            for: this.options.for,
        }
    }
}
