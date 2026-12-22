import { with_meta_components } from '@matchlighter/meta_components';
import type { SystemSnapshot } from '@protocol';
import { observer } from 'mobx-react';
import { Component } from 'react';
import { app } from '../app';
import { ActionError } from '../components/ActionError';
import { CopyPathButton } from '../components/CopyPathButton';
import { ListStates } from '../components/ListStates';
import { JsonViewer } from '../components/JsonViewer';
import { RelativeTime } from '../components/RelativeTime';
import { StateBadge } from '../components/StateBadge';
import { dash } from '../format';
import { ConfirmedAction } from '../stores/confirmed_action';
import '../styles/appdetail.css';
import '../styles/system.css';


function Location({ location }: { location?: SystemSnapshot['location'] }) {
    const { latitude, longitude, elevation } = location ?? {};
    const coords = latitude != null && longitude != null ? `${latitude}, ${longitude}${elevation != null ? ` · ${elevation} m` : ''}` : undefined;
    return (
        <>
            <dt>Location</dt><dd className="mono">{dash(coords)}</dd>
        </>
    );
}

@with_meta_components
@observer
export class System extends Component {
    /** Break-glass for when the config file watcher misses a change; the server rejects with the load error */
    private reloading = new ConfirmedAction<null>({ call: () => app.connection.call('config.reload', {}) });

    render() {
        const sys = app.system.data;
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

                        </div>
                    )}
                </ListStates>
            </>
        );
    }
}
