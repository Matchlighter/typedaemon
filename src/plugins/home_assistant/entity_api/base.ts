
import { LifecycleHelper } from "../../../common/lifecycle_helper";
import { logPluginClientMessage } from "../../../hypervisor/logging";
import { EntityStore } from "./store";

/** A Home Assistant device that entities can belong to (MQTT discovery `device`) */
export class TDDevice {
    /** A link to the webpage that can manage the configuration of this device. Can be either an HTTP or HTTPS link. */
    configuration_url?: string;

    /** A list of connections of the device to the outside world as a list of tuples [connection_type, connection_identifier]. For example the MAC address of a network interface: "connections": [["mac", "02:5b:26:a8:dc:12"]]. */
    connections?: [string, string][];

    /** A list of IDs that uniquely identify the device. For example a serial number. */
    identifiers?: string | string[];

    /** The manufacturer of the device. */
    manufacturer?: string;

    /** The model of the device. */
    model?: string;

    /** The name of the device. */
    name?: string;

    /** The firmware version of the device. */
    sw_version?: string;
}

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
