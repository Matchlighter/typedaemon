import type { StorageRow, StoreSummaryRow } from '@protocol';
import { describe, expect, it } from 'vitest';
import { isLazy } from '../components/json_model';
import { applyStorageDelta, defaultStore, rowValue, storeBadge, storeGroups, storeLine, visibleStorageRows } from './storage_model';

const row = (key: string, over: Partial<StorageRow> = {}): StorageRow => ({ key, value: 1, size: 1, writtenAt: 1, internal: false, ...over });

describe('applyStorageDelta', () => {
    it('upserts and removes rows by key, keeping the store path', () => {
        const cur = { path: 'p', rows: [row('a'), row('b'), row('c')] };
        const next = applyStorageDelta(cur, { upsert: [row('b', { value: 2 }), row('d')], remove: ['c'] });
        expect(next).toEqual({ path: 'p', rows: [row('a'), row('b', { value: 2 }), row('d')] });
    });
});

describe('rowValue', () => {
    it('is the value, or a lazy placeholder of the sent shape', () => {
        expect(rowValue(row('a', { value: { x: 1 } }))).toEqual({ x: 1 });
        const v = rowValue(row('b', { value: undefined, lazy: { kind: 'array', count: 3, size: 99 } }));
        expect(isLazy(v)).toBe(true);
        expect((v as any).meta).toEqual({ kind: 'array', count: 3, size: 99 });
    });
});

describe('visibleStorageRows', () => {
    const rows = [row('zeta'), row('_destroyers', { internal: true }), row('alpha'), row('ha[x]', { internal: true })];
    it('sorts by key and counts hidden internal rows', () => {
        expect(visibleStorageRows(rows, false)).toEqual({ rows: [rows[2], rows[0]], internal: 2 });
    });
    it('lists internal rows too when asked', () => {
        expect(visibleStorageRows(rows, true).rows.map(r => r.key)).toEqual(['_destroyers', 'alpha', 'ha[x]', 'zeta']);
    });
    it('filters by key substring, case-insensitively; internal still counted', () => {
        expect(visibleStorageRows(rows, true, 'ALP').rows.map(r => r.key)).toEqual(['alpha']);
        expect(visibleStorageRows(rows, false, 'destroy')).toEqual({ rows: [], internal: 2 });
    });
});

const store = (over: Partial<StoreSummaryRow> & Pick<StoreSummaryRow, 'kind' | 'id'>): StoreSummaryRow =>
    ({ key: `${over.kind}:${over.id}`, name: over.id, path: 'x.jkv', keys: 0, internalKeys: 0, bytes: 0, ...over });

describe('store list', () => {
    const rows = [
        store({ kind: 'shared', id: 'presence', keys: 2 }),
        store({ kind: 'app', id: 'lights', name: 'Lights', keys: 0 }),
        store({ kind: 'app', id: 'hvac', name: 'HVAC', keys: 3 }),
        store({ kind: 'shared', id: 'default', keys: 1 }),
    ];

    it('groups app and shared stores, each sorted by name, filtered by name or id', () => {
        const g = storeGroups(rows);
        expect(g.apps.map(r => r.id)).toEqual(['hvac']);
        expect(g.shared.map(r => r.id)).toEqual(['default', 'presence']);
        expect(storeGroups(rows, { filter: ' HV ' }).apps.map(r => r.id)).toEqual(['hvac']);
        expect(storeGroups(rows, { filter: 'pres' }).shared.map(r => r.id)).toEqual(['presence']);
    });

    it('leaves out empty app stores, except the selected one and unreadable ones', () => {
        const apps = (selected?: string, showInternal?: boolean) => storeGroups([...rows, store({ kind: 'app', id: 'internal', internalKeys: 2 }), store({ kind: 'app', id: 'bad', error: 'x' })], { selected, showInternal }).apps.map(r => r.id);
        expect(apps()).toEqual(['bad', 'hvac']);
        expect(apps(undefined, true)).toEqual(['bad', 'hvac', 'internal']);
        expect(apps('app:lights')).toEqual(['bad', 'hvac', 'lights']);
        expect(storeGroups([store({ kind: 'shared', id: 's' })]).shared).toHaveLength(1);
    });

    it('opens the first store with keys, in list order; else the first listed', () => {
        expect(defaultStore(rows)!.id).toBe('hvac');
        expect(defaultStore([store({ kind: 'shared', id: 'b' }), store({ kind: 'app', id: 'a' })])!.id).toBe('b');
        expect(defaultStore([])).toBeUndefined();
    });

    it('describes each row', () => {
        expect(storeLine(store({ kind: 'app', id: 'a' }))).toBe('empty');
        expect(storeLine(store({ kind: 'app', id: 'a', keys: 1 }))).toBe('1 key');
        expect(storeLine(store({ kind: 'app', id: 'a', internalKeys: 2 }))).toBe('empty');
        expect(storeLine(store({ kind: 'app', id: 'a', keys: 1, internalKeys: 2 }), true)).toBe('1 key, 2 internal keys');
        expect(storeLine(store({ kind: 'shared', id: 's', keys: 2, loaded: true, usedBy: ['a', 'b'] }))).toBe('2 keys, used by a, b');
        expect(storeLine(store({ kind: 'shared', id: 's', keys: 0, loaded: true, usedBy: [] }))).toBe('0 keys');
        expect(storeLine(store({ kind: 'shared', id: 's', keys: 2, loaded: false, usedBy: [] }))).toBe('2 keys, not loaded');
    });

    it('badges orphans, app states and shared stores', () => {
        expect(storeBadge(store({ kind: 'app', id: 'a', state: 'dead' }))).toEqual({ kind: 'app', state: 'dead' });
        expect(storeBadge(store({ kind: 'app', id: 'a', state: 'stopped', orphan: true }))).toEqual({ kind: 'app', state: 'orphan' });
        expect(storeBadge(store({ kind: 'shared', id: 's', loaded: false }))).toEqual({ kind: 'store', state: 'unloaded' });
    });
});
