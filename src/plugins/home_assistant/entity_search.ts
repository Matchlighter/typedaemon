import type { SearchParameter } from "@matchlighter/ha-mobx-store/search";
import type { HassAreaRefLike, HassLabelRefLike } from "ha-typegen";

import type { HomeAssistantPlugin } from "./plugin";
import { areaRefIndex, labelRefIndex, type RegistryRefIndex } from "./refs";

type StoreSearchObject = Exclude<SearchParameter, string | Function>;
/** What the store matches besides names: its models, regexes, predicates */
type NonName<T> = Exclude<T, string | string[]>;
type NonNameArea = NonName<StoreSearchObject["area"]>;
type NonNameLabel = NonName<NonNullable<StoreSearchObject["labels"]>[number]>;

/**
 * Criteria for `ha.searchEntities`: a pattern string (`"light.*[area=Kitchen][night]"`), a predicate, or an object whose
 * fields each take a value, an array (any of), a regex or a predicate. `area` and `labels` take ha-typegen refs (ID,
 * name or alias; `id:` / `name:` force one), typed from the generated registries.
 */
export type HassEntitySearch =
    | Exclude<SearchParameter, StoreSearchObject>
    | Omit<StoreSearchObject, "area" | "labels"> & {
        area?: HassAreaRefLike | HassAreaRefLike[] | NonNameArea;
        /** Each entry must match one of the entity's labels */
        labels?: (HassLabelRefLike | HassLabelRefLike[] | NonNameLabel)[];
    };

type Refs = string | string[];
const isRefs = (value: unknown): value is Refs =>
    typeof value == "string" || (Array.isArray(value) && value.every(v => typeof v == "string"));

/**
 * A string or string[] search value as the names its refs resolve to (the store matches areas/labels by name; refs
 * naming none are kept verbatim); other values unchanged
 */
function resolveRefValue<V>(value: V | Refs, index: () => RegistryRefIndex): V | Refs {
    if (!isRefs(value)) return value;
    const idx = index();
    const names = idx.resolveAll(typeof value == "string" ? [value] : value).map(id => idx.nameOf(id) ?? id);
    return typeof value == "string" && names.length == 1 ? names[0] : names;
}

/** `criteria` as ha-mobx-store searches it: area/label refs resolved against the plugin's registries */
export function toStoreSearch(plugin: HomeAssistantPlugin, criteria: HassEntitySearch): SearchParameter {
    if (typeof criteria != "object" || criteria == null) return criteria;

    const { area, labels, ...rest } = criteria;
    return {
        ...rest,
        ...(area !== undefined && { area: resolveRefValue<NonNameArea>(area, () => areaRefIndex(plugin.areas)) }),
        ...(labels && { labels: labels.map(l => resolveRefValue<NonNameLabel>(l, () => labelRefIndex(plugin.labels))) }),
    };
}
