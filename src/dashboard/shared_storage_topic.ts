import type { StorageSnapshot } from "./protocol";
import { keyedRowsTopic, type TopicProvider } from "./topics";

/**
 * Data-source seam of the `sharedStorage` topic (see `hypervisorSharedStorageSource`).
 * The source only says "something may have changed"; the topic works out the delta.
 */
export interface SharedStorageSource {
    /** Current store; undefined if there is no such store */
    get(name: string): Promise<StorageSnapshot | undefined>;
    onChange(name: string, cb: () => void): () => void;
}

export function sharedStorageTopic(source: SharedStorageSource): TopicProvider<'sharedStorage'> {
    return keyedRowsTopic({
        read: ({ name }) => source.get(name),
        onChange: ({ name }, cb) => source.onChange(name, cb),
        subject: 'shared store',
        idOf: ({ name }) => name,
    });
}
