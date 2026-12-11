import { observable, runInAction } from "mobx";
import * as moment from "moment";

import type { HomeAssistantPlugin } from "../plugin";
import { client_call_safe } from "../../base";
import { plgmobx } from "../../mobx";
import { setAutocleaner } from "./auto_cleaning";
import { EntityOptions, TDEntity } from "./base";
import { EntityStore } from "./store";

/**
 * Options of the `ha.input.*` helpers (`input_number`, `input_text`, ...). Other keys are passed to HA's helper settings.
 *
 * The helper's id is the decorated property's name, or `id`: the entity is `<domain>.<id>`. Helper ids are global in HA,
 * not per app: two apps using the same id share the helper.
 */
export interface InputOptions<T> extends EntityOptions {
    /** Initial value when HA creates the helper */
    initial?: T;

    icon?: string;

    /** Whether the state of the property should update immediately, or if it should wait for HA to confirm the updated value */
    optimistic?: boolean;

    /**
     * By default (or `false`), TypeDaemon links the helper if it exists, or creates it, and then updates its settings to these options.
     * `true` only links an existing helper: it is never created or changed (a warning is logged if it is missing), and
     * it is not auto-cleaned.
     */
    existing?: boolean;

    /** @internal */
    domain?: string;
}

/** Options of `ha.input.number` */
export interface NumberInputOptions extends InputOptions<number> {
    /** Minimum value */
    min: number;
    /** Maximum value */
    max: number;
    /** Step between values */
    step?: number;
    /** How HA shows it */
    mode?: 'slider' | 'box';
}

/** The state of an `input_boolean` (assigning `true`/`false` also works) */
export type HassBoolean = "on" | "off";

/**
 * A Home Assistant helper (`input_number`, `input_text`, ...). `state` reads the helper's value; assigning it sets the value in HA.
 */
class InputEntity<T> extends TDEntity<T> {
    constructor(readonly id: string, readonly options: InputOptions<T>) {
        super();
    }

    /** @internal */
    static _defaultAutocleaner() {
        setAutocleaner(this, {
            key: `td_input-${(this as any).domain}`,
            make_entry: (entity) => {
                return { id: entity['_uuid'], domain: entity.domain }
            },
            destroy_entity: async (state, store: EntityStore) => {
                const tempEntity = new this(state.id, { domain: state.domain });
                tempEntity._bound_store = store;
                return await tempEntity._destroy();
            },
        })
    }

    static { this._defaultAutocleaner(); }

    /** The entity id: `<domain>.<id>` */
    get uuid() {
        return `${this.domain}.${this.id}`
    }

    /** The helper domain (`input_number`, ...) */
    get domain() {
        return this.options?.domain || (this.constructor as any).domain;
    }

    @observable
    private accessor _state: T;

    // NB If we decide to remove optimistic, we could just forward gets to plugin.state[]

    /** The helper's value in HA. Observable. Assigning it sets the value in HA (and here at once if `optimistic`) */
    get state() {
        return this._state;
    }

    set state(value) {
        if (this.options.optimistic) {
            this._state = value;
        }

        let service: string;
        const service_params: any = {
            entity_id: this.uuid,
        };

        if (this.domain == "input_datetime" && value instanceof Date) {
            value = value.toISOString() as any;
        }
        if (this.domain == "input_datetime" && moment.isMoment(value)) {
            value = value.toISOString() as any;
        }
        if (this.domain == "input_boolean" && typeof value == "boolean") {
            value = value ? "on" : "off" as any;
        }

        if (this.domain == "input_select") {
            service = "input_select.select_option";
            service_params["option"] = value;
        } else {
            service = `${this.domain}.set_value`;
            service_params["value"] = value;
        }

        // Set: {"type":"call_service","domain":"input_number","service":"set_value","service_data":{"value":50,"entity_id":"input_number.test"},"id":69}
        this.plugin.callService(service, service_params).catch(console.error)
    }

    protected get plugin() { return this._bound_store.plugin }

    protected _unlink() { }

    protected _destroy() {
        // TODO
        throw new Error("Method not implemented.");
    }

    protected async _register_in_ha() {
        const pl = this.plugin;

        await this.ensureExists(pl);

        // Read and Listen from HA
        this._disposers.append(
            plgmobx.autorun(this.application, () => {
                const value = pl.state[this.uuid]?.state;
                client_call_safe(() => {
                    runInAction(() => {
                        this._state = value as any;
                    })
                })
            })
        );
    }

    protected async ensureExists(pl: HomeAssistantPlugin) {
        const entity_id = this.uuid;
        const domain = this.domain;
        const helper_id = entity_id.split('.')[1];

        // Ask the helper collection, not the state machine: HA keeps a `restored` state for a deleted helper, and the
        // state may not be loaded yet (eg mid-reconnect) for one that exists
        const helpers = await pl.request<{ id: string }[]>(`${domain}/list`, {});
        const exists = helpers.some(h => h.id == helper_id);

        const { existing: assertExisting, id: _id, domain: _domain, optimistic, ...pass } = this.options;

        for (let [k, v] of Object.entries(pass as any)) {
            if (v instanceof Date) pass[k as any] = v.toISOString();
            if (v instanceof RegExp) pass[k as any] = v.source;
        }

        if (this.options.existing) {
            if (!exists) {
                this.application.logMessage("warn", `Expected entity ${entity_id} to exist in HA but it didn't`)
            }
        } else {
            if (!exists) {
                // HA Doesn't allow creation by both id and name, so we create it using the id as the name, then update it with the name

                // Create: {"type":"input_text/create","name":"test3","icon":"mdi:account","min":"5","max":"102","pattern":"\\d+","id":38}
                await pl.request(`${domain}/create`, {
                    ...pass,
                    name: helper_id,
                })
            }

            // Update: {"type":"input_text/update","input_text_id":"test2","name":"test2","mode":"text","max":100,"min":0,"id":59}
            await pl.request(`${domain}/update`, {
                [`${domain}_id`]: helper_id,
                ...pass,
            })
        }
    }
}

/** Options of `ha.input.button` */
export interface ButtonOptions extends EntityOptions {
    /**
     * By default (or `false`), TypeDaemon links the helper if it exists, or creates it, and then updates its settings to these options.
     * `true` only links an existing helper: it is never created or changed (a warning is logged if it is missing), and
     * it is not auto-cleaned.
     */
    existing?: boolean;
}

/** An `input_button` helper. `on_pressed` is called when it is pressed */
class InputButton extends InputEntity<never> {
    static domain = "input_button";

    static { this._defaultAutocleaner(); }

    constructor(id: string, options: ButtonOptions) {
        super(id, options);
    }

    /** Called when the button is pressed in HA. The decorator form sets it */
    on_pressed() { }

    protected async _register_in_ha() {
        const pl = this.plugin;

        await this.ensureExists(pl);

        // Listen to HA entity
        plgmobx.reaction(this.application, () => pl.state[this.uuid]?.state, (state) => {
            this.on_pressed();
        }, { fireImmediately: false })
    }
}

/** Options of `ha.input.select` */
export interface SelectOptions<T extends string> extends EntityOptions {
    /** The choices */
    options: T[]
}

/** An `input_select` helper */
class InputSelect<const T extends string> extends InputEntity<T> {
    static domain = "input_select";

    static { this._defaultAutocleaner(); }

    constructor(id: string, options: SelectOptions<T>) {
        super(id, options);
    }
}

export { InputButton, InputEntity, InputSelect };

