import { mount_effect, with_meta_components } from '@matchlighter/meta_components';
import { mdiDeleteOutline } from '@mdi/js';
import type { StorageSnapshot } from '@protocol';
import { observable, reaction } from 'mobx';
import { observer } from 'mobx-react';
import { Component, type ReactNode } from 'react';
import { ConfirmedAction } from '../stores/confirmed_action';
import { scopedPath, sharedJsonViewState } from '../stores/json_view_state';
import '../styles/appstorage.css';
import { rowValue, visibleStorageRows } from '../views/storage_model';
import { ActionError } from './ActionError';
import { ConfirmDialog } from './ConfirmDialog';
import { Icon } from './Icon';
import { InternalKeysToggle } from './InternalKeysToggle';
import { ListStates, type ListStatus } from './ListStates';
import { StorageKeyRow, StorageTableHead } from './StorageKeyRow';

/** Deleting only touches the store; whoever has the value in memory is not told */
export const DELETE_KEY_CAVEAT = 'A running app keeps its in-memory value until it writes the key again or restarts.';

export interface StorageKeyTableProps {
    /** One store's keys: a `TopicStore` of `appStorage` or `sharedStorage`. Fixed: key the table by store to switch */
    source: { readonly data?: StorageSnapshot; readonly listStatus: ListStatus; readonly error?: string };
    /** Names the store in the shared (persisted) JSON open state: each row's viewer is scoped to `<scope>/<key>` */
    scope: string;
    /** Full value of a key sent as `lazy` */
    loadValue(key: string): Promise<unknown>;
    /** Whether internal keys are listed, when the page decides; without it the table has its own toggle */
    showInternal?: boolean;
    /** Delete a key (`call`), after a confirmation saying what it `will` and `wont` do; without it the table has no delete. Internal keys are never deletable */
    remove?: { call(key: string): Promise<unknown>; will: ReactNode; wont: ReactNode };
    /** Empty state hint (no keys at all) */
    emptyHint: ReactNode;
    /** End of the filter bar (e.g. the store path) */
    barEnd?: ReactNode;
}

/**
 * A store's keys: filter, internal keys toggle, key / value / size / written rows that expand to the JSON viewer, large
 * values loaded lazily (and again when written), a write flashes its row, and delete with a confirmation.
 */
@with_meta_components
@observer
export class StorageKeyTable extends Component<StorageKeyTableProps> {
    private jsonState = sharedJsonViewState();

    private scopeOf = (key: string) => `${this.props.scope}/${key}`;
    private loaderFor = (key: string) => () => this.props.loadValue(key);

    /** A write (new `writtenAt`) replaces the key's value: fetch again whatever lazy value of it was already loaded. A resent snapshot with the same `writtenAt` (reconnect) does not */
    @mount_effect
    refreshWrittenValues() {
        // Props aren't observable: the source (a store, fixed for the table's life) is
        const { source } = this.props;
        return reaction(() => source.data?.rows, (rows, prev) => {
            if (!prev) return;
            const before = new Map(prev.map(r => [r.key, r]));
            for (const r of rows ?? []) {
                if (r.lazy && before.get(r.key)?.writtenAt !== r.writtenAt) void this.jsonState.refresh(scopedPath(this.scopeOf(r.key), '$'), this.loaderFor(r.key));
            }
        });
    }

    private ui = observable({ showInternal: false, filter: '' });

    private deletion = new ConfirmedAction<string>({
        call: key => this.props.remove!.call(key),
        failure: (key, message) => `Couldn't delete ${key}: ${message}`,
    });

    render() {
        const { source, remove, emptyHint, barEnd } = this.props;
        const { rows, internal } = visibleStorageRows(source.data?.rows ?? [], this.props.showInternal ?? this.ui.showInternal, this.ui.filter);
        const filtered = this.ui.filter.trim() !== '';
        const target = this.deletion.confirming;
        return (
            <>
                <div className="stor-bar">
                    <input type="search" className="input-pill" placeholder="Filter keys" aria-label="Filter keys"
                        value={this.ui.filter} onChange={e => { this.ui.filter = e.target.value }} />
                    {this.props.showInternal === undefined && (
                        <InternalKeysToggle checkbox count={internal} shown={this.ui.showInternal} onToggle={() => { this.ui.showInternal = !this.ui.showInternal }} />
                    )}
                    {barEnd}
                </div>
                <ActionError error={this.deletion.error} />
                <ListStates
                    status={source.listStatus}
                    isEmpty={rows.length === 0}
                    empty={filtered
                        ? { title: 'No matching keys', hint: `No stored key contains "${this.ui.filter.trim()}".` }
                        : { title: 'No stored keys', hint: emptyHint }}
                    error={{ title: "Couldn't load storage", detail: source.error }}
                    syncingLabel="Syncing storage…"
                >
                    <div className="skey-table">
                        <StorageTableHead />
                        {rows.map(r => (
                            <StorageKeyRow key={r.key} layout="table" storageKey={r.key} scope={this.scopeOf(r.key)} value={rowValue(r)}
                                loader={this.loaderFor(r.key)} size={r.size} writtenAt={r.writtenAt} internal={r.internal}
                                changedAt={r.writtenAt}
                                action={remove && !r.internal && (
                                    <button type="button" className="icon-btn" aria-label={`Delete ${r.key}`} title="Delete from store" disabled={this.deletion.busy}
                                        onClick={() => this.deletion.request(r.key)}>
                                        <Icon path={mdiDeleteOutline} size={16} />
                                    </button>
                                )} />
                        ))}
                    </div>
                </ListStates>
                {remove && (
                    <ConfirmDialog
                        open={target !== undefined}
                        title={target !== undefined ? `Delete key ${target}?` : ''}
                        will={remove.will}
                        wont={remove.wont}
                        confirmLabel="Delete key"
                        onConfirm={() => void this.deletion.confirm()}
                        onCancel={() => this.deletion.cancel()}
                    />
                )}
            </>
        );
    }
}
