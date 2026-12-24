import { HA_PLUGIN_KEY_PREFIX } from "../storage_keys";
import { AbstractConstructor } from "type-fest";

import { TDEntity } from ".";
import { HomeAssistantPlugin } from "../plugin";
import { DestroyerStore } from "../../../hypervisor/destroyer";
import { logMessage, logPluginClientMessage } from "../../../hypervisor/logging";
import { HyperWrapper } from "../../../hypervisor/managed_apps";
import { get_plugin } from "../../base";
import { entityCuid } from "./inspect";
import { LEGACY_ENTITY_BACKEND } from "./backends";
import { EntityStore } from "./store";

export interface AutoCleanEntry {
    uuid: string;
    name?: string;
    cleaner_opts: any;
    cleaner_key: string;
}

export const SymbolAutocleaner = Symbol("Autoclean Destructor");

export const autoCleanEntitiesKey = (plg: HomeAssistantPlugin) => {
    return `${HA_PLUGIN_KEY_PREFIX}${plg[HyperWrapper].id}].entities.auto_clean`;
}

function cleanerUUID(entity: TDEntity<any>) {
    return entityCuid(entity as any);
}

export interface Autocleaner<T extends TDEntity<any> = TDEntity<any>, P = any> {
    key: string;
    make_entry: (entity: T) => P;
    destroy_entity: (data: P, store: EntityStore) => Promise<void>;
    /** Backend (`EntityBackendKind`) the entry's entity was created on, for entities created through one */
    backend_of?: (data: P) => string | undefined;
}

export const setAutocleaner = <T extends TDEntity<any>>(cls: AbstractConstructor<T>, cleaner: Autocleaner<T>) => {
    cls[SymbolAutocleaner] = cleaner;
    registerAutocleaner(cleaner);
}

const autocleaners: Record<string, Autocleaner> = {};

export const getAutocleaner = (key: string) => {
    return autocleaners[key];
}

export const registerAutocleaner = (cleaner: Autocleaner | { [SymbolAutocleaner]: Autocleaner }) => {
    if (cleaner[SymbolAutocleaner]) cleaner = cleaner[SymbolAutocleaner];
    // @ts-ignore
    autocleaners[cleaner.key] = cleaner;
}

const makeEntry = (entity: TDEntity<any>, cleaner: Autocleaner): AutoCleanEntry => ({
    uuid: entity.uuid,
    name: (entity as any).name,
    cleaner_opts: cleaner.make_entry(entity),
    cleaner_key: cleaner.key,
});

export const trackAutocleanEntity = (store: EntityStore, entity: TDEntity<any>) => {
    const cleaner: Autocleaner = entity.constructor[SymbolAutocleaner];
    if (!cleaner) return;

    logPluginClientMessage(store.plugin, "debug", `Adding '${entity.uuid}' to autocleans`);

    const { application, plugin } = store;
    application.persistedStorage.objectSet(autoCleanEntitiesKey(plugin), cleanerUUID(entity), makeEntry(entity, cleaner), { min_time_to_disk: 5000, max_time_to_disk: 15_000 });
}

/** Drop the entity's autoclean entry, if an earlier registration with `auto_clean` left one: registered without it, it stays in HA when undeclared */
export const untrackAutocleanEntity = (store: EntityStore, entity: TDEntity<any>) => {
    const key = autoCleanEntitiesKey(store.plugin);
    const cuid = cleanerUUID(entity);
    if (!store.application.persistedStorage.getValue(key)?.[cuid]) return;
    logPluginClientMessage(store.plugin, "debug", `Removing '${entity.uuid}' from autocleans`);
    store.application.persistedStorage.objectSet(key, cuid, undefined, { min_time_to_disk: 0, max_time_to_disk: 10_000 });
}

const entryIn = (store: EntityStore, key: string, cuid: string) => {
    const entry: AutoCleanEntry | undefined = store.application.persistedStorage.getValue(key)?.[cuid];
    const cleaner = entry && getAutocleaner(entry.cleaner_key);
    return cleaner ? { entry, cleaner } : undefined;
}

/** The entity's autoclean entry, from its last registration with `auto_clean` (possibly on another backend), and its cleaner */
export const autocleanEntryOf = (store: EntityStore, entity: TDEntity<any>) => {
    return entryIn(store, autoCleanEntitiesKey(store.plugin), cleanerUUID(entity));
}

/**
 * Backend registry: where every entity of the app was last created, `auto_clean` or not, as an autoclean-style entry
 * (`Autocleaner.backend_of`, `destroy_entity`). A backend switch reads it to move the entity and remove it from its old
 * backend. Autoclean never reads it, so it removes only entities the app registered with `auto_clean`.
 */
export const entityBackendsKey = (plg: HomeAssistantPlugin) => {
    return `${HA_PLUGIN_KEY_PREFIX}${plg[HyperWrapper].id}].entities.backends`;
}

/** Record the backend the entity is registered on (entities of classes whose autoclean entries name one) */
export const recordEntityBackend = (store: EntityStore, entity: TDEntity<any>) => {
    const cleaner: Autocleaner = entity.constructor[SymbolAutocleaner];
    if (!cleaner?.backend_of) return;
    store.application.persistedStorage.objectSet(entityBackendsKey(store.plugin), cleanerUUID(entity), makeEntry(entity, cleaner), { min_time_to_disk: 5000, max_time_to_disk: 15_000 });
}

const forgetEntityBackend = (store: EntityStore, cuid: string) => {
    if (!store.application.persistedStorage.getValue(entityBackendsKey(store.plugin))?.[cuid]) return;
    store.application.persistedStorage.objectSet(entityBackendsKey(store.plugin), cuid, undefined, { min_time_to_disk: 0, max_time_to_disk: 10_000 });
}

/**
 * Where the entity was last created, and the cleaner that removes it from there: its backend registry entry, else (not
 * registered since the registry was added) its autoclean entry
 */
export const lastEntryOf = (store: EntityStore, entity: TDEntity<any>) => {
    return entryIn(store, entityBackendsKey(store.plugin), cleanerUUID(entity)) ?? autocleanEntryOf(store, entity);
}

/**
 * Entry (and cleaner) of an entity nothing is recorded about, as if created on `LEGACY_ENTITY_BACKEND`: releases before
 * the backend registry only recorded auto-cleaned entities. Undefined if its class was never on that backend.
 */
export const legacyEntryOf = (store: EntityStore, entity: TDEntity<any>) => {
    const cleaner: Autocleaner = entity.constructor[SymbolAutocleaner];
    if (!cleaner?.backend_of || (entity.constructor as any).backend) return undefined;
    const entry = makeEntry(entity, cleaner);
    return { entry: { ...entry, cleaner_opts: { ...entry.cleaner_opts, backend: LEGACY_ENTITY_BACKEND } }, cleaner };
}

/**
 * Leftovers: the copies of an entity on backends the app switched it away from, until removed from there. By the entity's
 * cuid, then backend (`EntityBackendKind`): autoclean-style entries that remove the copy.
 */
export const entityLeftoversKey = (plg: HomeAssistantPlugin) => {
    return `${HA_PLUGIN_KEY_PREFIX}${plg[HyperWrapper].id}].entities.leftovers`;
}

type Leftovers = Record<string, AutoCleanEntry>;

const leftoversIn = (store: EntityStore, cuid: string): Leftovers => {
    return store.application.persistedStorage.getValue(entityLeftoversKey(store.plugin))?.[cuid] ?? {};
}

const setLeftovers = (store: EntityStore, cuid: string, leftovers: Leftovers) => {
    const value = Object.keys(leftovers).length ? leftovers : undefined;
    store.application.persistedStorage.objectSet(entityLeftoversKey(store.plugin), cuid, value, { min_time_to_disk: 0, max_time_to_disk: 10_000 });
}

/** Remember that the entity's copy on backend `kind` (removed by `entry`) is left to remove */
export const addLeftover = (store: EntityStore, entity: TDEntity<any>, kind: string, entry: AutoCleanEntry) => {
    const cuid = cleanerUUID(entity);
    setLeftovers(store, cuid, { ...leftoversIn(store, cuid), [kind]: entry });
}

/** The copies left of the entity (cuid) on backends it was switched away from, each with the cleaner that removes it */
export const leftoversOf = (store: EntityStore, cuid: string) => {
    return Object.entries(leftoversIn(store, cuid)).flatMap(([kind, entry]) => {
        const cleaner = getAutocleaner(entry.cleaner_key);
        return cleaner ? [{ kind, entry, cleaner }] : [];
    });
}

/** Forget the entity's (cuid) copy on backend `kind`: removed, or its live copy again */
export const forgetLeftover = (store: EntityStore, cuid: string, kind: string) => {
    const leftovers = { ...leftoversIn(store, cuid) };
    if (!(kind in leftovers)) return;
    delete leftovers[kind];
    setLeftovers(store, cuid, leftovers);
}

/** Remove the entity's (cuid) copy on a backend it was switched away from, then forget it. Throws (keeping it) if removal fails */
export const removeLeftover = async (store: EntityStore, cuid: string, { kind, entry, cleaner }: { kind: string, entry: AutoCleanEntry, cleaner: Autocleaner }) => {
    await cleaner.destroy_entity(entry.cleaner_opts, store);
    forgetLeftover(store, cuid, kind);
}

/** Remove the leftovers of entities the app doesn't track (those of tracked ones are removed when they register) */
const removeUntrackedLeftovers = async (store: EntityStore) => {
    const failures: { uuid: string; error: Error }[] = [];
    const tracked = new Set([...store.tracked_entities].map(cleanerUUID));
    const all: Record<string, Leftovers> = store.application.persistedStorage.getValue(entityLeftoversKey(store.plugin)) ?? {};
    for (const cuid of Object.keys(all)) {
        if (tracked.has(cuid)) continue;
        for (const leftover of leftoversOf(store, cuid)) {
            const { kind, entry } = leftover;
            try {
                logPluginClientMessage(store.plugin, "debug", `Removing '${entry.uuid}' from the ${kind} backend (left after switching backends)`);
                await removeLeftover(store, cuid, leftover);
            } catch (ex) {
                logPluginClientMessage(store.plugin, "warn", `Failed to remove entity '${entry.uuid}' from the ${kind} backend:`, ex);
                failures.push({ uuid: entry.uuid, error: ex });
            }
        }
    }
    return failures;
}

/**
 * Remove from HA every autoclean entry the app does not track, and the leftovers (see `entityLeftoversKey`) of entities
 * it does not track. An entry whose removal fails stays in the registry (retried next time) and is returned; callers that must not proceed past a failure (orphan cleanup) check the result.
 */
export const autocleanEntities = async (store: EntityStore) => {
    const failures: { uuid: string; error: Error }[] = [];
    const { application, plugin } = store;
    const currentEnityIds = new Set<string>();
    for (let ent of store.tracked_entities) {
        currentEnityIds.add(ent.uuid);
    }

    const autocleanKey = autoCleanEntitiesKey(plugin);
    const entries: Record<string, AutoCleanEntry> = application.persistedStorage.getValue(autocleanKey) ?? {};

    // Only allow each UUID (but not CUID) once. This allows this logic to work when a UUID is re-used/transmuted to a different domain
    const encounteredUUIDs = new Set<string>();
    const keepEntriesByCUID = {};

    for (let [cuid, ent] of Object.entries(entries).reverse()) {
        if (currentEnityIds.has(ent.uuid) && !encounteredUUIDs.has(ent.uuid)) {
            encounteredUUIDs.add(ent.uuid)
            keepEntriesByCUID[cuid] = ent;
        } else {
            try {
                logPluginClientMessage(plugin, "debug", `Autocleaning '${ent.uuid}'`);
                const cleaner = getAutocleaner(ent.cleaner_key);
                // TODO Should this hold up the thread, or occur totally asynchronously?
                await cleaner.destroy_entity(ent.cleaner_opts, store);
                forgetEntityBackend(store, cuid);
            } catch (ex) {
                logPluginClientMessage(plugin, "warn", `Failed to autoclean entity '${ent.uuid}':`, ex)
                // Forgetting it would leave the entity in HA for good
                keepEntriesByCUID[cuid] = ent;
                failures.push({ uuid: ent.uuid, error: ex });
            }
        }
    }
    application.persistedStorage.setValue(autocleanKey, keepEntriesByCUID, { min_time_to_disk: 0, max_time_to_disk: 10_000 });
    failures.push(...await removeUntrackedLeftovers(store));
    return failures;
}

/**
 * Remove one unlinked entity (an autoclean registry entry the app no longer tracks) from HA and the registry.
 * The registry entry stays if HA removal fails, so it can be retried.
 */
export const destroyUnlinkedEntity = async (store: EntityStore, cuid: string) => {
    const { application, plugin } = store;
    const autocleanKey = autoCleanEntitiesKey(plugin);
    const entry: AutoCleanEntry | undefined = application.persistedStorage.getValue(autocleanKey)?.[cuid];
    if (!entry) throw new Error(`No unlinked entity '${cuid}'`);
    if ([...store.tracked_entities].some(e => cleanerUUID(e) === cuid)) throw new Error(`Entity '${cuid}' is still linked`);

    logPluginClientMessage(plugin, "debug", `Deleting unlinked entity '${entry.uuid}'`);
    await getAutocleaner(entry.cleaner_key).destroy_entity(entry.cleaner_opts, store);
    application.persistedStorage.objectSet(autocleanKey, cuid, undefined, { min_time_to_disk: 0, max_time_to_disk: 10_000 });
    forgetEntityBackend(store, cuid);
    plugin.entityEvents.emit('change', application);
}

export const HAEntititesDestroyer = DestroyerStore.defineDestroyerClass("HAEntities", async (app, { plugin_id }: { plugin_id: string }) => {
    logMessage("info", "Cleaning HA Entities");
    const pl = get_plugin<HomeAssistantPlugin>(plugin_id);
    const store = pl.api._getEntityStore();
    const failures = await autocleanEntities(store);
    if (failures.length) {
        throw new Error(`Couldn't remove ${failures.length} entities from Home Assistant: ${failures.map(f => `${f.uuid} (${f.error?.message ?? f.error})`).join(", ")}`);
    }
})
