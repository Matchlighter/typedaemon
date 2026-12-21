
import { LifecycleHelper } from "../../../common/lifecycle_helper";
import { logPluginClientMessage } from "../../../hypervisor/logging";
import { EntityStore } from "./store";

export { TDDevice } from "./device";
export type { TDDeviceInfo, TDDeviceOptions, DeviceEntryType, EntityDeviceOption } from "./device";

// uuid should be required when creating an Entity.

/** Base class of every entity TypeDaemon manages. Register one with `ha.registerEntity()` */
abstract class TDEntity<T> {
    protected _bound_store: EntityStore;
    /** @internal */
    protected get application() {
        return this._bound_store?.application;
    }

    // protected abstract _link(); // Connect to HA, ensure exists, bind data/events
    protected abstract _unlink(); // Unbind data/events, mark unavailable, remove from store
    protected abstract _destroy(); // _unlink() and remove from HA - the opposite of _link()

    /** Unique id of the entity */
    abstract get uuid(): string;

    /**
     * Completely disconnect this Entity from all events and from HA (but leave it as Unavailable in HA)
     */
    async unlink() {
        if (!this._bound_store) throw new Error("Not registered");
        logPluginClientMessage(this._bound_store.plugin, "debug", `Unlinking entity '${this.uuid}'`)

        await this._unlink();
        await this._disposers.cleanup();
    }

    // async relink() {
    //     if (!this._bound_store) throw new Error("Not registered");
    //     await this._link();
    // }

    protected _disposers = new LifecycleHelper();

    /**
     * Completely disconnect this Entity from all events and delete it from HA
     */
    async destroy() {
        if (!this._bound_store) throw new Error("Not registered");
        logPluginClientMessage(this._bound_store.plugin, "debug", `Destroying entity '${this.uuid}'`)

        await this._destroy();
        await this._disposers.cleanup();
    }

    /** This should NOT be called by any applications - it should only ever be called by TypeDaemon. Use `ha.registerEntity()`. */
    protected abstract _register_in_ha(): any
}

/** Options common to every entity */
export interface EntityOptions {
    /** Defaults to the decorated property's name */
    id?: string;
    /** Display name in HA */
    name?: string;

    [key: string]: any;
}

export function resolveEntityId(domain: string, options: { id?: string }, decContext?: DecoratorContext) {
    let entity_id: string = options.id || decContext?.name as string;
    if (!entity_id.includes('.')) entity_id = domain + '.' + entity_id;
    return entity_id;
}

export { TDEntity };
