import { store, with_meta_components } from '@matchlighter/meta_components';
import { mdiAlertOutline } from '@mdi/js';
import type { StoreSummaryRow } from '@protocol';
import { observable } from 'mobx';
import { observer } from 'mobx-react';
import { Component } from 'react';
import { app } from '../app';
import { CopyPathButton } from '../components/CopyPathButton';
import { Icon } from '../components/Icon';
import { InternalKeysToggle } from '../components/InternalKeysToggle';
import { ListStates } from '../components/ListStates';
import { RelativeTime } from '../components/RelativeTime';
import { badgeSpec, StateBadge } from '../components/StateBadge';
import { StatusDot } from '../components/StatusDot';
import { DELETE_KEY_CAVEAT, StorageKeyTable } from '../components/StorageKeyTable';
import { formatBytes, plural } from '../format';
import { appHref, storageHref } from '../hrefs';
import { TopicStore } from '../stores/topic_store';
import '../styles/storage_page.css';
import { appStorageScope } from './AppStorageTab';
import { defaultStore, keyCounts, storeBadge, storeGroups, storeLine } from './storage_model';

const APPS_EMPTY = 'No app has stored anything yet.';
const SHARED_EMPTY = 'No shared stores yet. Apps create one with persistence.shared or load_namespace().';

/** Shown name of a store: the app's name, or `shared:<name>` */
const storeTitle = (r: StoreSummaryRow) => r.kind === 'shared' ? `shared:${r.name}` : r.name;

function StoreListRow({ row, selected, showInternal }: { row: StoreSummaryRow; selected: boolean; showInternal: boolean }) {
    const badge = storeBadge(row);
    return (
        <a className={`storep-row${selected ? ' selected' : ''}`} href={storageHref(row.kind, row.id)} aria-current={selected || undefined} data-store={row.key}>
            <span className="storep-row-name">
                {row.kind === 'app' && <StatusDot tone={badgeSpec(badge).tone} />}
                <span className={`storep-ell${row.kind === 'shared' ? ' mono' : ''}`}>{storeTitle(row)}</span>
                {row.orphan && <StateBadge kind="app" state="orphan" />}
                {row.error && <span className="storep-warn" title={row.error} role="img" aria-label="Unreadable store file"><Icon path={mdiAlertOutline} size={16} /></span>}
            </span>
            <span className="mono storep-sub storep-right">{row.keys > 0 ? formatBytes(row.bytes) : ''}</span>
            <span className={`storep-sub storep-ell${row.kind === 'app' ? ' storep-indent' : ''}`}>{storeLine(row, showInternal)}</span>
            <span className="storep-sub storep-right">{row.lastWriteAt !== undefined && <RelativeTime at={row.lastWriteAt} />}</span>
        </a>
    );
}

function StoreGroup({ title, total, rows, selected, showInternal, empty }: { title: string; total: number; rows: StoreSummaryRow[]; selected?: string; showInternal: boolean; empty?: string }) {
    return (
        <>
            <div className="storep-group"><span>{title}</span><span className="cnt">{total}</span></div>
            {rows.map(r => <StoreListRow key={r.key} row={r} selected={r.key === selected} showInternal={showInternal} />)}
            {total === 0 && empty && <p className="note storep-empty">{empty}</p>}
        </>
    );
}

/** App states whose store is read from its file (the app has none open) */
const NOT_RUNNING: StoreSummaryRow['state'][] = ['stopping', 'stopped', 'dead'];

/** Meta line of the selected store */
function storeMeta(r: StoreSummaryRow, showInternal: boolean) {
    const keys = keyCounts(r, showInternal);
    if (r.kind === 'app' && !keys) return <>No stored keys.</>;
    const write = r.lastWriteAt !== undefined && <>, last write <RelativeTime at={r.lastWriteAt} /></>;
    const counts = <>{keys ?? plural(0, 'key')}{r.keys > 0 && <>, {formatBytes(r.bytes)}</>}{write}</>;
    if (r.kind === 'app') return <>{counts}{(r.orphan || NOT_RUNNING.includes(r.state!)) && '. Read from the file; the app is not running.'}</>;
    const users = r.usedBy?.length ? `used this run by ${r.usedBy.join(', ')}`
        : r.loaded ? 'no app has used it this run' : 'no app has loaded it since the last restart';
    return <>{counts}, {users}</>;
}

/** The selected store: header, then its keys. Keyed by store, so switching stores resubscribes */
@with_meta_components
@observer
class StoreDetail extends Component<{ row: StoreSummaryRow; showInternal: boolean }> {
    @store keys = this.props.row.kind === 'app'
        ? new TopicStore(app.connection, 'appStorage', { id: this.props.row.id })
        : new TopicStore(app.connection, 'sharedStorage', { name: this.props.row.id });

    render() {
        const { row, showInternal } = this.props;
        const { kind, id } = row;
        const users = kind === 'shared' ? row.usedBy?.join(' or ') || 'any app' : row.name;
        return (
            <section className="card storep-detail stor-card" aria-label="Store detail">
                <div className="storep-head">
                    <div className="storep-title">
                        <h2 className={kind === 'shared' ? 'mono' : undefined}>{storeTitle(row)}</h2>
                        <StateBadge {...storeBadge(row)} />
                        {kind === 'app' && <a className="storep-open" href={appHref(id)}>Open app</a>}
                    </div>
                    <div className="storep-path"><code className="mono storep-ell">{row.path}</code><CopyPathButton path={row.path} /></div>
                    <div className="note">{storeMeta(row, showInternal)}</div>
                    {row.error && <p className="storep-error" role="alert"><Icon path={mdiAlertOutline} size={16} />Couldn't read the store file: <code className="mono">{row.error}</code></p>}
                </div>
                <StorageKeyTable
                    source={this.keys}
                    showInternal={showInternal}
                    scope={kind === 'app' ? appStorageScope(id) : `shared-storage/${id}`}
                    loadValue={key => kind === 'app'
                        ? app.connection.call('storage.value', { app: id, key })
                        : app.connection.call('sharedStorage.value', { store: id, key })}
                    remove={{
                        call: key => kind === 'app'
                            ? app.connection.call('storage.delete', { app: id, key })
                            : app.connection.call('sharedStorage.delete', { store: id, key }),
                        will: <>Remove the key and its value from {kind === 'app' ? `${id}'s store` : storeTitle(row)}.</>,
                        wont: <>Tell {users}. {DELETE_KEY_CAVEAT}</>,
                    }}
                    emptyHint={kind === 'app' ? 'Values the app persists show up here as it writes them.' : 'Values apps write to this store show up here.'}
                />
            </section>
        );
    }
}

/** `#/storage`: every store on the left, the selected one's keys on the right. `#/storage/app/<id>`, `#/storage/shared/<name>` select one */
@with_meta_components
@observer
export class Storage extends Component<{ kind?: string; id?: string }> {
    @store stores = new TopicStore(app.connection, 'stores');

    private ui = observable({ filter: '', showInternal: false });

    render() {
        const { data, error } = this.stores;
        const all = data?.rows ?? [];
        const { kind, id } = this.props;
        const { showInternal } = this.ui;
        const selected = kind ? all.find(r => r.kind === kind && r.id === id) : defaultStore(all);
        const total = storeGroups(all, { selected: selected?.key, showInternal });
        const { apps, shared } = storeGroups(all, { filter: this.ui.filter, selected: selected?.key, showInternal });
        return (
            <>
                <div className="page-title"><h1>Storage</h1></div>
                <ListStates status={this.stores.listStatus} error={{ title: "Couldn't load stores", detail: error }} syncingLabel="Syncing stores…">
                    <div className="storep-split">
                        <aside className="card storep-list" aria-label="Stores">
                            <div className="storep-filter">
                                <input type="search" className="input-pill input-pill-card" placeholder="Filter stores" aria-label="Filter stores"
                                    value={this.ui.filter} onChange={e => { this.ui.filter = e.target.value }} />
                                <InternalKeysToggle checkbox count={all.reduce((n, r) => n + r.internalKeys, 0)} shown={showInternal}
                                    onToggle={() => { this.ui.showInternal = !showInternal }} />
                            </div>
                            <StoreGroup title="App stores" total={total.apps.length} rows={apps} selected={selected?.key} showInternal={showInternal} empty={APPS_EMPTY} />
                            <StoreGroup title="Shared stores" total={total.shared.length} rows={shared} selected={selected?.key} showInternal={showInternal} empty={SHARED_EMPTY} />
                        </aside>
                        {selected
                            ? <StoreDetail key={selected.key} row={selected} showInternal={showInternal} />
                            : kind && <section className="card storep-detail storep-none"><p className="note">No such store: {kind}:{id}.</p></section>}
                    </div>
                </ListStates>
            </>
        );
    }
}
