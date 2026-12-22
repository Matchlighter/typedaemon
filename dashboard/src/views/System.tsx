import { with_meta_components } from '@matchlighter/meta_components';
import type { CrossCallRow, SystemSnapshot } from '@protocol';
import { observer } from 'mobx-react';
import { Component } from 'react';
import { app } from '../app';
import { ActionError } from '../components/ActionError';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { CopyPathButton } from '../components/CopyPathButton';
import { ListStates } from '../components/ListStates';
import { JsonViewer } from '../components/JsonViewer';
import { RelativeTime } from '../components/RelativeTime';
import { StateBadge } from '../components/StateBadge';
import { dash } from '../format';
import { appHref } from '../hrefs';
import { ConfirmedAction } from '../stores/confirmed_action';
import '../styles/appdetail.css';
import '../styles/system.css';
import { isStuck, sortCalls } from './system_model';


function Location({ location }: { location?: SystemSnapshot['location'] }) {
    const { latitude, longitude, elevation } = location ?? {};
    const coords = latitude != null && longitude != null ? `${latitude}, ${longitude}${elevation != null ? ` · ${elevation} m` : ''}` : undefined;
    return (
        <>
            <dt>Location</dt><dd className="mono">{dash(coords)}</dd>
        </>
    );
}

function CallRow({ call, onCancel }: { call: CrossCallRow, onCancel: (c: CrossCallRow) => void }) {
    const stuck = isStuck(call);
    const note = stuck ? (call.targetState ? 'is dead' : 'is missing') : undefined;
    return (
        <tr data-call={call.uuid} data-stuck={stuck ? '' : undefined} className={stuck ? 'sys-stuck' : undefined}>
            <td className="sys-route mono" data-label="Call">
                <a href={appHref(call.source)}>{call.source}</a>
                <span className="sys-arrow" aria-label="calls">→</span>
                <a href={appHref(call.target)}>{call.target}</a>
                .{call.method}({call.args ?? ''})
            </td>
            <td data-label="Status"><StateBadge kind="call" state={call.status} /></td>
            <td data-label="Age">{call.since != null ? <RelativeTime at={call.since} /> : '—'}</td>
            <td data-label="Timeout">{call.timeoutAt != null ? <RelativeTime at={call.timeoutAt} /> : '—'}</td>
            <td className="sys-note" data-label="Note">
                {note ? <span className="sys-stuck-note" role="status">Target <a href={appHref(call.target)}>{call.target}</a> {note}</span> : <span className="muted">—</span>}
            </td>
            <td className="sys-actions">
                {call.status === 'pending' && <button type="button" className="btn btn-sm btn-danger-outline" onClick={() => onCancel(call)}>Cancel…</button>}
            </td>
        </tr>
    );
}

@with_meta_components
@observer
export class System extends Component {
    private cancelling = new ConfirmedAction<CrossCallRow>({
        call: c => app.connection.call('crossCall.cancel', { uuid: c.uuid }),
        failure: (c, message) => `Could not cancel ${c.source} → ${c.target}.${c.method}: ${message}`,
        closeOnConfirm: true,
    });


    /** Break-glass for when the config file watcher misses a change; the server rejects with the load error */
    private reloading = new ConfirmedAction<null>({ call: () => app.connection.call('config.reload', {}) });

    render() {
        const sys = app.system.data;
        const calls = sortCalls(sys?.crossCalls ?? []);
        return (
            <>
                <div className="page-title"><h1>System</h1></div>
                <ListStates
                    status={app.system.listStatus}
                    error={{ title: "Couldn't load system info", detail: app.system.error }}
                    syncingLabel="Syncing system…"
                >
                    {sys && (
                        <div className="sys">
                            <div className="sys-top">
                                <section className="card appd-details" aria-labelledby="sys-hv">
                                    <h2 id="sys-hv">Hypervisor</h2>
                                    <dl className="appd-kv">
                                        <dt>State</dt><dd><StateBadge kind="hypervisor" state={sys.state} /></dd>
                                        <dt>Version</dt><dd className="mono">{dash(sys.version)} · node {sys.nodeVersion.split('.').slice(0, 2).join('.')}</dd>
                                        <dt>Uptime</dt><dd><RelativeTime at={sys.startedAt} mode="age" /></dd>
                                        <dt>Config file</dt>
                                        <dd className="sys-file">
                                            <code className="mono sys-path">{dash(sys.configPath)}</code>
                                            {sys.configPath && (
                                                <CopyPathButton path={sys.configPath!} />
                                            )}
                                        </dd>
                                        <dt>Timezone</dt><dd>{dash(sys.location?.timezone)}</dd>
                                        <Location location={sys.location} />
                                    </dl>
                                    <div className="sys-reload">
                                        <button type="button" className="btn" disabled={this.reloading.busy} onClick={() => void this.reloading.run(null)}>
                                            {this.reloading.busy ? 'Reloading…' : 'Reload Config'}
                                        </button>
                                        <span className="note">Re-read the config file now, if the watcher missed a change.</span>
                                    </div>
                                    <ActionError error={this.reloading.error} />
                                </section>

                                {sys.resolvedConfig && (
                                    <section className="card sys-config" aria-label="Resolved system config">
                                        <h2>Resolved system config</h2>
                                        <JsonViewer value={sys.resolvedConfig} scope="system-config" />
                                    </section>
                                )}
                            </div>

                            <section className="sys-section" aria-label="Cross-app calls">
                                <div className="sys-section-head">
                                    <h2>Cross-app calls</h2>
                                    <span className="cnt">{calls.length}</span>
                                </div>
                                <ActionError error={this.cancelling.error} />
                                {calls.length === 0 ? <p className="note">No pending cross-app calls.</p> : (
                                    <div className="tbl-wrap">
                                        <table className="tbl tbl-stack sys-calls">
                                            <thead><tr><th>Call</th><th>Status</th><th>Age</th><th>Timeout</th><th>Note</th><th aria-label="Actions" /></tr></thead>
                                            <tbody>{calls.map(c => <CallRow key={c.uuid} call={c} onCancel={c => this.cancelling.request(c)} />)}</tbody>
                                        </table>
                                    </div>
                                )}
                                <p className="note">A pending call runs once its target app starts. Calls to a dead app wait until it is fixed or they time out.</p>
                                <ConfirmDialog
                                    open={!!this.cancelling.confirming}
                                    title={this.cancelling.confirming ? `Cancel ${this.cancelling.confirming.source} → ${this.cancelling.confirming.target}.${this.cancelling.confirming.method}()?` : ''}
                                    will={<>Drop the call, so it never runs. <code>{this.cancelling.confirming?.source}</code> sees the call fail with "Cancelled".</>}
                                    wont={<>Stop or change either app.</>}
                                    confirmLabel="Cancel call"
                                    onConfirm={() => void this.cancelling.confirm()}
                                    onCancel={() => this.cancelling.cancel()}
                                />
                            </section>
                        </div>
                    )}
                </ListStates>
            </>
        );
    }
}
