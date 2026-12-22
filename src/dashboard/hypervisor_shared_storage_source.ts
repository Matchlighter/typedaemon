import * as path from "path";
import { sharedListener } from "../common/shared_listener";
import type { Hypervisor } from "../hypervisor/hypervisor";
import { isInternalStorageKey, PersistentStorage, type SharedStorages } from "../hypervisor/persistent_storage";
import { storageRows } from "./hypervisor_app_storage_source";
import type { StorageSnapshot } from "./protocol";
import type { SharedStorageSource } from "./shared_storage_topic";

/** What the dashboard needs from the hypervisor (public API only) */
export type SharedStorageHost = Pick<Hypervisor, 'working_directory' | 'sharedStorages'>;

/** Every shared store: the loaded ones and those only on disk, sorted */
export async function sharedStoreNames(shared: SharedStorages): Promise<string[]> {
    return [...new Set([...shared.list(), ...await shared.listOnDisk()])].sort();
}

/** `cb` on any write to a loaded shared store, and when one is loaded or gains a user */
export function observeSharedStorages(shared: SharedStorages, cb: (name: string) => void): () => void {
    const offChange = sharedListener(shared, 'change', cb);
    const offUsage = sharedListener(shared, 'usage', cb);
    return () => { offChange(); offUsage() };
}

export function hypervisorSharedStorageSource(host: SharedStorageHost): SharedStorageSource & {
    value(name: string, key: string): Promise<unknown>;
    remove(name: string, key: string): Promise<void>;
} {
    const shared = () => host.sharedStorages;

    /** Store names come from the socket: only a loaded store or an existing file is accepted, so no name reaches outside the folder or creates a store */
    const known = async (name: unknown) => typeof name === 'string' && (!!shared().get(name) || (await shared().listOnDisk()).includes(name));
    const assertKnown = async (name: string) => {
        if (!await known(name)) throw new Error(`Unknown shared store: ${name}`);
    };

    /** The loaded store, else a read-only temporary load of its file (dropped unwritten) */
    const read = async (name: string) => {
        const open = shared().get(name);
        if (open) return open;
        const temp = new PersistentStorage(shared().fileOf(name));
        await temp.load();
        return temp;
    };

    return {
        async get(name): Promise<StorageSnapshot | undefined> {
            if (!await known(name)) return undefined;
            const file = shared().fileOf(name);
            return { path: path.relative(host.working_directory, file), rows: storageRows(await read(name), file) };
        },

        onChange: (name, cb) => observeSharedStorages(shared(), n => { if (n === name) cb() }),

        async value(name, key) {
            await assertKnown(name);
            const store = await read(name);
            if (store.getValue(key) == null) throw new Error(`No key '${key}'`);
            return store.getValue(key);
        },

        async remove(name, key) {
            if (isInternalStorageKey(key)) throw new Error(`Refusing to remove internal key '${key}'`);
            await assertKnown(name);
            // Through the hypervisor's own (single) writer: writing the file behind a loaded store's back would be lost on its next compaction
            await (await shared().load(name)).deleteKey(key);
        },
    };
}
