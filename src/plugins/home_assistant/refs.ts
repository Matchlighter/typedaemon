// Runtime resolution of ha-typegen's area/floor/label refs (`HassAreaRef`, `HassLabelRefLike`, ...), which are typed
// there but resolved by each consumer against its own registries.

/** A registry entry as a ref can name it */
export interface RegistryRefEntry {
    id: string;
    name: string;
    aliases?: readonly string[];
}

/**
 * IDs of the entries `ref` names, per ha-typegen's `HassRegistryRef`: `id:<id>` = that entry; `name:<name>` = entries
 * with that name or alias; bare = the entry with that ID, else entries with that name, else with that alias. Empty if
 * it names none.
 */
export function resolveRegistryRef(ref: string, entries: Iterable<RegistryRefEntry>): string[] {
    const all = [...entries];
    const ids = (match: (e: RegistryRefEntry) => boolean) => all.filter(match).map(e => e.id);
    const byName = (name: string) => ids(e => e.name === name);
    const byAlias = (name: string) => ids(e => e.aliases?.includes(name) ?? false);

    if (ref.startsWith("id:")) return ids(e => e.id === ref.slice(3));
    if (ref.startsWith("name:")) {
        const name = ref.slice(5);
        return [...new Set([...byName(name), ...byAlias(name)])];
    }

    const byId = ids(e => e.id === ref);
    if (byId.length) return byId;
    const named = byName(ref);
    return named.length ? named : byAlias(ref);
}

/**
 * {@link resolveRegistryRef} over several refs, deduped. A ref naming no entry is kept verbatim, so a filter over the
 * result still matches nothing for it (rather than an empty filter matching everything).
 */
export function resolveRegistryRefs(refs: Iterable<string>, entries: Iterable<RegistryRefEntry>): string[] {
    const all = [...entries];
    return [...new Set([...refs].flatMap(ref => {
        const ids = resolveRegistryRef(ref, all);
        return ids.length ? ids : [ref];
    }))];
}

/** Registry entries of the plugin's (ha-mobx-store) area/floor/label models, for ref resolution */
export const areaRefEntries = (areas: Record<string, { area_id: string; name: string; aliases?: readonly string[] }>) =>
    Object.values(areas).map((a): RegistryRefEntry => ({ id: a.area_id, name: a.name, aliases: a.aliases }));

export const labelRefEntries = (labels: Record<string, { label_id: string; name: string }>) =>
    Object.values(labels).map((l): RegistryRefEntry => ({ id: l.label_id, name: l.name }));
