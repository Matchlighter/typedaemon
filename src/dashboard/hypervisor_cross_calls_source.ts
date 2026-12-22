import type { Hypervisor } from "../hypervisor/hypervisor";
import type { CrossAppCall } from "../hypervisor/cross_call";
import { callArgsText, crossCallRecord, matchesCallPattern } from "../hypervisor/cross_call_history";
import type { AppState, CrossCallCaptureParams, CrossCallLogRow, CrossCallRow } from "./protocol";
import type { CrossCallsSource } from "./cross_calls_topic";
import { onAppLifecycle } from "./follow_app";

/** What the dashboard needs from the hypervisor (public API only) */
export type CrossCallsHost = Pick<Hypervisor, 'crossCallStore' | 'listApplications' | 'on' | 'off'>;

const str = (v: unknown) => typeof v === 'string' && v !== '' ? v : undefined;

/** Whether a capture with `params` (untrusted, from the socket: wrong types are ignored) streams `call` */
export function captureMatches(params: CrossCallCaptureParams, call: Pick<CrossAppCall, 'source_app' | 'target_app' | 'method'>): boolean {
    const source = str(params.source), target = str(params.target), method = str(params.method)?.toLowerCase();
    if (source !== undefined && call.source_app !== source) return false;
    if (target !== undefined && call.target_app !== target) return false;
    if (method !== undefined && !call.method.toLowerCase().includes(method)) return false;
    const exclude = Array.isArray(params.exclude) ? params.exclude : [];
    return !exclude.some(p => typeof p === 'string' && matchesCallPattern(p, call));
}

export function hypervisorCrossCallsSource(host: CrossCallsHost): CrossCallsSource & { cancel(uuid: string): void } {
    const store = () => host.crossCallStore;
    return {
        waiting() {
            const states = new Map(host.listApplications().map(a => [a.id, a.state as AppState]));
            return store().listCalls().map(c => {
                const row: CrossCallRow = { uuid: c.uuid, source: c.source_app, target: c.target_app, method: c.method, status: c.status };
                if (c.created_at != null) row.since = c.created_at;
                if (c.start_by != null) row.timeoutAt = c.start_by;
                const args = callArgsText(c.parameters, 200);
                if (args) row.args = args;
                const targetState = states.get(c.target_app);
                if (targetState) row.targetState = targetState;
                if (targetState === undefined || targetState === 'dead') row.stuck = true;
                return row;
            });
        },
        onWaitingChange(cb) {
            // A call's target state is part of its row
            const offCalls = store().onChange(cb);
            const offLifecycle = onAppLifecycle(host, undefined, cb);
            return () => { offCalls(); offLifecycle() };
        },
        recent: (): CrossCallLogRow[] => store().history.list(),
        historyLength: () => store().history.length,
        onLogged: cb => store().history.on(cb),
        onFinished: (params, cb) => store().onEvent(e => {
            if (e.done && captureMatches(params, e.call)) cb(crossCallRecord(e));
        }),
        cancel: uuid => store().cancelCall(uuid),
    };
}
