import { randomUUID } from "crypto";

import { ControlledPromise } from "@matchlighter/common_library/promises";

import { timeoutPromise } from "../../common/util";
import type { AppLifecycle } from "../../hypervisor/application_instance";
import { DEFAULT_SCRIPT_WAIT_TIMEOUT } from "../../hypervisor/config";
import { current } from "../../hypervisor/current";
import { notePluginAnnotation } from "../../plugins/base";
import { Executor } from "../regen_executor";
import { EXECUTOR_FACTORY, ResumableMethod } from "../resumable/resumable_method";
import { ICancellablePromise, PromiseCancelled } from "../resumable/resumable_promise";

import { hookScriptCallback, ResumableScriptStoreManager } from "./resumable";
import { ScriptOptions, ScriptStateStore } from "./store";

type ShutdownCleanerFactory = (sid: string, executor: Executor<any>, store: ScriptStateStore, complete: PromiseLike<any>) => () => Promise<void>;

/** Per-`shutdown` mode cleaner, registered on the app for each non-resumable run */
const SHUTDOWN_CLEANERS: Partial<Record<ScriptOptions["shutdown"], ShutdownCleanerFactory>> = {
    kill: (_sid, executor) => async () => {
        executor.cancel(new Error("Script killed due to application shutdown"));
    },
    // Hold shutdown until the run completes, up to the app's `script_wait_timeout`, then cancel it like `kill` (without
    // waiting: cancellation is cooperative). Queued runs are cancelled rather than started.
    wait: (sid, executor, store, complete) => async () => {
        store.cancelPending(new PromiseCancelled("Script cancelled due to application shutdown"));

        const app = current.application;
        const seconds = app.options?.script_wait_timeout ?? DEFAULT_SCRIPT_WAIT_TIMEOUT;
        const timedOut = await timeoutPromise(seconds * 1000, Promise.resolve(complete).then(() => false, () => false), () => true);
        if (timedOut) {
            app.logMessage("warn", `Script '${sid}' still running ${seconds}s after the app began stopping (script_wait_timeout). Cancelling it`);
            executor.cancel(new Error(`Script killed: still running ${seconds}s after application shutdown began`));
        }
    },
};

const SHUTTING_DOWN_STATES: ReadonlySet<AppLifecycle> = new Set(["stopping", "stopped", "dead"]);
const isShuttingDown = () => SHUTTING_DOWN_STATES.has(current.application?.state);

/**
 * Method decorator that controls what happens when an async method is called while earlier calls are still running,
 * like the `mode` of a Home Assistant script. See {@link ScriptOptions}.
 *
 * Each call returns a promise of the run's result that can be cancelled (`.cancel()`), or `false` if the call was
 * ignored (`single` mode, or over `limit`). With `shutdown: "suspend"` the promise is a {@link "@td/types"!ResumablePromise}.
 *
 * ```ts
 * @script({ mode: "restart", shutdown: "kill" })
 * async motion_light() { ... }
 * ```
 */
export function script(options: ScriptOptions) {
    options = { ...options, shutdown: options.shutdown ?? "wait" };
    // Typed generically over the decorated method so TS accepts it on async methods (TS1270).
    // NB: at runtime a rejected single/queued invocation returns `false`; that can't be expressed
    // while remaining assignable to the original method type.
    function decorator<This, Args extends any[], R>(
        f: (this: This, ...args: Args) => R,
        context?: ClassMethodDecoratorContext<This, (this: This, ...args: Args) => R>,
    ): (this: This, ...args: Args) => R & ICancellablePromise;
    function decorator(f: Function, context?: ClassMethodDecoratorContext): any {
        const sid = context?.name.toString() ?? randomUUID();

        let lookupStore: (ukey: string) => ScriptStateStore;

        // Known to the dashboard from app start, not only after the first call (`define` is idempotent)
        if (context) notePluginAnnotation(context, () => { current.application.scripts.define(sid, options) });

        if (options.shutdown == "suspend") {
            if (!context) throw new Error("May only use script({ shutdown: 'suspend' }) as a decorator!");

            start_wrapped[EXECUTOR_FACTORY] = f;

            lookupStore = (ukey: string) => {
                const superStore = ResumableScriptStoreManager.current();
                return superStore.lookupStore(sid, ukey);
            }

            // Make sure to save/load the queue on shutdown/startup
            notePluginAnnotation(context, async () => {
                const superStore = ResumableScriptStoreManager.current();
                await superStore.defineSubStore(sid, options);
            })
        } else {
            const local_store = {};
            lookupStore = (ukey: string) => {
                if (!local_store[ukey]) {
                    local_store[ukey] = new ScriptStateStore(options);
                    current.application.scripts.attach(sid, local_store[ukey]);
                }
                return local_store[ukey];
            }
        }

        function start_wrapped(...args): false | (PromiseLike<any> & ICancellablePromise) {
            current.application.scripts.define(sid, options);
            const ukey = typeof options.mode_key === "function" ? options.mode_key(args) : context?.name.toString() ?? "-";
            const store = lookupStore(ukey);

            // Don't start work that shutdown handling would miss
            if (SHUTDOWN_CLEANERS[options.shutdown] && isShuttingDown()) {
                current.application.logMessage("warn", `Script '${sid}' (shutdown: '${options.shutdown}') was called while the app is stopping. The call was dropped`);
                return false;
            }

            if (store.configuration.mode == "restart") {
                store.makeRoom(new PromiseCancelled("The Script has been called again, aborting this previous run."));
            } else if (store.total_count >= store.limit) {
                return false;
            }

            const executor: Executor<any> = f.call(this, ...args);

            if (options.shutdown == 'suspend') {
                const rmthd = new ResumableMethod(executor);
                rmthd.scope = {
                    owner: this,
                    method: context.name as string,
                    parameters: args,
                }
                rmthd.markAsScript();

                // Apply a special `then` that persists/manages the counting state
                hookScriptCallback(rmthd, { sid, ukey });

                // NO! `hookScriptCallback` handles pushing to the queue
                // // store.push(rmthd);
                store.refill();

                return rmthd;
            } else {
                const complete_promise = new ControlledPromise();

                executor.on_completed = (success, result) => {
                    store.checkin(executor);
                    if (success) {
                        complete_promise.resolve(result);
                    } else {
                        complete_promise.reject(result);
                    }
                };

                const script_cleaner = SHUTDOWN_CLEANERS[options.shutdown]?.(sid, executor, store, complete_promise);
                if (script_cleaner) {
                    const cleanups = current.application.cleanups.unorderedGroup(`script:${options.shutdown}`);
                    cleanups.push(script_cleaner);

                    const old_on_completed = executor.on_completed;
                    executor.on_completed = (...args) => {
                        cleanups.remove(script_cleaner);
                        old_on_completed?.(...args);
                    }
                }

                store.trackPending(executor, args);
                store.refill();

                return {
                    then: (onfulfilled, onrejected) => {
                        return complete_promise.then(onfulfilled, onrejected);
                    },
                    cancel: (reason?: any) => {
                        executor.cancel(reason);
                    },
                }
            }
        }

        return start_wrapped;
    }

    return decorator;
}
