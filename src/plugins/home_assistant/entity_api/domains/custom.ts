import { CommandHandlers, EntityClass, EntityOptionsCommon, MqttEntityOptions, MqttOptionsCommon, WsServiceDecoders } from "./base";

/**
 * Services of a custom entity over the websocket: HA's entity method names without `async_` (`turn_on`,
 * `volume_set`, `media_pause`, ...), each called with HA's arguments as one object (`{ volume_level: 0.4 }`), as JSON:
 * dates as ISO 8601 strings, HA's dataclasses (a to-do list's items) as objects. A handler of a method that returns
 * data (a calendar's `get_events`) returns it the same way.
 */
export type CustomEntityServices = Record<string, [data: Record<string, any>]>;

export interface CustomEntityOptions extends EntityOptionsCommon, MqttEntityOptions<MqttOptionsCommon> {
    /** The HA domain (`media_player`, `todo`, ...) */
    domain: string;
    /** MQTT encoding: merged into the generated MQTT discovery config */
    discovery_data?: Record<string, any> | ((entity: TDCustomEntity<any>) => Record<string, any>)
    /**
     * Websocket encoding: HA entity properties (the names HA's entity class for the domain uses: `state`,
     * `volume_level`, `supported_features`, ...), merged over the generated ones (`name`, `icon`, `extra_state_attributes`, ...).
     * A function is re-run when the observables it reads change (e.g. `state`). Values are JSON: enums as their values,
     * `supported_features` as a list of feature names (`["turn_on", "volume_set"]`) or a bitmask, dates as ISO 8601 strings
     * (or `Date`s), HA's dataclasses as objects (a to-do list's `todo_items`, a calendar's `event`).
     */
    ha_properties?: Record<string, any> | ((entity: TDCustomEntity<any>) => Record<string, any>)
    /**
     * Websocket encoding: the services the app handles, each with an `on_<service>(data)` handler (see
     * {@link CustomEntityServices}). HA's entity class handles the rest itself (e.g. `toggle` through `turn_on`/`turn_off`,
     * or by refusing).
     */
    services?: string[]
}

/**
 * Escape hatch for HA domains TypeDaemon has no class for, or what its class doesn't cover. Works with both entity backends:
 * - MQTT: give the discovery config (`discovery_data`); assign `handle_command` to receive raw command payloads.
 * - Integration (websocket): give `ha_properties` and `services`. The integration creates an entity of `domain` on
 *   HA's own entity class for it and forwards calls of the listed services to their `on_<service>(data)` handlers.
 *   Domains the integration can't create are refused with an error.
 */
export class TDCustomEntity<T> extends EntityClass<T, CustomEntityServices, CustomEntityOptions> {
    static { this._defaultAutocleaner(); }

    // #region MQTT encoding

    protected discovery_data() {
        const dd = super.discovery_data();

        let gdd = this.options.discovery_data;
        if (typeof gdd == 'function') gdd = gdd(this);
        Object.assign(dd, gdd)

        return dd;
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties(): Record<string, any> {
        let props = this.options.ha_properties;
        if (typeof props == 'function') props = props(this);
        return { ...super.ha_properties(), ...props };
    }

    protected ws_custom_services(): string[] {
        return this.options.services ?? [];
    }

    protected ws_services(): WsServiceDecoders<CustomEntityServices> {
        return Object.fromEntries(this.ws_custom_services().map(service => [service, (data: Record<string, any>) => [data]]));
    }

    protected async ws_handle_service(service: string, data: Record<string, any>): Promise<unknown> {
        if (!this.ws_custom_services().includes(service)) return super.ws_handle_service(service, data);
        if (!this[`on_${service}`]) throw new Error(`Custom entity '${this.uuid}' has no on_${service} handler`);
        // The handler's result is the HA method's (e.g. a calendar's events)
        return this.invoke(service, [data]);
    }

    // #endregion
}

export interface TDCustomEntity<T> extends CommandHandlers<CustomEntityServices, unknown> { }
