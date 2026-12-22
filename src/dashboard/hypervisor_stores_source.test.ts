import { appDirectory, persistenceFile } from '../hypervisor/app_paths';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

vi.mock('../hypervisor/logging', () => ({ logMessage: vi.fn() }));

import { PersistentStorage, SharedStorages } from '../hypervisor/persistent_storage';
import { hypervisorStoresSource, type StoresHost } from './hypervisor_stores_source';
import type { StoreSummaryRow } from './protocol';
import { storesTopic } from './stores_topic';

const NOW = { min_time_to_disk: 0, max_time_to_disk: 0 };

let wd: string;
let shared: SharedStorages;
let open: PersistentStorage[];
beforeEach(async () => {
    wd = fs.mkdtempSync(path.join(os.tmpdir(), 'td-dash-stores-'));
    shared = new SharedStorages(path.join(wd, '.typedaemon', 'shared_storage'));
    fs.mkdirSync(shared.root_directory, { recursive: true });
    await shared.initialize();
    open = [];
});
afterEach(async () => {
    for (const s of open) await s.dispose();
    await shared.dispose();
    fs.rmSync(wd, { recursive: true, force: true });
});

const opsDir = () => path.join(wd, '.typedaemon');
const fileOf = (id: string) => persistenceFile(appDirectory(opsDir(), id));
const rel = (file: string) => path.relative(wd, file);

/** Writes a store file the way a previous run would have */
async function seed(file: string, values: Record<string, unknown>) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const s = new PersistentStorage(file);
    for (const [k, v] of Object.entries(values)) s.setValue(k, v, NOW);
    await s.dispose();
}

function liveStorage(id: string) {
    fs.mkdirSync(path.dirname(fileOf(id)), { recursive: true });
    const s = new PersistentStorage(fileOf(id));
    open.push(s);
    return s;
}

function setup(opts: { configured?: Record<string, { human_name?: string }>; live?: Record<string, { state: string; storage?: PersistentStorage; human_name?: string }> } = {}) {
    const events = new EventEmitter();
    const config = new EventEmitter();
    const live = Object.fromEntries(Object.entries(opts.live ?? {}).map(([id, l]) => [id, { id, state: l.state, persistedStorage: l.storage, options: { human_name: l.human_name }, persistence_file: fileOf(id) }]));
    const host = {
        working_directory: wd,
        operations_directory: opsDir(),
        defaultAppPersistenceFile: fileOf,
        currentConfig: { apps: opts.configured ?? Object.fromEntries(Object.keys(live).map(id => [id, {}])) },
        listApplications: () => Object.values(live),
        getApplication: (id: string) => live[id],
        watchConfigEntry: (_k: string, cb: () => void) => { config.on('apps', cb); return () => config.off('apps', cb) },
        sharedStorages: shared,
        on: (e: string, cb: any) => events.on(e, cb),
        off: (e: string, cb: any) => events.off(e, cb),
    } as unknown as StoresHost;
    return { host, source: hypervisorStoresSource(host), events, config, live };
}

const byKey = (rows: StoreSummaryRow[]) => Object.fromEntries(rows.map(r => [r.key, r]));

describe('hypervisorStoresSource.list', () => {
    it('summarizes a running app from its open store, leaving internal keys out of the counts', async () => {
        const storage = liveStorage('lights');
        storage.setValue('scene', 'evening', NOW);
        storage.setValue('_destroyers', { x: 1 }, NOW);
        const { source } = setup({ live: { lights: { state: 'started', storage, human_name: 'Lights' } } });
        expect(byKey(await source.list())['app:lights']).toEqual({
            key: 'app:lights', kind: 'app', id: 'lights', name: 'Lights', state: 'started', path: rel(fileOf('lights')),
            keys: 1, internalKeys: 1, bytes: 9, lastWriteAt: storage.keyInfo('scene').at,
        });
    });

    it('reads a stopped or dead app from its file; an app without one is empty', async () => {
        await seed(fileOf('hvac'), { mode: 'heat', setpoints: { day: 21 } });
        const { source } = setup({ configured: { hvac: { human_name: 'HVAC' }, garage: {} }, live: { notifier: { state: 'dead' } } });
        const rows = byKey(await source.list());
        expect(rows['app:hvac']).toMatchObject({ name: 'HVAC', state: 'stopped', keys: 2, lastWriteAt: fs.statSync(fileOf('hvac')).mtimeMs });
        expect(rows['app:garage']).toMatchObject({ name: 'garage', state: 'stopped', keys: 0, bytes: 0 });
        expect(rows['app:garage']).not.toHaveProperty('lastWriteAt');
        expect(rows['app:notifier']).toMatchObject({ state: 'dead', keys: 0 });
    });

    it('lists orphans whose store file remains, flagged', async () => {
        await seed(fileOf('old_presence'), { home: ['a'] });
        fs.mkdirSync(appDirectory(opsDir(), 'no_store'), { recursive: true });
        const { source } = setup({ configured: {} });
        const rows = byKey(await source.list());
        expect(rows['app:old_presence']).toMatchObject({ orphan: true, state: 'stopped', keys: 1 });
        expect(rows).not.toHaveProperty('app:no_store');
    });

    it('puts a read error in the row', async () => {
        fs.mkdirSync(path.dirname(fileOf('bad')), { recursive: true });
        fs.writeFileSync(fileOf('bad'), 'MRG {oops\nMRG {"a":1}\n');
        const { source } = setup({ configured: { bad: {} } });
        expect(byKey(await source.list())['app:bad']).toMatchObject({ keys: 0, error: expect.any(String) });
    });

    it('lists shared stores loaded or only on disk, with their users', async () => {
        shared.primary.setValue('greeting', 'hi', NOW);
        shared.noteUse('default', 'lights');
        await seed(shared.fileOf('house_mode'), { mode: 'normal' });
        const { source } = setup();
        const rows = byKey(await source.list());
        expect(rows['shared:default']).toMatchObject({ kind: 'shared', id: 'default', name: 'default', path: rel(shared.fileOf('default')), keys: 1, loaded: true, usedBy: ['lights'] });
        expect(rows['shared:house_mode']).toMatchObject({ keys: 1, loaded: false, usedBy: [] });
    });

    it('uses the shared stores the host has by then (the dashboard starts before the hypervisor creates them)', async () => {
        const { host } = setup();
        const h = host as { sharedStorages?: SharedStorages };
        delete h.sharedStorages;
        const source = hypervisorStoresSource(host);
        h.sharedStorages = shared;
        shared.primary.setValue('greeting', 'hi', NOW);
        const cb = vi.fn();
        const off = source.onChange(cb);
        shared.primary.setValue('b', 1, NOW);
        expect(cb).toHaveBeenCalled();
        off();
        expect(byKey(await source.list())['shared:default']).toMatchObject({ keys: 2 });
    });
});

describe('hypervisorStoresSource.onChange', () => {
    it('fires on app store writes, lifecycle, config and orphan changes, shared store writes and use; disposer detaches all', async () => {
        const storage = liveStorage('lights');
        const { source, events, config, live } = setup({ live: { lights: { state: 'started', storage } } });
        const cb = vi.fn();
        const off = source.onChange(cb);
        const fire = [
            () => storage.setValue('a', 1, NOW),
            () => events.emit('app_lifecycle', live.lights, 'stopping'),
            () => config.emit('apps'),
            () => events.emit('orphans_changed'),
            () => shared.primary.setValue('b', 1, NOW),
            () => shared.noteUse('default', 'x'),
        ];
        for (const f of fire) {
            cb.mockClear();
            f();
            expect(cb).toHaveBeenCalled();
        }
        off();
        cb.mockClear();
        fire.forEach(f => f());
        expect(cb).not.toHaveBeenCalled();
    });
});

describe('stores topic', () => {
    it('sends every row, keyed, then deltas of the changed ones (coalesced)', async () => {
        const storage = liveStorage('lights');
        const { source } = setup({ live: { lights: { state: 'started', storage } } });
        const topic = storesTopic(source, { coalesceMs: 20 });
        expect((await topic.snapshot(undefined)).rows.map(r => r.key)).toEqual(['app:lights', 'shared:default']);
        const emit = vi.fn();
        const off = topic.subscribe(undefined, emit);
        await new Promise(r => setTimeout(r, 20)); // first (async) read done
        storage.setValue('a', 1, NOW);
        storage.setValue('b', 2, NOW);
        await vi.waitFor(() => expect(emit).toHaveBeenCalled());
        await new Promise(r => setTimeout(r, 40));
        expect(emit).toHaveBeenCalledTimes(1);
        expect(emit.mock.calls[0][0]).toEqual({ upsert: [expect.objectContaining({ key: 'app:lights', keys: 2 })] });
        off();
    });
});
