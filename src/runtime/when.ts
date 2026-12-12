
import { toMs, type Duration } from "../common/duration";
import { current } from "../hypervisor/current";
import { notePluginAnnotation } from "../plugins/base";
import { appmobx } from "../plugins/mobx";

/** `repeat` options of {@link when} */
export interface RepeatConfig {
    /** The interval (milliseconds or a duration string) between repeats. Defaults to `for`; one of the two is required (throws otherwise) */
    interval?: Duration;
    /** The maximum number of times to repeat (including the first call) */
    times?: number;
    /** The maximum amount of time (milliseconds or a duration string) to repeat over */
    duration?: Duration;
}

/** `resume` options of {@link when} */
export interface ResumeConfig {
    /** Key the timer is saved under. Required when `when()` is called with a function; defaults to `decorated-method:<method name>` for a decorator */
    id?: string;
    /** Age (milliseconds or a duration string) after which timers will not be resumed. Default 86_400_000 (24 hours); `null` = no limit */
    max?: Duration | null;
}

/** Options of {@link when} */
export interface WhenOptions {
    /** How long (milliseconds or a duration string) the expression must remain true before invoking the function */
    for?: Duration;

    /** Continue calling the function as long as the expression is true. `true` uses `for` as the interval */
    repeat?: boolean | RepeatConfig;

    /** Indicates that the `for`/`repeat` timer should be maintained across restarts */
    resume?: boolean | ResumeConfig;

    /**
     * Treat `expr` already being true when the watch starts as becoming true: the `for`/`repeat` timer starts then.
     * Default `false` (only a false-to-true change counts). A saved `resume` timer carries on either way.
     */
    fireImmediately?: boolean;
}

/** What {@link when} returns: use it as a method decorator, or call it with a callback */
export interface WhenDecorator<S> {
    /** Start watching now; returns a function that stops it. The watch also stops when the app stops */
    (callback: (self: S) => any): (() => void);
    (decoratee: any, ctx: ClassMethodDecoratorContext<S>): void;
}

/** Default `resume.max` (milliseconds): older saved timers are discarded rather than resumed */
export const WHEN_DEFAULT_RESUME_MAX = 24 * 60 * 60 * 1000;

function normalizeOptions(options: WhenOptions) {
    const forMs = toMs(options.for);
    let repeat: { interval?: number, times?: number, duration?: number };

    if (options.repeat === true) {
        repeat = {}
    } else if (options.repeat) {
        const { interval, duration, times } = options.repeat;
        repeat = { interval: toMs(interval), duration: toMs(duration), times };
    }

    if (repeat) {
        repeat.interval ??= forMs;

        if (!(repeat.interval > 0)) {
            throw new Error("Interval must be greater than 0");
        }
    }

    let resume: { id?: string, max?: number | null };
    if (options.resume === true) {
        resume = {};
    } else if (options.resume) {
        resume = { ...options.resume, max: toMs(options.resume.max) };
    }
    // `??=` would also replace an explicit `null` (no limit)
    if (resume && resume.max === undefined) resume.max = WHEN_DEFAULT_RESUME_MAX;

    return {
        for: forMs ?? 0,
        repeat,
        resume,
        fireImmediately: !!options.fireImmediately,
    }
}

/**
 * Run the function/method when `expr` becomes true, optionally once it has stayed true for `for`.
 *
 * `expr` is tracked with MobX: it re-runs when the observables it reads (eg `ha.states`) change, and the callback
 * runs when the result changes from false to true. If `expr` is already true when the watch starts (at app start,
 * for a decorator), that doesn't count: the callback first runs after `expr` has been false and become true again.
 * (A saved `resume` timer is the exception: it carries on.) Pass `fireImmediately: true` to count an already-true `expr` as becoming true. If `expr` turns false before `for` has passed, nothing runs.
 *
 * As a decorator, `expr` gets the app instance: `@when((self) => self.foo > 2)`.
 */
export function when<S>(
    expr: (self: S) => boolean,
    options?: WhenOptions,
) {
    const opts = normalizeOptions(options ?? {});

    const connect = (self, target) => {
        const app = current.application;

        let state: {
            active_timestamp: number;
            last_timestamp: number;
            count: number;
        } = null;

        let timer = null;
        let callbackIsRunning = false;

        if (opts.resume && !opts.resume.id) {
            throw new Error("resume: { id: } is required");
        }

        const write_state = () => {
            if (!opts.resume) return;
            app.persistedStorage.objectSet(`td:whens`, opts.resume.id, state || undefined, { min_time_to_disk: 10_000, max_time_to_disk: 60_000 });
        }

        const clear_state = () => {
            state = null;
            if (timer) {
                clearTimeout(timer);
                timer = null;
            }
            write_state();
        }

        const schedule_next = () => {
            write_state();

            if (!state) return;

            const toff = state.count == 0 ? opts.for : opts.repeat?.interval ?? 0;
            const next_timestamp = state.last_timestamp + toff;
            let diff = next_timestamp - Date.now();

            if (diff < 0) diff = 0;

            if (timer) {
                clearTimeout(timer);
                timer = null;
            }

            if (state.count == 0 || (
                opts.repeat && state.count < (opts.repeat.times ?? Infinity) && (!opts.repeat.duration || (next_timestamp - state.active_timestamp) < opts.repeat.duration)
            )) {
                timer = setTimeout(run, diff);
            }
        }

        const run = async () => {
            timer = null;
            if (!state) return;

            state.count++;
            state.last_timestamp = Date.now();

            schedule_next();

            if (callbackIsRunning) {
                console.warn("Callback is already running, skipping this run");
                return;
            }

            callbackIsRunning = true;
            try {
                await target(self);
            } finally {
                callbackIsRunning = false;
            }
        };

        if (opts.resume) {
            // TODO Cleanup of ancient/forgotten IDs would be good

            const allwhens = app.persistedStorage.getValue(`td:whens`) || {};
            state = allwhens[opts.resume.id] || null;

            if (state && opts.resume.max) {
                const time_since_last = (Date.now() - state.last_timestamp);

                if (time_since_last > opts.resume.max) {
                    console.warn(`Resuming when '${opts.resume.id}' is too old, skipping`);
                    clear_state();
                }
            }
        }

        const dispose = appmobx.reaction(() => expr(self), (isTrue) => {
            if (!isTrue) {
                clear_state();
                return;
            }

            state ??= {
                active_timestamp: Date.now(),
                last_timestamp: Date.now(),
                count: 0,
            }

            schedule_next();

        }, { fireImmediately: opts.fireImmediately || !!state });

        return () => {
            dispose();
            clear_state();
        }
    }

    const dec: WhenDecorator<S> = (target, context?) => {
        if (context) {
            if (opts.resume) opts.resume.id ??= `decorated-method:${context.name}`;
            notePluginAnnotation(context, (self) => {
                const inst_method: Function = self[context.name];
                connect(self, inst_method.bind(self));
            })
        } else {
            return connect(undefined, target);
        }
    }

    return dec;
}
