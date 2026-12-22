import * as fs from "fs";
import * as path from "path";
import { sharedListener } from "../common/shared_listener";
import type { Hypervisor } from "../hypervisor/hypervisor";
import { listOrphanIds } from "../hypervisor/orphan_apps";
import type { PersistentStorage } from "../hypervisor/persistent_storage";
import { onAppLifecycle } from "./follow_app";
import { liveStore, observeAppStorage, type AppStorageObserveHost } from "./hypervisor_app_storage_source";
import { observeSharedStorages, sharedStoreNames } from "./hypervisor_shared_storage_source";
import { observeAllApps, type AllAppsHost } from "./observe_all_apps";
import type { StoreSummaryRow } from "./protocol";
import { fileMtime, storeFileSummaries, storeSummary } from "./store_summary";
import type { StoresSource } from "./stores_topic";

/** What the dashboard needs from the hypervisor (public API only) */
export type StoresHost = AppStorageObserveHost & AllAppsHost & Pick<Hypervisor, 'listApplications' | 'working_directory' | 'operations_directory' | 'defaultAppPersistenceFile' | 'sharedStorages'>;

type RowBase = Omit<StoreSummaryRow, 'path' | 'keys' | 'internalKeys' | 'bytes'>;

const exists = (file: string) => fs.promises.access(file).then(() => true, () => false);

export function hypervisorStoresSource(host: StoresHost): StoresSource {
    const fileSummaries = storeFileSummaries();
    const shared = () => host.sharedStorages;

    /** Counts of the open store, else of its file; a read error goes in the row */
    const row = async (base: RowBase, file: string, open: PersistentStorage | undefined): Promise<StoreSummaryRow> => {
        const r: StoreSummaryRow = { ...base, path: path.relative(host.working_directory, file), keys: 0, internalKeys: 0, bytes: 0 };
        try {
            Object.assign(r, open ? storeSummary(open, fileMtime(file)) : await fileSummaries(file));
        } catch (e) {
            r.error = (e as Error).message;
        }
        return r;
    };

    /** Every configured or running app (with a store file or not, so the list matches Apps), plus orphans whose store file remains */
    const appRows = async () => {
        const live = new Map(host.listApplications().map(a => [a.id, a]));
        const configured = host.currentConfig.apps ?? {};
        const orphans = new Set(await listOrphanIds(host));
        const ids = [...new Set([...Object.keys(configured), ...live.keys(), ...orphans])];
        const rows = await Promise.all(ids.map(async id => {
            const app = live.get(id);
            const base: RowBase = { key: `app:${id}`, kind: 'app', id, name: app?.options.human_name || configured[id]?.human_name || id, state: app?.state ?? 'stopped' };
            let file: string;
            try {
                file = app ? app.persistence_file : host.defaultAppPersistenceFile(id);
            } catch (e) {
                return { ...base, path: '', keys: 0, internalKeys: 0, bytes: 0, error: (e as Error).message };
            }
            if (orphans.has(id)) {
                if (!await exists(file)) return undefined;
                base.orphan = true;
            }
            return row(base, file, liveStore(app));
        }));
        return rows.filter(r => r !== undefined);
    };

    const sharedRows = async () => Promise.all((await sharedStoreNames(shared())).map(name => {
        const open = shared().get(name);
        return row({ key: `shared:${name}`, kind: 'shared', id: name, name, loaded: !!open, usedBy: shared().usedBy(name) }, shared().fileOf(name), open);
    }));

    return {
        list: async () => [...await appRows(), ...await sharedRows()],

        onChange(cb) {
            const offs = [
                // Writes to app stores; also every lifecycle step and config change of the configured apps
                observeAllApps(host, (id, changed) => observeAppStorage(host, id, changed), cb),
                // Apps that are running but no longer configured
                onAppLifecycle(host, undefined, () => cb()),
                sharedListener(host, 'orphans_changed', cb),
                observeSharedStorages(shared(), () => cb()),
            ];
            return () => offs.forEach(off => off());
        },
    };
}
