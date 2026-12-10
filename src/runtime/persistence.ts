
import { observable } from "mobx";

import type { ClassAccessorDecorator } from "@matchlighter/common_library/decorators/20223fills";
import { optional_config_decorator } from "@matchlighter/common_library/decorators/utils";

import { chainedDecorators, dec_once } from "../common/decorators";
import { current } from "./../hypervisor/current";
import { HyperWrapper } from "./../hypervisor/managed_apps";
import { PersistentEntryOptions, PersistentStorage } from "./../hypervisor/persistent_storage";
import { Application } from "./application";

// TODO Autoclean @persistent entries

const DEFAULT_POLICY: PersistentEntryOptions = {
    min_time_to_disk: 1000,
    max_time_to_disk: 3000,
}

/**
 * Mark a property as persistent - it's value will be saved to disk and restored when the app starts
 */
export const persistent = optional_config_decorator([{}], (options?: Partial<PersistentEntryOptions> & { id?: string }): ClassAccessorDecorator<Application, any> => {
    return chainedDecorators([
        dec_once(observable),
        dec_once({ loud: true, key: "@persistence.property" }, (access, context) => {
            const key = options.id || `@persistent-${String(context.name)}`;
            return {
                init(value) {
                    const hva = this[HyperWrapper];
                    if (hva.persistedStorage.hasKey(key)) {
                        value = hva.persistedStorage.getValue(key);
                    }
                    return value;
                },
                set(value) {
                    const hva = this[HyperWrapper];
                    access.set.call(this, value);
                    hva.persistedStorage.setValue(key, value, { ...DEFAULT_POLICY, ...options })
                },
            }
        })
    ])
})

const create_api = (storage: PersistentStorage) => {
    return {
        set(key: string, value: any, options?: Partial<PersistentEntryOptions>) {
            return storage.setValue(key, value, { ...DEFAULT_POLICY, ...options });
        },
        get(key: string) {
            return storage.getValue(key);
        },
        delete(key: string, options?: Partial<PersistentEntryOptions>) {
            return storage.setValue(key, undefined, { ...DEFAULT_POLICY, ...options });
        },
    }
}

export const persistence = {
    property: persistent,

    set(key: string, value: any, options?: Partial<PersistentEntryOptions>) {
        const ps = current.application.persistedStorage;
        return ps.setValue(key, value, { ...DEFAULT_POLICY, ...options });
    },
    get(key: string) {
        const ps = current.application.persistedStorage;
        return ps.getValue(key);
    },
    has(key: string) {
        const ps = current.application.persistedStorage;
        return ps.hasKey(key);
    },
    delete(key: string, options?: Partial<PersistentEntryOptions>) {
        const ps = current.application.persistedStorage;
        return ps.setValue(key, undefined, { ...DEFAULT_POLICY, ...options });
    },

    get shared() {
        const storage = current.hypervisor.sharedStorages.primary;
        current.hypervisor.sharedStorages.noteUse("default", current.application?.id);
        return create_api(storage);
    },

    async load_namespace(key: string = "default") {
        const storage = await current.hypervisor.sharedStorages.load(key);
        current.hypervisor.sharedStorages.noteUse(key, current.application?.id);
        // TODO Allow closing shared namespaces?
        return create_api(storage);
    }
}
