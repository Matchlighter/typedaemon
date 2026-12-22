import type { StoreSummaryRow } from "./protocol";
import { coalesceChanges, keyedRowsTopic, type TopicProvider } from "./topics";

/**
 * Data-source seam of the `stores` topic (see `hypervisorStoresSource`).
 * The source only says "something may have changed"; the topic re-reads and works out the delta.
 */
export interface StoresSource {
    list(): Promise<StoreSummaryRow[]>;
    onChange(cb: () => void): () => void;
}

/** `coalesceMs`: every write to any store is a change; a burst of them becomes one re-read */
export function storesTopic(source: StoresSource, { coalesceMs = 250 } = {}): TopicProvider<'stores'> {
    return keyedRowsTopic({
        read: async () => ({ rows: await source.list() }),
        onChange: coalesceChanges((_params, cb) => source.onChange(cb), coalesceMs),
    });
}
