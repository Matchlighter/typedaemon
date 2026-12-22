import { mdiClose, mdiSwapHorizontal } from '@mdi/js';
import { mount_effect, store, with_meta_components } from '@matchlighter/meta_components';
import type { CrossCallCaptureParams, CrossCallLogRow, CrossCallRow } from '@protocol';
import { reaction } from 'mobx';
import { observer } from 'mobx-react';
import { Component, type ReactNode } from 'react';
import { app } from '../app';
import { ActionError } from '../components/ActionError';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Icon } from '../components/Icon';
import { ListStates } from '../components/ListStates';
import { formatLogDateTime, formatLogTime } from '../components/LogLine';
import { RelativeTime } from '../components/RelativeTime';
import { RowMenu } from '../components/RowMenu';
import { Segmented } from '../components/Segmented';
import { StateBadge } from '../components/StateBadge';
import { VirtualList } from '../components/VirtualList';
import { formatShortDuration, plural } from '../format';
import { appHref, logsAtHref } from '../hrefs';
import { ConfirmedAction } from '../stores/confirmed_action';
import { TopicStore } from '../stores/topic_store';
import '../styles/calls.css';
import {
    callDuration, callFilterFromQuery, callFilterQuery, durationBar, hasCallFilter, isFailed, isMuted, isStuck, matchesCallFilter,
    matchesOutcome, mergeRecent, muteLabel, muteMethodKey, sortCalls, type CallFilter, type OutcomeFilter,
} from './calls_model';
import { CallsViewState } from './calls_state';

let viewState: CallsViewState | undefined;
/** Kept for the life of the browser tab, so leaving the page neither stops a capture nor forgets cleared calls */
export const callsViewState = () => viewState ??= new CallsViewState(app.connection);

const OUTCOMES: { value: OutcomeFilter; label: string }[] = [{ value: 'all', label: 'All' }, { value: 'ok', label: 'OK' }, { value: 'failed', label: 'Failed' }];

type Route = Pick<CrossCallRow, 'source' | 'target' | 'method'>;

function CallRoute({ call, args }: { call: Route; args?: string }) {
    return (
        <>
            <a href={appHref(call.source)}>{call.source}</a>
            <span className="calls-arrow" aria-label="calls">→</span>
            <a href={appHref(call.target)}>{call.target}</a>
            .{call.method}({args ?? ''})
        </>
    );
}

/** Mute this method / either app, for a row menu or the detail pane */
const muteItems = (c: Route, mute: (key: string) => void) => [
    { key: 'method', label: `Mute ${c.target}.${c.method}()`, onSelect: () => mute(muteMethodKey(c)) },
    { key: 'source', label: `Mute ${c.source}`, onSelect: () => mute(c.source) },
    ...(c.target !== c.source ? [{ key: 'target', label: `Mute ${c.target}`, onSelect: () => mute(c.target) }] : []),
];

const after = (t: number | undefined, from: number | undefined) => t != null && from != null ? `+${formatShortDuration(Math.max(0, t - from))}` : undefined;

/** Detail pane times of a finished call: made (clock), then each step after it */
function logTimes(r: CrossCallLogRow): [string, string][] {
    const ended = r.outcome === 'cancelled' ? 'Cancelled' : r.outcome === 'timed_out' ? 'Gave up' : 'Finished';
    return [
        ['Made', r.madeAt != null ? formatLogTime(r.madeAt) : '—'],
        ['Started', after(r.startedAt, r.madeAt) ?? 'never'],
        [ended, after(r.finishedAt, r.madeAt) ?? '—'],
        ['Returned', after(r.returnedAt, r.madeAt) ?? (r.awaited ? 'never' : 'not awaited')],
    ];
}

interface DetailProps {
    call: { kind: 'waiting'; row: CrossCallRow } | { kind: 'recent'; row: CrossCallLogRow };
    onMute: (key: string) => void;
}

function CallDetail({ call, onMute }: DetailProps) {
    const { row } = call;
    const made = call.kind === 'waiting' ? call.row.since : call.row.madeAt;
    let badge: ReactNode, times: [string, ReactNode][], result: ReactNode;
    if (call.kind === 'waiting') {
        const w = call.row;
        badge = <StateBadge kind="call" state={w.status} />;
        times = [['Made', w.since != null ? formatLogTime(w.since) : '—'], ['Times out', w.timeoutAt != null ? <RelativeTime at={w.timeoutAt} /> : '—']];
        result = <div><div className="calls-dlabel">Result</div><p className="note">Not finished yet.</p></div>;
    } else {
        const r = call.row;
        badge = <StateBadge kind="outcome" state={r.outcome} />;
        times = logTimes(r);
        const ok = r.outcome === 'ok';
        result = (
            <div>
                <div className="calls-dlabel">{ok ? 'Result' : 'Error'}</div>
                <pre className={`calls-code mono${ok ? '' : ' calls-code-err'}`}>{r.result ?? '—'}</pre>
            </div>
        );
    }
    const minute = made != null ? formatLogTime(made).slice(0, 5) : undefined;
    return (
        <div className="calls-detail-body">
            <div className="calls-detail-head">
                <h2 id="calls-detail-h" className="mono">{row.source} → {row.target}.{row.method}()</h2>
                {badge}
            </div>
            <dl className="calls-times">
                {times.map(([label, value]) => <div key={label} className="calls-time"><dt className="muted">{label}</dt><dd className="mono">{value}</dd></div>)}
                <div className="calls-time"><dt className="muted">Call id</dt><dd className="mono calls-ell" title={row.uuid}>{row.uuid}</dd></div>
            </dl>
            <div>
                <div className="calls-dlabel">Arguments</div>
                <pre className="calls-code mono">[{row.args ?? ''}]</pre>
            </div>
            {result}
            <div className="calls-detail-actions">
                {muteItems(row, onMute).map(i => <button key={i.key} type="button" className="btn btn-sm" onClick={i.onSelect}>{i.label}</button>)}
            </div>
            {made != null && (
                <div className="calls-detail-links">
                    <a href={logsAtHref(row.source, made)}>{row.source} logs at {minute}</a>
                    {row.target !== row.source && <a href={logsAtHref(row.target, made)}>{row.target} logs at {minute}</a>}
                </div>
            )}
        </div>
    );
}

function WaitingRow({ call, selected, onSelect, onCancel }: { call: CrossCallRow; selected: boolean; onSelect: () => void; onCancel: () => void }) {
    const stuck = isStuck(call);
    const note = stuck ? (call.targetState ? 'is dead' : 'is missing') : undefined;
    return (
        <tr data-call={call.uuid} data-stuck={stuck ? '' : undefined} aria-selected={selected}
            className={[stuck && 'calls-stuck', selected && 'calls-sel'].filter(Boolean).join(' ') || undefined}
            // Links and Cancel keep their own clicks
            onClick={e => { if (!(e.target as HTMLElement).closest('a, button')) onSelect() }}>
            <td className="calls-route mono" data-label="Call">
                <CallRoute call={call} args={call.args} />
                <button type="button" className="sr-only" onClick={onSelect}>Show details</button>
            </td>
            <td data-label="Status"><StateBadge kind="call" state={call.status} /></td>
            <td data-label="Age">{call.since != null ? <RelativeTime at={call.since} /> : '—'}</td>
            <td data-label="Timeout">{call.timeoutAt != null ? <RelativeTime at={call.timeoutAt} /> : '—'}</td>
            <td className="calls-note" data-label="Note">
                {note ? <span className="calls-stuck-note" role="status">Target <a href={appHref(call.target)}>{call.target}</a> {note}</span> : <span className="muted">—</span>}
            </td>
            <td className="calls-actions">
                {call.status === 'pending' && <button type="button" className="btn btn-sm btn-danger-outline" onClick={onCancel}>Cancel…</button>}
            </td>
        </tr>
    );
}

function RecentRow({ row, selected, onSelect, onMute }: { row: CrossCallLogRow; selected: boolean; onSelect: () => void; onMute: (key: string) => void }) {
    const duration = callDuration(row);
    const bar = durationBar(row);
    const flags = [!row.awaited && 'no wait', row.resumed && 'resumed'].filter((f): f is string => !!f);
    return (
        <div className={`calls-lrow${selected ? ' calls-sel' : ''}${isFailed(row.outcome) ? ' calls-bad' : ''}`} data-call={row.uuid}>
            <button type="button" className="calls-lpick" aria-pressed={selected} onClick={onSelect}>
                <span className="mono muted" title={row.madeAt != null ? formatLogDateTime(row.madeAt) : undefined}>{row.madeAt != null ? formatLogTime(row.madeAt) : '—'}</span>
                <span className="mono calls-ell">{row.source} → {row.target}.{row.method}({row.args && row.args.length > 200 ? `${row.args.slice(0, 199)}…` : row.args ?? ''})</span>
                <span><StateBadge kind="outcome" state={row.outcome} /></span>
                <span className="calls-dur">
                    <span className="mono calls-dur-text">{duration !== undefined ? formatShortDuration(duration) : '—'}</span>
                    {bar && <span className="calls-bar" aria-hidden="true"><span className="calls-bar-pending" style={{ width: `${bar.pending}%` }} /><span className="calls-bar-run" style={{ width: `${bar.running}%` }} /></span>}
                </span>
                <span className="calls-flags">{flags.map(f => <span key={f} className="badge badge-off badge-textonly calls-flag">{f}</span>)}</span>
            </button>
            <RowMenu label={`More actions for ${row.source} → ${row.target}.${row.method}`} items={muteItems(row, onMute)} />
        </div>
    );
}

/** `#/calls`: cross-app calls waiting on their target, recently finished ones (server history plus Capture), filters in the query */
@with_meta_components
@observer
export class CrossCalls extends Component {
    @store calls = new TopicStore(app.connection, 'crossCalls');
    @store apps = new TopicStore(app.connection, 'apps');

    private view = callsViewState();

    private cancelling = new ConfirmedAction<CrossCallRow>({
        call: c => app.connection.call('crossCall.cancel', { uuid: c.uuid }),
        failure: (c, message) => `Could not cancel ${c.source} → ${c.target}.${c.method}: ${message}`,
        closeOnConfirm: true,
    });

    private get filter(): CallFilter { return callFilterFromQuery(app.route.query); }

    private setFilter(next: CallFilter) {
        app.route.navigate('/calls', callFilterQuery({ ...this.filter, ...next }), { replace: true });
    }

    /** What a capture streams: the filter bar and the mutes, applied on the server */
    private get captureParams(): CrossCallCaptureParams {
        const { src, dst, method } = this.filter;
        const mutes = this.view.mutes.list;
        return { ...(src && { source: src }), ...(dst && { target: dst }), ...(method?.trim() && { method: method.trim() }), ...(mutes.length && { exclude: [...mutes] }) };
    }

    /** A filter or mute change restarts a running capture */
    @mount_effect
    followFilters() {
        return reaction(() => this.captureParams, p => this.view.capture.follow(p));
    }

    private toggleCapture() {
        const { capture } = this.view;
        if (capture.capturing) capture.stop();
        else capture.start(this.captureParams);
    }

    private appIds(): string[] {
        const ids = new Set((this.apps.data?.apps ?? []).map(a => a.id));
        for (const c of this.calls.data?.waiting ?? []) { ids.add(c.source); ids.add(c.target) }
        for (const r of this.calls.data?.recent ?? []) { ids.add(r.source); ids.add(r.target) }
        return [...ids].sort();
    }

    private appSelect(label: string, value: string | undefined, onChange: (v: string) => void, ids: string[]) {
        return (
            <label className="calls-field">{label}
                <select className="input-pill" value={value ?? ''} onChange={e => onChange(e.target.value)}>
                    <option value="">Any app</option>
                    {ids.map(id => <option key={id} value={id}>{id}</option>)}
                </select>
            </label>
        );
    }

    render() {
        const view = this.view, { capture, mutes } = view;
        const data = this.calls.data;
        const f = this.filter;
        const filtered = hasCallFilter(f);

        // Waiting ignores mutes: a stuck call must stay visible
        const allWaiting = data?.waiting ?? [];
        const waiting = sortCalls(allWaiting.filter(c => matchesCallFilter(f, c)));

        const all = mergeRecent(data?.recent ?? [], capture.rows).filter(r => !view.isCleared(r.uuid));
        const recent = all.filter(r => !isMuted(mutes.list, r) && matchesCallFilter(f, r) && matchesOutcome(view.outcome, r.outcome));

        const sel = view.selected;
        const selWaiting = sel ? allWaiting.find(c => c.uuid === sel) : undefined;
        const selRecent = sel && !selWaiting ? all.find(r => r.uuid === sel) : undefined;
        const detail: DetailProps['call'] | undefined = selWaiting ? { kind: 'waiting', row: selWaiting } : selRecent ? { kind: 'recent', row: selRecent } : undefined;

        const ids = this.appIds();
        const count = (shown: number, total: number) => shown === total ? String(total) : `${shown}/${total}`;
        const historyLength = data?.historyLength ?? 0;
        const confirming = this.cancelling.confirming;

        return (
            <>
                <div className="page-title"><h1>Cross-app calls</h1></div>
                <div className="card calls-filters" role="group" aria-label="Filters">
                    {this.appSelect('Source', f.src, v => this.setFilter({ src: v }), ids)}
                    <button type="button" className="icon-btn icon-btn-sm" aria-label="Swap source and target" title="Swap" onClick={() => this.setFilter({ src: f.dst, dst: f.src })}>
                        <Icon path={mdiSwapHorizontal} size={16} />
                    </button>
                    {this.appSelect('Target', f.dst, v => this.setFilter({ dst: v }), ids)}
                    <input type="search" className="input-pill calls-method" placeholder="Method" aria-label="Filter by method"
                        value={f.method ?? ''} onChange={e => this.setFilter({ method: e.target.value })} />
                    <Segmented label="Outcome" value={view.outcome} onChange={view.setOutcome} options={OUTCOMES} />
                    <span className="spacer" />
                    <button type="button" className="btn btn-sm" aria-pressed={capture.capturing} onClick={() => this.toggleCapture()}>
                        <span className={capture.capturing ? 'calls-stop-icon' : 'calls-rec-icon'} aria-hidden="true" />
                        {capture.capturing ? 'Stop capture' : 'Capture'}
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => view.clear(all)}>Clear</button>
                </div>
                {mutes.list.length > 0 && (
                    <div className="calls-muted" role="group" aria-label="Muted">
                        <span className="muted">Muted:</span>
                        {mutes.list.map(m => (
                            <span key={m} className="fchip mono calls-mute">
                                {muteLabel(m)}
                                <button type="button" aria-label={`Unmute ${muteLabel(m)}`} onClick={() => mutes.remove(m)}><Icon path={mdiClose} size={12} /></button>
                            </span>
                        ))}
                    </div>
                )}
                <ActionError error={this.cancelling.error} />
                <ListStates status={this.calls.listStatus} error={{ title: "Couldn't load cross-app calls", detail: this.calls.error }} syncingLabel="Syncing cross-app calls…">
                    <div className="calls-split">
                        <div className="calls-lists">
                            <section className="card calls-card" aria-labelledby="calls-waiting-h">
                                <div className="calls-head"><h2 id="calls-waiting-h">Waiting</h2><span className="cnt">{count(waiting.length, allWaiting.length)}</span></div>
                                {waiting.length === 0 ? <p className="note calls-empty-line">Nothing waiting.</p> : (
                                    <div className="tbl-wrap calls-tbl-wrap">
                                        <table className="tbl tbl-stack calls-waiting">
                                            <thead><tr><th>Call</th><th>Status</th><th>Age</th><th>Timeout</th><th>Note</th><th aria-label="Actions" /></tr></thead>
                                            <tbody>
                                                {waiting.map(c => <WaitingRow key={c.uuid} call={c} selected={c.uuid === sel}
                                                    onSelect={() => view.select(c.uuid)} onCancel={() => this.cancelling.request(c)} />)}
                                            </tbody>
                                        </table>
                                    </div>
                                )}
                            </section>

                            <section className="card calls-card" aria-labelledby="calls-recent-h">
                                <div className="calls-head">
                                    <h2 id="calls-recent-h">Recent</h2><span className="cnt">{count(recent.length, all.length)}</span>
                                    {capture.capturing && <span className="badge badge-err calls-capturing" role="status"><span className="calls-dot" />Capturing in this browser, {plural(capture.rows.length, 'call')}</span>}
                                    <span className="spacer" />
                                    <span className="note calls-source-note">
                                        {historyLength ? `Last ${historyLength} calls kept by the server, plus anything captured here` : 'The server keeps no call history; Capture records calls in this browser'}
                                    </span>
                                </div>
                                {recent.length === 0 ? (
                                    <div className="calls-empty">
                                        {view.hasCleared && !filtered && view.outcome === 'all' ? <>
                                            <div className="calls-empty-title">Cleared</div>
                                            <div className="note">New calls show up here as they finish. Press Capture to keep every call in this browser.</div>
                                            <button type="button" className="btn btn-sm" onClick={view.showCleared}>Show cleared calls</button>
                                        </> : all.length > 0 ? <>
                                            <div className="calls-empty-title">No matching calls</div>
                                            <div className="note">No recent call matches these filters.</div>
                                        </> : <>
                                            <div className="calls-empty-title">No recent calls</div>
                                            <div className="note">Calls show up here as they finish.</div>
                                        </>}
                                    </div>
                                ) : <>
                                    <div className="calls-lhead" aria-hidden="true"><span>Time</span><span>Call</span><span>Outcome</span><span>Duration</span><span /></div>
                                    <VirtualList label="Recent cross-app calls" items={recent} itemKey={r => r.uuid} estimate={37}
                                        render={r => <RecentRow row={r} selected={r.uuid === sel} onSelect={() => view.select(r.uuid)} onMute={mutes.add} />} />
                                </>}
                            </section>
                        </div>

                        <aside className="card calls-detail" aria-labelledby="calls-detail-h">
                            {detail
                                ? <CallDetail call={detail} onMute={mutes.add} />
                                : <p id="calls-detail-h" className="note">Select a call to see its arguments and result.</p>}
                        </aside>
                    </div>
                </ListStates>
                <ConfirmDialog
                    open={!!confirming}
                    title={confirming ? `Cancel ${confirming.source} → ${confirming.target}.${confirming.method}()?` : ''}
                    will={<>Drop the call, so it never runs. <code>{confirming?.source}</code> sees the call fail with "Cancelled".</>}
                    wont={<>Stop or change either app.</>}
                    confirmLabel="Cancel call"
                    onConfirm={() => void this.cancelling.confirm()}
                    onCancel={() => this.cancelling.cancel()}
                />
            </>
        );
    }
}

