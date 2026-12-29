import type { GlobalEntityRow } from "./protocol";
import { coalesceChanges, keyedRowsTopic, type TopicProvider } from "./topics";

/** Data-source seam of the `entities` topic: says "something may have changed"; the topic works out the delta. */
export interface EntitiesSource {
    list(): Promise<GlobalEntityRow[]>;
    onChange(cb: () => void): () => void;
}

/** Every change re-reads the entities of all apps, so bursts (eg an app registering its entities) are coalesced for `coalesceMs` */
export function entitiesTopic(source: EntitiesSource, { coalesceMs = 250 } = {}): TopicProvider<'entities'> {
    return keyedRowsTopic({
        read: async () => ({ rows: await source.list() }),
        onChange: coalesceChanges((_params, cb) => source.onChange(cb), coalesceMs),
    });
}
