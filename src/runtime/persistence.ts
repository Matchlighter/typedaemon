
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
 * Accessor decorator (`@persistence.property accessor x = 0`): the value is saved to disk when set and restored
 * when the app starts. The property is also MobX-observable.
 *
 * Options: `id` is the storage key (default `@persistent-<property name>`); the rest are {@link PersistentEntryOptions}.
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
        /** Store `value` (JSON-serializable) under `key` */
        set(key: string, value: any, options?: Partial<PersistentEntryOptions>) {
            return storage.setValue(key, value, { ...DEFAULT_POLICY, ...options });
        },
        /** The value stored under `key`, or `undefined` */
        get(key: string) {
            return storage.getValue(key);
        },
        /** Remove `key` */
        delete(key: string, options?: Partial<PersistentEntryOptions>) {
            return storage.setValue(key, undefined, { ...DEFAULT_POLICY, ...options });
        },
    }
}

/**
 * Key/value storage that survives restarts. Values must be JSON-serializable.
 *
 * The top-level methods use the calling app's own store, in its operating directory. `shared` and
 * `load_namespace()` are stores shared by all apps.
 */
export const persistence = {
    /**
     * Accessor decorator (`@persistence.property accessor x = 0`): the value is saved to disk when set and restored
     * when the app starts. The property is also MobX-observable.
     *
     * Options: `id` is the storage key (default `@persistent-<property name>`); the rest are {@link PersistentEntryOptions}.
     */
    property: persistent,

    /** Store `value` under `key` in the app's store */
    set(key: string, value: any, options?: Partial<PersistentEntryOptions>) {
        const ps = current.application.persistedStorage;
        return ps.setValue(key, value, { ...DEFAULT_POLICY, ...options });
    },
    /** The value stored under `key` in the app's store, or `undefined` */
    get(key: string) {
        const ps = current.application.persistedStorage;
        return ps.getValue(key);
    },
    /** Whether the app's store has `key` */
    has(key: string) {
        const ps = current.application.persistedStorage;
        return ps.hasKey(key);
    },
    /** Remove `key` from the app's store */
    delete(key: string, options?: Partial<PersistentEntryOptions>) {
        const ps = current.application.persistedStorage;
        return ps.setValue(key, undefined, { ...DEFAULT_POLICY, ...options });
    },

    /** The store shared by all apps (namespace `default`) */
    get shared() {
        const storage = current.hypervisor.sharedStorages.primary;
        current.hypervisor.sharedStorages.noteUse("default", current.application?.id);
        return create_api(storage);
    },

    /** Load a named store shared by all apps. Each namespace is its own file */
    async load_namespace(key: string = "default") {
        const storage = await current.hypervisor.sharedStorages.load(key);
        current.hypervisor.sharedStorages.noteUse(key, current.application?.id);
        // TODO Allow closing shared namespaces?
        return create_api(storage);
    }
}
