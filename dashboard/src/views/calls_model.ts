import type { CrossCallLogRow, CrossCallOutcome, CrossCallRow, CrossCallsDelta, CrossCallsSnapshot } from '@protocol';

/** An unfinished call whose target will not pick it up (or finish it): dead, or no longer an app */
export const isStuck = (c: CrossCallRow): boolean => !!c.stuck;

/** Stuck calls first, then oldest first (undated last) */
export function sortCalls(rows: CrossCallRow[]): CrossCallRow[] {
    return [...rows].sort((a, b) =>
        Number(isStuck(b)) - Number(isStuck(a)) || (a.since ?? Infinity) - (b.since ?? Infinity) || 0);
}

/** Calls waiting on `appId` to run them */
export const blockedOn = (rows: CrossCallRow[], appId: string): CrossCallRow[] =>
    rows.filter(c => c.target === appId && c.status === 'pending');

/** `crossCalls` deltas: `waiting` replaces; `append` adds calls not seen yet, keeping the newest `historyLength` */
export function applyCrossCallsDelta(cur: CrossCallsSnapshot, d: CrossCallsDelta): CrossCallsSnapshot {
    const historyLength = d.historyLength ?? cur.historyLength;
    let recent = cur.recent;
    if (d.append?.length) {
        const seen = new Set(recent.map(r => r.uuid));
        const fresh = d.append.filter(r => !seen.has(r.uuid));
        if (fresh.length) recent = [...recent, ...fresh];
    }
    if (recent.length > historyLength) recent = recent.slice(recent.length - historyLength);
    if (recent === cur.recent && !d.waiting && historyLength === cur.historyLength) return cur;
    return { waiting: d.waiting ?? cur.waiting, recent, historyLength };
}

/** The filter bar's Source/Target/Method, as in the route query (`?src=&dst=&method=`) */
export interface CallFilter {
    src?: string;
    dst?: string;
    method?: string;
}

export const callFilterFromQuery = (q: Record<string, string>): CallFilter =>
    ({ ...(q.src && { src: q.src }), ...(q.dst && { dst: q.dst }), ...(q.method && { method: q.method }) });

/** Query of a filter, empty fields left out */
export const callFilterQuery = (f: CallFilter): Record<string, string> =>
    ({ ...(f.src && { src: f.src }), ...(f.dst && { dst: f.dst }), ...(f.method?.trim() && { method: f.method }) });

export const hasCallFilter = (f: CallFilter) => Object.keys(callFilterQuery(f)).length > 0;

type Route = Pick<CrossCallRow, 'source' | 'target' | 'method'>;

/** Source/Target exact, Method a part of the name (any case): what the server applies to a capture */
export function matchesCallFilter(f: CallFilter, c: Route): boolean {
    const method = f.method?.trim().toLowerCase();
    return (!f.src || c.source === f.src) && (!f.dst || c.target === f.dst) && (!method || c.method.toLowerCase().includes(method));
}

/** Mute keys: an app id (either side of the call) or `target.method` */
export const muteMethodKey = (c: Route) => `${c.target}.${c.method}`;
export const isMuted = (mutes: readonly string[], c: Route) =>
    mutes.some(m => m === c.source || m === c.target || m === muteMethodKey(c));
export const muteLabel = (m: string) => m.includes('.') ? `${m}()` : m;

export type OutcomeFilter = 'all' | 'ok' | 'failed';
const FAILED = new Set<CrossCallOutcome>(['threw', 'rejected', 'timed_out', 'cancelled']);
export const isFailed = (o: CrossCallOutcome) => FAILED.has(o);
export const matchesOutcome = (f: OutcomeFilter, o: CrossCallOutcome) => f === 'all' || (f === 'ok' ? o === 'ok' : isFailed(o));

/** When the call was made (its log time), falling back to its finish for calls of older versions */
const madeTime = (r: CrossCallLogRow) => r.madeAt ?? r.finishedAt ?? r.returnedAt ?? 0;

/** Server history plus captured calls, deduped, newest first */
export function mergeRecent(history: readonly CrossCallLogRow[], captured: readonly CrossCallLogRow[]): CrossCallLogRow[] {
    const byId = new Map<string, CrossCallLogRow>();
    for (const r of history) byId.set(r.uuid, r);
    for (const r of captured) byId.set(r.uuid, r);
    return [...byId.values()].sort((a, b) => madeTime(b) - madeTime(a));
}

/** Made to returned (or to finished, when never returned); undefined without both ends */
export function callDuration(r: CrossCallLogRow): number | undefined {
    const end = r.returnedAt ?? r.finishedAt;
    return r.madeAt != null && end != null ? Math.max(0, end - r.madeAt) : undefined;
}

/**
 * Widths (% of the cell) of the duration bar: grey for the time it waited pending, blue for the rest. Log scale, so a
 * 2 ms call and a 60 s one both show; a call that never started was pending all along
 */
export function durationBar(r: CrossCallLogRow): { pending: number; running: number } | undefined {
    const total = callDuration(r);
    if (total === undefined) return undefined;
    const width = Math.min(100, 8 + 19 * Math.log10(Math.max(1, total)));
    const pendingMs = r.startedAt != null ? r.startedAt - r.madeAt! : total;
    const pending = total ? width * Math.min(1, Math.max(0, pendingMs) / total) : 0;
    return { pending, running: Math.max(1.5, width - pending) };
}
