import * as fs from "fs";
import { isInternalStorageKey, PersistentStorage } from "../hypervisor/persistent_storage";

/** A store's user data at a glance. Internal keys are only counted: they are left out of `keys`, `bytes` and `lastWriteAt` */
export interface StoreSummary {
    keys: number;
    internalKeys: number;
    /** Serialized (JSON, UTF-8) bytes of the user keys */
    bytes: number;
    /** epoch ms of the newest write to a user key; absent when there is none (or none was written this run and there is no `fallbackAt`) */
    lastWriteAt?: number;
}

/** `fallbackAt` dates keys not written during this run (pass the store file's mtime) */
export function storeSummary(store: PersistentStorage, fallbackAt?: number): StoreSummary {
    let keys = 0, bytes = 0, internalKeys = 0, lastWriteAt: number | undefined;
    for (const k of store.keys) {
        if (store.getValue(k) == null) continue;
        if (isInternalStorageKey(k)) { internalKeys++; continue }
        keys++;
        bytes += store.keyBytes(k);
        const at = store.keyInfo(k)?.at ?? fallbackAt;
        if (at !== undefined && (lastWriteAt === undefined || at > lastWriteAt)) lastWriteAt = at;
    }
    return { keys, internalKeys, bytes, ...(lastWriteAt !== undefined && { lastWriteAt }) };
}

/** mtime of `file`; now if it cannot be read (the store was not written to disk yet) */
export const fileMtime = (file: string) => { try { return fs.statSync(file).mtimeMs } catch { return Date.now() } };

const EMPTY: StoreSummary = { keys: 0, internalKeys: 0, bytes: 0 };

/**
 * Reader of the summary of store files nobody has open (stopped apps, unloaded shared stores). A missing file is an empty store.
 * Each file is read once per version (mtime and size), so listing unchanged files again is cheap. Rejects if the file cannot be read.
 */
export function storeFileSummaries() {
    const cache = new Map<string, { stamp: string; summary?: StoreSummary; error?: Error }>();
    return async (file: string): Promise<StoreSummary> => {
        let stat: fs.Stats;
        try {
            stat = await fs.promises.stat(file);
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ENOENT') { cache.delete(file); return EMPTY }
            throw e;
        }
        const stamp = `${stat.mtimeMs}:${stat.size}`;
        let hit = cache.get(file);
        if (hit?.stamp !== stamp) {
            const store = new PersistentStorage(file);
            try {
                await store.load();
                hit = { stamp, summary: storeSummary(store, stat.mtimeMs) };
            } catch (e) {
                hit = { stamp, error: e as Error };
            }
            cache.set(file, hit);
        }
        if (hit.error) throw hit.error;
        return hit.summary;
    };
}
