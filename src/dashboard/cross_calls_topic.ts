import type { CrossCallCaptureParams, CrossCallLogRow, CrossCallRow, CrossCallsDelta } from "./protocol";
import { coalesce, type TopicProvider } from "./topics";

/** Data-source seam of the `crossCalls` and `crossCallCapture` topics (see `hypervisorCrossCallsSource`) */
export interface CrossCallsSource {
    /** Unfinished calls */
    waiting(): CrossCallRow[];
    /** `cb` fires whenever `waiting()` may have changed */
    onWaitingChange(cb: () => void): () => void;
    /** The server's history of finished calls, oldest first */
    recent(): CrossCallLogRow[];
    /** How many finished calls the history keeps */
    historyLength(): number;
    /** `cb` gets each call added to the history from now on */
    onLogged(cb: (row: CrossCallLogRow) => void): () => void;
    /** `cb` gets every call that finishes from now on and matches `params` (history or not) */
    onFinished(params: CrossCallCaptureParams, cb: (row: CrossCallLogRow) => void): () => void;
}

export interface CrossCallsTopicOptions {
    /** Changes are sent in batches at this interval, so a burst of calls is one message */
    flushMs?: number;
}

/** Waiting calls plus the history. Deltas carry the fresh waiting list when it changed and the newly logged calls */
export function crossCallsTopic(source: CrossCallsSource, { flushMs = 100 }: CrossCallsTopicOptions = {}): TopicProvider<'crossCalls'> {
    return {
        snapshot: () => ({ waiting: source.waiting(), recent: source.recent(), historyLength: source.historyLength() }),
        subscribe: (_params, emit) => {
            let lastWaiting = JSON.stringify(source.waiting());
            let waitingChanged = false;
            let append: CrossCallLogRow[] = [];
            const flush = coalesce(flushMs, () => {
                const delta: CrossCallsDelta = {};
                if (waitingChanged) {
                    waitingChanged = false;
                    const waiting = source.waiting();
                    const json = JSON.stringify(waiting);
                    if (json !== lastWaiting) {
                        lastWaiting = json;
                        delta.waiting = waiting;
                    }
                }
                if (append.length) {
                    delta.append = append;
                    delta.historyLength = source.historyLength();
                    append = [];
                }
                if (delta.waiting || delta.append) emit(delta);
            });
            const offWaiting = source.onWaitingChange(() => { waitingChanged = true; flush.schedule() });
            const offLogged = source.onLogged(row => { append.push(row); flush.schedule() });
            return () => {
                offWaiting();
                offLogged();
                flush.cancel();
                append = [];
            };
        },
    };
}

/** Capture: streams matching finished calls in batches; keeps nothing (the snapshot is always empty) */
export function crossCallCaptureTopic(source: CrossCallsSource, { flushMs = 100 }: CrossCallsTopicOptions = {}): TopicProvider<'crossCallCapture'> {
    return {
        snapshot: () => ({ calls: [] }),
        subscribe: (params, emit) => {
            let pending: CrossCallLogRow[] = [];
            const flush = coalesce(flushMs, () => {
                const calls = pending;
                pending = [];
                emit({ calls });
            });
            const off = source.onFinished(params ?? {}, row => { pending.push(row); flush.schedule() });
            return () => {
                off();
                flush.cancel();
                pending = [];
            };
        },
    };
}
