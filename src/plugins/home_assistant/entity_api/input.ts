import { observable, runInAction } from "mobx";
import * as moment from "moment";

import type { HomeAssistantPlugin } from "../plugin";
import { client_call_safe } from "../../base";
import { plgmobx } from "../../mobx";
import { setAutocleaner } from "./auto_cleaning";
import { EntityOptions, TDEntity } from "./base";
import { EntityStore } from "./store";

/** Options shared by every `ha.input.*` helper */
export interface HelperOptions extends EntityOptions {
    /** Display name in HA. Defaults to the helper's id */
    name?: string;

    /**
     * By default (or `false`), TypeDaemon links the helper if it exists, or creates it, and then updates its settings to these options.
     * `true` only links an existing helper: it is never created or changed (a warning is logged if it is missing), and
     * it is not auto-cleaned.
     */
    existing?: boolean;
}

/**
 * Options of the `ha.input.*` helpers (`input_number`, `input_text`, ...). Other keys are passed to HA's helper settings.
 *
 * The helper's id is the decorated property's name, or `id`: the entity is `<domain>.<id>`. Helper ids are global in HA,
 * not per app: two apps using the same id share the helper.
 */
export interface InputOptions<T> extends HelperOptions {
    /**
     * HA's own `initial` setting: HA resets the helper to this value each time HA starts, so a value picked in HA is lost.
     * (Except `input_number`: HA only uses it when the helper is created.)
     *
     * To only give a new helper a starting value, leave this out and give the decorated accessor a default
     * (`accessor mode = "home"`): it is set once, when TypeDaemon creates the helper. `initial` wins if both are given.
     */
    initial?: T;

    /** @internal The value a helper starts at when TypeDaemon creates it, not stored in HA (the decorated accessor's default) */
    create_value?: T;

    icon?: string;

    /** Whether the state of the property should update immediately, or if it should wait for HA to confirm the updated value */
    optimistic?: boolean;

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
 * `input_datetime.set_datetime` data for a value: a `Date`, a moment or a number (seconds since the epoch) as
 * `timestamp`; `YYYY-MM-DD` as `date`; `HH:MM[:SS]` as `time`; any other string as `datetime`
 */
export function datetimeServiceData(value: unknown): Record<string, any> {
    if (value instanceof Date) return { timestamp: value.getTime() / 1000 };
    if (moment.isMoment(value)) return { timestamp: value.valueOf() / 1000 };
    if (typeof value == "number") return { timestamp: value };
    const s = String(value);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return { date: s };
    if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(s)) return { time: s };
    return { datetime: s };
}

/**
 * A Home Assistant helper (`input_number`, `input_text`, ...). `state` reads the helper's value; assigning it sets the value in HA.
 */
class InputEntity<T> extends TDEntity<T> {
    constructor(readonly id: string, readonly options: InputOptions<T>) {
        super();
    }

    /** @internal */
    static _defaultAutocleaner() {
        // The base class's key is `td_input-undefined` (no static domain): kept, entries saved by earlier versions use it
        setAutocleaner(this, {
            key: `td_input-${(this as any).domain}`,
            make_entry: (entity) => {
                return { id: entity.id, domain: entity.domain }
            },
            destroy_entity: async (state, store: EntityStore) => {
                // Entries saved before the id was recorded name no helper: nothing to remove
                if (!state.id) return;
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

        const [service, data] = this.serviceForValue(value);
        this.plugin.callService(service, { entity_id: this.uuid, ...data }).catch(ex => {
            this.application?.logMessage("error", `Couldn't set ${this.uuid} in HA:`, ex);
        });
    }

    /** @internal The HA service setting the helper to `value`, and its data (without `entity_id`) */
    protected serviceForValue(value: any): [string, Record<string, any>] {
        switch (this.domain) {
            case "input_select":
                return ["input_select.select_option", { option: value }];
            case "input_boolean":
                // HA has no input_boolean.set_value
                return [value === true || value == "on" ? "input_boolean.turn_on" : "input_boolean.turn_off", {}];
            case "input_datetime":
                return ["input_datetime.set_datetime", datetimeServiceData(value)];
            default:
                return [`${this.domain}.set_value`, { value }];
        }
    }

    /** @internal */
    protected get plugin() { return this._bound_store.plugin }

    protected _unlink() { }

    /** Delete the helper from HA (a helper linked with `existing: true` isn't TypeDaemon's to delete) */
    protected async _destroy() {
        if (this.options?.existing) {
            this.application?.logMessage("warn", `Not deleting ${this.uuid} from HA: it was linked with \`existing: true\``);
            return;
        }
        const pl = this.plugin;
        const domain = this.domain;
        const helper_id = this.uuid.split('.')[1];
        // Already deleted in HA: nothing to remove (HA would refuse the delete)
        const helpers = await pl.request<{ id: string }[]>(`${domain}/list`, {});
        if (!helpers.some(h => h.id == helper_id)) return;
        await pl.request(`${domain}/delete`, { [`${domain}_id`]: helper_id });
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

    /** @internal */
    protected async ensureExists(pl: HomeAssistantPlugin) {
        const entity_id = this.uuid;
        const domain = this.domain;
        const helper_id = entity_id.split('.')[1];

        // Ask the helper collection, not the state machine: HA keeps a `restored` state for a deleted helper, and the
        // state may not be loaded yet (eg mid-reconnect) for one that exists
        const helpers = await pl.request<{ id: string }[]>(`${domain}/list`, {});
        const exists = helpers.some(h => h.id == helper_id);

        const { existing: assertExisting, id: _id, domain: _domain, optimistic, create_value, ...options } = this.options;

        const toHA = (v: unknown) => v instanceof Date ? v.toISOString() : v instanceof RegExp ? v.source : v;
        const pass = Object.fromEntries(Object.entries(options).map(([k, v]) => [k, toHA(v)]));

        if (this.options.existing) {
            if (!exists) {
                this.application.logMessage("warn", `Expected entity ${entity_id} to exist in HA but it didn't`)
            }
        } else {
            if (!exists) {
                // HA Doesn't allow creation by both id and name, so we create it using the id as the name, then update it with the name

                // Create: {"type":"input_text/create","name":"test3","icon":"mdi:account","min":"5","max":"102","pattern":"\\d+","id":38}
                // The helper starts at `initial`. The update below replaces all the stored settings but not the value, so a
                // `create_value` isn't kept as `initial` (HA would reset the helper to it on each start)
                await pl.request(`${domain}/create`, {
                    ...pass,
                    initial: pass.initial ?? toHA(create_value),
                    name: helper_id,
                })
            }

            // Settings left out are cleared, including an `initial` stored by versions that sent the accessor's default as one
            // Update: {"type":"input_text/update","input_text_id":"test2","name":"test2","mode":"text","max":100,"min":0,"id":59}
            await pl.request(`${domain}/update`, {
                [`${domain}_id`]: helper_id,
                ...pass,
                // Required by HA
                name: pass.name ?? helper_id,
            })
        }
    }
}

/** Options of `ha.input.button` */
export interface ButtonOptions extends HelperOptions { }

/** A state of an `input_button` that records a press (its time): not `unknown` (never pressed) or `unavailable` */
const isPress = (state: unknown) => state != null && state != "unknown" && state != "unavailable";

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

        // A press is a new press time after none (`unknown`) or an earlier one. Not one: the state loading, HA restarting
        // (`unavailable`, then the restored press time)
        this._disposers.append(
            plgmobx.reaction(this.application, () => pl.state[this.uuid]?.state, (state, previous) => {
                if (isPress(state) && state != previous && (previous == "unknown" || isPress(previous))) {
                    this.on_pressed();
                }
            }, { fireImmediately: false })
        );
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
