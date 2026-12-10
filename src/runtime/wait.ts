import { current } from "../hypervisor/current";
import { appmobx } from "../plugins/mobx";
import { ResumablePromise } from "./resumable";
import { ResumableMethod } from "./resumable/resumable_method";
import { SerializeContext, type ResumableWait } from "./resumable/resumable_promise";
import { _parseTDFormatInternal, parseDuration } from "./schedule";
import { sleep, sleep_until } from "./sleep";

interface WaitOptions {
    /** Milliseconds after which `await wait(condition)` rejects */
    timeout?: number;
    /** Milliseconds the condition must stay true before resolving */
    for?: number;
}

export function wait(time: string): ResumablePromise<any>;
export function wait(ms: number): ResumablePromise<any>;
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
            return sleep(parseDuration(a));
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
            // TODO: `for` should support a string
            if (!this.options.for) {
                appmobx.when(() => this.evaluate_expression(strexec_context), {
                    timeout: this.options.timeout || undefined,
                }).then(this._resolve, this._reject);
            } else {
                let tmr: any;

                const reaction = appmobx.reaction(() => this.evaluate_expression(strexec_context), (value) => {
                    if (value) {
                        tmr ??= setTimeout(() => {
                            reaction();
                            this._resolve();
                        }, this.options.for);
                    } else {
                        tmr && clearTimeout(tmr);
                        tmr = null;
                    }
                }, { fireImmediately: true });

                if (this.options.timeout) {
                    const cancelTimer = setTimeout(() => {
                        tmr && clearTimeout(tmr);
                        tmr = null;
                        reaction();
                        this._reject(new Error("Timeout"));
                    }, this.options.timeout);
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
