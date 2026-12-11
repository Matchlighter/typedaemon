import type { SearchParameter } from "@matchlighter/ha-mobx-store/search";
import type { HassAreaRefLike, HassLabelRefLike } from "ha-typegen";

import type { HomeAssistantPlugin } from "./plugin";
import { areaRefEntries, labelRefEntries, resolveRegistryRefs, type RegistryRefEntry } from "./refs";

type StoreSearchObject = Exclude<SearchParameter, string | Function>;
/** What the store matches besides names: its models, regexes, predicates */
type NonName<T> = Exclude<T, string | string[]>;

/**
 * Criteria for `ha.searchEntities`: a pattern string (`"light.*[area=Kitchen][night]"`), a predicate, or an object whose
 * fields each take a value, an array (any of), a regex or a predicate. `area` and `labels` take ha-typegen refs (ID,
 * name or alias; `id:` / `name:` force one), typed from the generated registries.
 */
export type HassEntitySearch =
    | Exclude<SearchParameter, StoreSearchObject>
    | Omit<StoreSearchObject, "area" | "labels"> & {
        area?: HassAreaRefLike | HassAreaRefLike[] | NonName<StoreSearchObject["area"]>;
        /** Each entry must match one of the entity's labels */
        labels?: (HassLabelRefLike | HassLabelRefLike[] | NonName<NonNullable<StoreSearchObject["labels"]>[number]>)[];
    };

/** Names of the entries refs name (the store matches areas/labels by name); refs naming none are kept verbatim */
function refNames(refs: string[], entries: RegistryRefEntry[]) {
    const names = new Map(entries.map(e => [e.id, e.name]));
    return resolveRegistryRefs(refs, entries).map(id => names.get(id) ?? id);
}

/** A string or string[] search value as the names its refs resolve to; other values unchanged */
function resolveRefValue<T>(value: T, entries: () => RegistryRefEntry[]) {
    const isRefs = typeof value == "string" || (Array.isArray(value) && value.every(v => typeof v == "string"));
    if (!isRefs) return value;
    const names = refNames([value].flat() as string[], entries());
    return typeof value == "string" && names.length == 1 ? names[0] : names;
}

/** `criteria` as ha-mobx-store searches it: area/label refs resolved against the plugin's registries */
export function toStoreSearch(plugin: HomeAssistantPlugin, criteria: HassEntitySearch): SearchParameter {
    if (typeof criteria != "object" || criteria == null) return criteria;

    const resolved = { ...criteria } as StoreSearchObject;
    if (criteria.area !== undefined) {
        resolved.area = resolveRefValue(criteria.area, () => areaRefEntries(plugin.areas)) as StoreSearchObject["area"];
    }
    if (criteria.labels) {
        resolved.labels = criteria.labels.map(l => resolveRefValue(l, () => labelRefEntries(plugin.labels)));
    }
    return resolved;
}
