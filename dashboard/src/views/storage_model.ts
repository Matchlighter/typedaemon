import type { StorageDelta, StorageRow, StorageSnapshot, StoreSummaryRow } from '@protocol';
import { lazy } from '../components/json_model';
import type { BadgeState } from '../components/StateBadge';
import { plural } from '../format';
import { applyKeyedDelta } from './keyed_rows';

/** Fold an `appStorage` / `sharedStorage` topic delta into the snapshot */
export const applyStorageDelta = (cur: StorageSnapshot, d: StorageDelta): StorageSnapshot =>
    ({ ...cur, rows: applyKeyedDelta(cur.rows, d) });

/** The value to show: the real one, or a placeholder the JSON viewer fetches on expand */
export const rowValue = (r: StorageRow): unknown => r.lazy ? lazy(r.lazy) : r.value;

/** Rows to list, sorted by key so they don't jump while values change; `internal` counts the internal rows in the store; `filter` is a case-insensitive key substring */
export function visibleStorageRows(rows: StorageRow[], showInternal: boolean, filter = '') {
    const internal = rows.filter(r => r.internal).length;
    const needle = filter.trim().toLowerCase();
    return {
        rows: rows.filter(r => (showInternal || !r.internal) && r.key.toLowerCase().includes(needle)).sort((a, b) => a.key.localeCompare(b.key)),
        internal,
    };
}

/** State badge of a store: its app's state (orphan first), or whether a shared store is loaded */
export function storeBadge(r: StoreSummaryRow): BadgeState {
    if (r.kind === 'shared') return { kind: 'store', state: r.loaded ? 'loaded' : 'unloaded' };
    return { kind: 'app', state: r.orphan ? 'orphan' : r.state ?? 'stopped' };
}

const byName = (a: StoreSummaryRow, b: StoreSummaryRow) => a.name.localeCompare(b.name);

/** App stores with nothing to show are left out of the list: most apps persist nothing. An unreadable one stays, its counts mean nothing */
const isListed = (r: StoreSummaryRow, showInternal: boolean) =>
    r.kind === 'shared' || r.keys > 0 || r.error !== undefined || (showInternal && r.internalKeys > 0);

/**
 * The Storage list's groups, each sorted by name, without empty app stores (but keeping `selected`, a store's key).
 * `filter`: case-insensitive substring of the store's name or id; `showInternal`: internal keys count as content
 */
export function storeGroups(rows: StoreSummaryRow[], { filter = '', selected, showInternal = false }: { filter?: string; selected?: string; showInternal?: boolean } = {}) {
    const needle = filter.trim().toLowerCase();
    const shown = rows.filter(r => isListed(r, showInternal) || r.key === selected).filter(r => !needle || r.name.toLowerCase().includes(needle) || r.id.toLowerCase().includes(needle)).sort(byName);
    return { apps: shown.filter(r => r.kind === 'app'), shared: shown.filter(r => r.kind === 'shared') };
}

/** What `#/storage` opens with nothing selected: the first store (in list order) with keys, else the first one */
export function defaultStore(rows: StoreSummaryRow[]): StoreSummaryRow | undefined {
    const { apps, shared } = storeGroups(rows);
    const all = [...apps, ...shared];
    return all.find(r => r.keys > 0) ?? all[0];
}

/** "2 keys", "2 keys, 1 internal key" with `showInternal`; undefined when there is nothing to count */
export function keyCounts(r: StoreSummaryRow, showInternal: boolean): string | undefined {
    const internal = showInternal && r.internalKeys > 0 && plural(r.internalKeys, 'internal key');
    return [r.keys > 0 && plural(r.keys, 'key'), internal].filter(Boolean).join(', ') || undefined;
}

/** List row's second line: key count (app stores: `empty` without keys), and for shared stores who used it this run */
export function storeLine(r: StoreSummaryRow, showInternal = false): string {
    const keys = keyCounts(r, showInternal) ?? (r.kind === 'app' ? 'empty' : plural(0, 'key'));
    if (r.kind === 'app') return keys;
    if (r.usedBy?.length) return `${keys}, used by ${r.usedBy.join(', ')}`;
    return r.loaded ? keys : `${keys}, not loaded`;
}
