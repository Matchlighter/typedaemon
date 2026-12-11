// Runtime resolution of ha-typegen's area/floor/label refs (`HassAreaRef`, `HassLabelRefLike`, ...), which are typed
// there but resolved by each consumer against its own registries.
import type { HAArea } from "@matchlighter/ha-mobx-store/model/area";
import type { HALabel } from "@matchlighter/ha-mobx-store/model/label";

/** A registry entry as a ref can name it */
export interface RegistryRefEntry {
    id: string;
    name: string;
    aliases?: readonly string[];
}

/** Registry entries indexed by ID, name and alias, to resolve refs against */
export class RegistryRefIndex {
    private readonly names = new Map<string, string>();
    private readonly byName = new Map<string, string[]>();
    private readonly byAlias = new Map<string, string[]>();

    constructor(entries: Iterable<RegistryRefEntry>) {
        const add = (map: Map<string, string[]>, key: string, id: string) => {
            const ids = map.get(key);
            if (ids) ids.push(id); else map.set(key, [id]);
        };
        for (const e of entries) {
            this.names.set(e.id, e.name);
            add(this.byName, e.name, e.id);
            for (const alias of e.aliases ?? []) add(this.byAlias, alias, e.id);
        }
    }

    /**
     * IDs of the entries `ref` names, per ha-typegen's `HassRegistryRef`: `id:<id>` = that entry; `name:<name>` =
     * entries with that name or alias; bare = the entry with that ID, else entries with that name, else with that
     * alias. Empty if it names none.
     */
    resolve(ref: string): string[] {
        const byId = (id: string) => this.names.has(id) ? [id] : [];
        const byName = (name: string) => this.byName.get(name) ?? [];
        const byAlias = (name: string) => this.byAlias.get(name) ?? [];

        if (ref.startsWith("id:")) return byId(ref.slice(3));
        if (ref.startsWith("name:")) {
            const name = ref.slice(5);
            return [...new Set([...byName(name), ...byAlias(name)])];
        }

        const id = byId(ref);
        if (id.length) return id;
        const named = byName(ref);
        return named.length ? [...named] : [...byAlias(ref)];
    }

    /**
     * {@link resolve} over several refs, deduped. A ref naming no entry is kept verbatim, so a filter over the result
     * still matches nothing for it (rather than an empty filter matching everything).
     */
    resolveAll(refs: Iterable<string>): string[] {
        return [...new Set([...refs].flatMap(ref => {
            const ids = this.resolve(ref);
            return ids.length ? ids : [ref];
        }))];
    }

    /** Name of the entry with ID `id` */
    nameOf(id: string): string | undefined {
        return this.names.get(id);
    }
}

/** Ref index of the plugin's (ha-mobx-store) areas */
export const areaRefIndex = (areas: Record<string, Pick<HAArea, "area_id" | "name" | "aliases">>) =>
    new RegistryRefIndex(Object.values(areas).map(a => ({ id: a.area_id, name: a.name, aliases: a.aliases })));

/** Ref index of the plugin's (ha-mobx-store) labels */
export const labelRefIndex = (labels: Record<string, Pick<HALabel, "label_id" | "name">>) =>
    new RegistryRefIndex(Object.values(labels).map(l => ({ id: l.label_id, name: l.name })));
