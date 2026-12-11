// Ref indexes (ha-typegen's RegistryRefIndex) over the plugin's (ha-mobx-store) area/label registries.
import { RegistryRefIndex } from "ha-typegen";
import type { HAArea } from "@matchlighter/ha-mobx-store/model/area";
import type { HALabel } from "@matchlighter/ha-mobx-store/model/label";

/** Ref index of the plugin's (ha-mobx-store) areas */
export const areaRefIndex = (areas: Record<string, Pick<HAArea, "area_id" | "name" | "aliases">>) =>
    new RegistryRefIndex(Object.values(areas).map(a => ({ id: a.area_id, name: a.name, aliases: a.aliases })));

/** Ref index of the plugin's (ha-mobx-store) labels */
export const labelRefIndex = (labels: Record<string, Pick<HALabel, "label_id" | "name">>) =>
    new RegistryRefIndex(Object.values(labels).map(l => ({ id: l.label_id, name: l.name })));
