
import { current } from "../hypervisor/current";
import { ResumablePromise } from "./resumable";
import { CancellableResumablePromise, SerializeContext, type ResumableWait } from "./resumable/resumable_promise";
import type { Moment } from "moment-timezone";

/**
 * Returned by {@link sleep} and {@link sleep_until}. Resolves with how late it fired, in ms
 * (large if the app was down when it was due). Can be cancelled.
 */
export class SleeperPromise extends CancellableResumablePromise<number>{
    /** @param sleep_until epoch ms to resolve at */
    constructor(readonly sleep_until: number) {
        super();
        this.do_unsuspend();
    }

    private timer;
    private application = current.application;

    static {
        ResumablePromise.defineClass<SleeperPromise>({
            type: 'sleep',
            resumer: (data) => {
                return new this(data.sleep_until);
            },
        })
    }

    describeWait(): ResumableWait {
        return { kind: 'sleep', until: this.sleep_until };
    }

    /** @internal */
    protected do_suspend(): void {
        this.clearTimeout();
    }

    /** @internal */
    protected do_unsuspend(): void {
        const sleep_until = this.sleep_until;
        const sleep_time = sleep_until - Date.now();
        const _setTimeout: typeof setTimeout = this.application.unsafe_vm.sandbox.setTimeout;
        if (sleep_time > 0) {
            this.timer = _setTimeout(() => {
                this.resolve(Date.now() - sleep_until);
            }, sleep_time)
        } else {
            this.resolve(Date.now() - sleep_until);
        }
    }

    private clearTimeout() {
        if (this.timer){
            const _clearTimeout: typeof clearTimeout = this.application.unsafe_vm.sandbox.clearTimeout;
            _clearTimeout(this.timer);
        }
    }

    serialize(ctx: SerializeContext) {
        ctx.set_type('sleep');
        ctx.side_effects(false);
        return {
            sleep_until: this.sleep_until,
        }
    }
}

/**
 * Wait `time_ms` milliseconds. Resumable: inside a `@resumable` method it is saved at shutdown and, after a restart,
 * finishes at the original time (straight away if that has passed).
 */
export function sleep(time_ms: number) {
    return new SleeperPromise(Date.now() + time_ms);
}

/** Wait until `u` (a `Date` or moment). Resumable, like {@link sleep}. For a time such as `"7:00 AM"`, use `wait` */
export function sleep_until(u: Date | Moment) {
    return new SleeperPromise(u.valueOf());
}

/** Same as {@link sleep_until} */
sleep.until = sleep_until;
