
import { CommandHandlers, EntityClass, EntityOptionsCommon, HATemplate, InvalidServiceCall, MqttEntityOptions, MqttOptionsCommonW, OptimisticUpdates, WsServiceDecoders, discoveryPassOptions } from "./base";

/** Options of the date/time domains (`date`, `time`, `datetime`) */
export interface TemporalOptions extends EntityOptionsCommon {
    /** MQTT discovery options. The integration entity backend ignores them (and warns) */
    mqtt?: MqttOptionsCommonW & {
        /** Defines a template to generate the payload to send to command_topic. */
        command_template?: HATemplate;
    };
}

/** Services of the date/time domains: HA sets the value */
export type TemporalServices<V> = {
    set_value: [value: V];
}

/**
 * Base of the date/time domains, whose value HA sets with `set_value`. `V` is the state type; subclasses convert it
 * to and from the ISO 8601 text both encodings carry (`formatValue`/`parseValue`). `on_set_value` is called when HA
 * sets it; without a handler the value is applied to `state`. A `null` state is unknown in HA.
 *
 * A value that isn't one (`"tomorrow"`, an invalid `Date`) throws a `TypeError` when assigned to `state` (a decorated
 * value included, see `checkState`); it never reaches HA, which would refuse it (integration) or show it as is (MQTT).
 */
export abstract class TemporalEntityClass<V, O extends TemporalOptions = TemporalOptions> extends EntityClass<V, TemporalServices<V>, O> {
    /** The value for HA's ISO 8601 text `iso`; `undefined` if it isn't one */
    protected abstract parseValue(iso: string): V | undefined;

    /** HA's ISO 8601 text for `value` (a value `coerceState` returned) */
    protected abstract formatValue(value: V): string;

    /**
     * `value` (not `null`) as a state; `undefined` if it isn't one. Defaults to `parseValue` for text, so text states
     * come out in HA's form
     */
    protected coerceState(value: unknown): V | undefined {
        return typeof value == "string" ? this.parseValue(value) : undefined;
    }

    /** `value` coerced (see `coerceState`), `null` and `undefined` as they are; throws a `TypeError` if it isn't one */
    protected checkState(value: V): V {
        if (value == null) return value;
        const coerced = this.coerceState(value);
        if (coerced === undefined) throw new TypeError(`'${value}' is not a valid ${(this.constructor as any).domain} state (entity '${this.uuid}')`);
        return super.checkState(coerced);
    }

    /** `state` (already checked) as HA's ISO 8601 text; `null` when unset */
    private isoState(state: V): string | null {
        return state == null ? null : this.formatValue(state);
    }

    protected optimistic_updates(): OptimisticUpdates<TemporalServices<V>> {
        return {
            ...super.optimistic_updates(),
            set_value: (value) => { this.state = value },
        };
    }

    // #region MQTT encoding

    protected discovery_data() {
        const dd = super.discovery_data();
        Object.assign(dd, discoveryPassOptions((this.options as TemporalOptions)?.mqtt, ["command_template"]));
        return dd;
    }

    /** Ignores payloads that aren't a value (a `command_template` may change them) */
    handle_command(payload: any) {
        if (payload == null) return;
        const value = this.parseValue(String(payload));
        if (value !== undefined) return this.invoke("set_value", [value]);
    }

    protected _serializeState(state: V): any {
        return this.isoState(state);
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties() {
        return {
            ...super.ha_properties(),
            native_value: this.isoState(this.getState()),
        };
    }

    protected ws_services(): WsServiceDecoders<TemporalServices<V>> {
        return {
            ...super.ws_services(),
            set_value: ({ value }) => {
                const parsed = typeof value == "string" ? this.parseValue(value) : undefined;
                if (parsed === undefined) throw new InvalidServiceCall(`'${value}' is not a valid ${(this.constructor as any).domain} value`);
                return [parsed];
            },
        };
    }

    // #endregion
}

/** `on_<service>` handlers, called for commands from HA */
export interface TemporalEntityClass<V, O extends TemporalOptions = TemporalOptions> extends CommandHandlers<TemporalServices<V>> { }
