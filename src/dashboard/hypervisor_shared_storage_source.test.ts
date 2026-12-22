import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

vi.mock('../hypervisor/logging', () => ({ logMessage: vi.fn() }));

import { PersistentStorage, SharedStorages } from '../hypervisor/persistent_storage';
import { hypervisorSharedStorageSource, type SharedStorageHost } from './hypervisor_shared_storage_source';
import { sharedStorageTopic } from './shared_storage_topic';

const NOW = { min_time_to_disk: 0, max_time_to_disk: 0 };

let dir: string;
let shared: SharedStorages;
beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-dash-shared-'));
    shared = new SharedStorages(path.join(dir, '.typedaemon', 'shared_storage'));
    fs.mkdirSync(shared.root_directory, { recursive: true });
    await shared.initialize();
});
afterEach(async () => {
    await shared.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
});

const source = () => hypervisorSharedStorageSource({ working_directory: dir, sharedStorages: shared } as SharedStorageHost);

/** A store file a previous run left, not loaded in this one */
async function seed(name: string, values: Record<string, unknown>) {
    const s = new PersistentStorage(shared.fileOf(name));
    for (const [k, v] of Object.entries(values)) s.setValue(k, v, NOW);
    await s.dispose();
}

describe('hypervisorSharedStorageSource', () => {
    it('lists a loaded store: path relative to the working dir, rows', async () => {
        shared.primary.setValue('greeting', 'hi', NOW);
        const snap = (await source().get('default'))!;
        expect(snap.path).toBe(path.join('.typedaemon', 'shared_storage', 'default.jkv'));
        expect(snap.rows).toEqual([expect.objectContaining({ key: 'greeting', value: 'hi', internal: false })]);
    });

    it('reads a store that is only on disk without loading it', async () => {
        await seed('presence', { home: ['a'] });
        expect((await source().get('presence'))!.rows).toEqual([expect.objectContaining({ key: 'home', value: ['a'] })]);
        expect(shared.list()).toEqual(['default']);
    });

    it('knows no store that is neither loaded nor on disk, and accepts no path as a name', async () => {
        fs.writeFileSync(path.join(dir, 'outside.jkv'), 'SET {"secret":1}\n');
        for (const name of ['nope', '../../outside', '../shared_storage/default', 42 as any, undefined as any]) {
            expect(await source().get(name)).toBeUndefined();
            await expect(source().value(name, 'secret')).rejects.toThrow('Unknown shared store');
            await expect(source().remove(name, 'secret')).rejects.toThrow('Unknown shared store');
        }
        expect(fs.existsSync(shared.fileOf('nope'))).toBe(false);
        expect(shared.list()).toEqual(['default']);
    });

    it('the topic says which store is unknown', async () => {
        await expect(sharedStorageTopic(source()).snapshot({ name: 'nope' })).rejects.toThrow('Unknown shared store: nope');
    });

    it('value fetches a key of a loaded or on-disk store', async () => {
        shared.primary.setValue('big', { a: 1 }, NOW);
        await seed('other', { k: 2 });
        expect(await source().value('default', 'big')).toEqual({ a: 1 });
        expect(await source().value('other', 'k')).toBe(2);
        await expect(source().value('default', 'nope')).rejects.toThrow("No key 'nope'");
    });

    it('onChange fires on writes to that store only, and when it is loaded or gains a user', async () => {
        const cb = vi.fn();
        const off = source().onChange('other', cb);
        shared.primary.setValue('k', 1, NOW);
        expect(cb).not.toHaveBeenCalled();
        const other = await shared.load('other');
        expect(cb).toHaveBeenCalledTimes(1);
        other.setValue('k', 1, NOW);
        shared.noteUse('other', 'lights');
        expect(cb).toHaveBeenCalledTimes(3);
        off();
        other.setValue('k', 2, NOW);
        expect(cb).toHaveBeenCalledTimes(3);
    });

    it('the topic streams writes as keyed deltas', async () => {
        const emit = vi.fn();
        const off = sharedStorageTopic(source()).subscribe({ name: 'default' }, emit);
        await new Promise(r => setTimeout(r, 0)); // first (async) read done
        shared.primary.setValue('a', 1, NOW);
        await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(1));
        expect(emit.mock.calls[0][0]).toEqual({ upsert: [expect.objectContaining({ key: 'a', value: 1 })] });
        shared.primary.setValue('a', undefined, NOW);
        await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(2));
        expect(emit.mock.calls[1][0]).toEqual({ remove: ['a'] });
        off();
    });

    describe('remove', () => {
        it('deletes the key through the loaded store (the single writer) and on disk', async () => {
            shared.primary.setValue('a', 1, NOW);
            shared.primary.setValue('b', 2, NOW);
            await source().remove('default', 'a');
            expect(shared.primary.hasKey('a')).toBe(false);
            const reread = new PersistentStorage(shared.fileOf('default'));
            await reread.load();
            expect(reread.keys).toEqual(['b']);
        });

        it('loads a store that is only on disk to delete from it', async () => {
            await seed('other', { a: 1, b: 2 });
            await source().remove('other', 'a');
            expect(shared.get('other')!.keys).toEqual(['b']);
        });

        it('refuses internal keys', async () => {
            shared.primary.setValue('_destroyers', {}, NOW);
            await expect(source().remove('default', '_destroyers')).rejects.toThrow('internal');
            expect(shared.primary.hasKey('_destroyers')).toBe(true);
        });
    });
});
