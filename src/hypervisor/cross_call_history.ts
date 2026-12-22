import type { CrossCallOutcome } from "../common/shared_types";
import type { CrossAppCall, CrossCallEvent } from "./cross_call";

/** `dashboard.cross_call_history` in the config */
export interface CrossCallHistoryConfig {
    /** Finished calls kept in memory (lost on restart). `0` turns the history off. Default 250 */
    length?: number;
    /**
     * Calls never logged: a bare name is an app (either side of the call), `app.method` a method of that target app,
     * `*.method` that method on any target
     */
    exclude?: readonly string[];
}

export const DEFAULT_CROSS_CALL_HISTORY = 250;
/** Longest args/result text kept per logged call, in chars */
export const CROSS_CALL_TEXT_MAX = 2048;

/** A finished cross-app call, as logged. `source`/`target` are app ids, times epoch ms */
export interface CrossCallRecord {
    uuid: string;
    source: string;
    target: string;
    method: string;
    /** Arguments as JSON text (comma separated, no brackets), cut at 2 KB; absent when there are none */
    args?: string;
    /** The result as JSON text, or the error's text; cut at 2 KB. Absent when there is none (eg dropped) */
    result?: string;
    outcome: CrossCallOutcome;
    /** False for fire-and-forget calls */
    awaited: boolean;
    /** Made before TypeDaemon last started */
    resumed: boolean;
    madeAt?: number;
    startedAt?: number;
    finishedAt?: number;
    /** When the source got the result; absent when it never did (not awaited, dropped) */
    returnedAt?: number;
}

const cut = (text: string, max: number) => text.length > max ? `${text.slice(0, max - 1)}…` : text;

const jsonText = (value: unknown): string => {
    try { return JSON.stringify(value) ?? 'undefined' } catch { return '…' }
};

/** Call arguments as JSON text (comma separated, no brackets), cut at `max` chars; undefined when there are none */
export function callArgsText(parameters: unknown[] | undefined, max: number): string | undefined {
    if (!parameters?.length) return undefined;
    return cut(parameters.map(jsonText).join(', '), max);
}

/** Whether `pattern` (see `CrossCallHistoryConfig.exclude`) names `call` */
export function matchesCallPattern(pattern: string, call: Pick<CrossAppCall, 'source_app' | 'target_app' | 'method'>): boolean {
    const dot = pattern.indexOf('.');
    if (dot < 0) return call.source_app === pattern || call.target_app === pattern;
    const app = pattern.slice(0, dot), method = pattern.slice(dot + 1);
    return call.method === method && (app === '*' || call.target_app === app);
}

/** The log record of a call's last event */
export function crossCallRecord({ call, resumed }: Pick<CrossCallEvent, 'call' | 'resumed'>): CrossCallRecord {
    const rec: CrossCallRecord = {
        uuid: call.uuid, source: call.source_app, target: call.target_app, method: call.method,
        outcome: call.outcome ?? 'dropped', awaited: call.awaited, resumed,
    };
    const args = callArgsText(call.parameters, CROSS_CALL_TEXT_MAX);
    if (args !== undefined) rec.args = args;
    if (call.value !== undefined) rec.result = cut(call.result === 'reject_error' ? String(call.value) : jsonText(call.value), CROSS_CALL_TEXT_MAX);
    if (call.created_at != null) rec.madeAt = call.created_at;
    if (call.started_at != null) rec.startedAt = call.started_at;
    if (call.finished_at != null) rec.finishedAt = call.finished_at;
    if (call.returned_at != null) rec.returnedAt = call.returned_at;
    return rec;
}

/** In-memory ring buffer of the last finished calls (`dashboard.cross_call_history`, read on every use so config changes apply at once) */
export class CrossCallHistory {
    constructor(private readonly config: () => CrossCallHistoryConfig | undefined) { }

    private entries: CrossCallRecord[] = [];
    private listeners = new Set<(rec: CrossCallRecord) => void>();

    /** Calls kept at most */
    get length(): number {
        return Math.max(0, this.config()?.length ?? DEFAULT_CROSS_CALL_HISTORY);
    }

    /** Log a call's last event, unless the history is off or excludes it; returns the record logged */
    add(event: CrossCallEvent): CrossCallRecord | undefined {
        const max = this.length;
        if (max === 0) {
            this.entries = [];
            return undefined;
        }
        if (this.config()?.exclude?.some(p => matchesCallPattern(p, event.call))) return undefined;
        const rec = crossCallRecord(event);
        this.entries.push(rec);
        // Amortized trim: splice once the buffer is half again over
        if (this.entries.length > max * 1.5 + 8) this.entries.splice(0, this.entries.length - max);
        for (const l of this.listeners) l(rec);
        return rec;
    }

    /** Oldest first */
    list(): CrossCallRecord[] {
        const max = this.length;
        return max ? this.entries.slice(-max) : [];
    }

    /** `cb` gets each call logged from now on. Returns an unsubscribe fn */
    on(cb: (rec: CrossCallRecord) => void): () => void {
        const l = (rec: CrossCallRecord) => cb(rec);
        this.listeners.add(l);
        return () => { this.listeners.delete(l) };
    }
}
