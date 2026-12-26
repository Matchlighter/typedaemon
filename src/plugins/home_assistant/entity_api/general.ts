
import { logPluginClientMessage } from "../../../hypervisor/logging";
import { setAutocleaner } from "./auto_cleaning";
import { TDEntity } from "./base";
import { type EntityDeviceOption, type TDDevice, resolveDevice } from "./device";
import { EntityBackend, EntityBackendKind, LEGACY_ENTITY_BACKEND } from "./backends";
import type { MqttEntityBackend } from "./backends/mqtt";
import type { WebsocketEntityBackend } from "./backends/websocket";
import { EntityStore } from "./store";

// Will need to give some thought to unique_ids.
//   Likely use `<application unique_id (configurable) || application id>_<unique_id (configurable) || lowercase(undercore(name))>`
//   Will want an escape hatch where no interpolation is performed (when user prefixes it with a `/` or some other character?)
const resolveUUID = (uuid: string, ent: TDAbstractEntity<any>) => {
    if (uuid && uuid.startsWith('/')) return uuid.substring(1);
    if (uuid && uuid.startsWith('uuid:')) return uuid.substring(5);
    return `td-${ent['application'].uuid}-${ent.entity_kind}-${uuid}`
}

/** Options common to the `ha.entity.*` entities */
export interface TDAbstractEntityOptions {
    /**
     * The HA device the entity belongs to: a device (`new ha.device(...)`), a plain description (sent as is), or the
     * app's built-in `"service"` (its service device, `ha.application_device`; the default) or `"device"` (a regular
     * device named `"<App Name> Default"`)
     */
    device?: EntityDeviceOption,
    /** Display name in HA. Default: the entity's id */
    name?: string,

    /**
     * Used instead of name for automatic generation of entity_id (`<domain>.<object_id>`).
     * Sent as both `default_entity_id` (HA 2026.x+, which ignores `object_id`) and `object_id` (older HA).
     * Only applies when HA first creates the entity.
     */
    object_id?: string;

    /** @internal */
    domain?: string;
}

/**
 * Base of the `ha.entity.*` entities. The app's entity store's backend (`EntityBackend`, picked by the HA plugin's
 * `entities` option) creates them in HA: MQTT discovery (needs an MQTT plugin) or the TypeDaemon integration
 * over HA's websocket (`ha_properties()`/`ws_handle_service()` encoding). The entity's unique id is `td-<app uuid>-<domain>-<id>`; an `id` starting with `/` or `uuid:` is used as is.
 */
abstract class TDAbstractEntity<T> extends TDEntity<T> {
    constructor(id: string, options?: TDAbstractEntityOptions) {
        super();

        this._uuid = id;

        this.options = options || {};

        this.name = options?.name;

        this.device = resolveDevice(options?.device);
    }

    protected readonly options?: Readonly<TDAbstractEntityOptions>;

    /** @internal */
    static _defaultAutocleaner() {
        // Entries persisted before entries recorded a backend: classes with a fixed backend already had it
        const backend_of = (state): EntityBackendKind => state.backend ?? (this as typeof TDAbstractEntity).backend ?? LEGACY_ENTITY_BACKEND;
        setAutocleaner(this, {
            key: `td_abstract_entity-${(this as any).entity_kind || (this as any).domain}`,
            make_entry: (entity) => {
                // command_keys may depend on options (unavailable at cleanup time), so persist them
                return { id: entity['_uuid'], domain: entity.domain, backend: entity['backend']?.kind, command_keys: entity.command_keys() }
            },
            destroy_entity: async (state, store: EntityStore) => {
                // @ts-ignore
                const tempEntity = new this(state.id, { domain: state.domain });
                tempEntity._bound_store = store;
                tempEntity._backend = store.backendFor(backend_of(state));
                if (state.command_keys) tempEntity.command_keys = () => state.command_keys;
                return await tempEntity._destroy();
            },
            backend_of,
        })
    }

    static {
        this._defaultAutocleaner();
    }

    private readonly _uuid: string;
    private _abs_uuid: string;
    get uuid() {
        this._abs_uuid ||= resolveUUID(this._uuid, this);
        return this._abs_uuid;
    }

    /** Compute and return the current state value */
    protected abstract getState(): T;

    /** Compute and return any additional attributes */
    protected getExtraAttributes(): any {
        return {}
    }

    /** Display name in HA, from the `name` option */
    readonly name: string;
    protected readonly device: TDDevice;

    /** The HA domain (`sensor`, `switch`, ...) */
    get domain() {
        return this.options?.domain || (this.constructor as any).domain;
    }

    /**
     * Identifies the entity implementation when several classes back the same HA domain (e.g. `infrared`'s
     * emitter and receiver). Namespaces the uuid and autoclean entries so they can't collide.
     * Set `static entity_kind` to override; defaults to `domain`.
     */
    get entity_kind(): string {
        return (this.constructor as any).entity_kind || this.domain;
    }

    /** Name shown in HA; falls back to the entity's id */
    protected get display_name() {
        return this.name || this._uuid; // TODO humanize(_uuid)?
    }

    /** Backend the class needs, if it only has that backend's encoding. The entity registers on it whatever the `entities` option says */
    static backend?: EntityBackendKind;

    /** Options of the class only the websocket backend carries: setting them on an MQTT entity logs a warning */
    static websocket_only_options?: readonly string[];

    /**
     * Websocket encoding: `ha_properties()` keys HA keeps when an update leaves them out (`null` clears them). The backend
     * leaves them out of updates while they're unchanged, so a large one (eg a camera's image) isn't re-sent on every change
     */
    static ws_retained_properties?: readonly string[];

    /** Set on entities rebuilt by autoclean and on registration: the backend that created the entity, which may not be the store's default */
    private _backend?: EntityBackend;

    /** The transport that creates this entity in HA (undefined until registered) */
    protected get backend(): EntityBackend {
        if (this._backend) return this._backend;
        const store = this._bound_store;
        const required = (this.constructor as typeof TDAbstractEntity).backend;
        return required ? store?.backendFor(required) : store?.backend;
    }

    /** Show the entity as available in HA (it is when registered) */
    async markAvailable() {
        await this.backend.markAvailable(this);
    }

    /** Show the entity as unavailable in HA */
    async markUnavailable() {
        await this.backend.markUnavailable(this);
    }

    /**
     * Completely remove the entity from HA
     * @internal
     */
    async _destroy() {
        await this.backend.destroy(this);
    }

    /**
     * Mark the entity as unavailable in HA and remove any listeners. Called automatically when the app shuts down.
     * @internal
     */
    async _unlink() {
        try {
            await this.markUnavailable();
        } catch (ex) {
            const plugin = this._bound_store?.plugin;
            if (plugin) logPluginClientMessage(plugin, "warn", `Couldn't mark entity '${this.uuid}' unavailable:`, ex);
        }
    }

    /** Send the entity's config to HA again (eg after changing options) */
    async reconfigure() {
        await this.backend.reconfigure(this);
    }

    /**
     * Whether the entity's config has gone (or is going) to HA, so changes to it need `reconfigure()`. Until then the
     * registration carries them: sent earlier (eg while the entity moves from another backend) they'd create it too soon
     */
    protected registered_in_ha = false;

    protected async _register_in_ha() {
        this.registered_in_ha = true;
        this._disposers.append(() => { this.registered_in_ha = false });
        await this.backend.register(this);
    }

    // #region MQTT encoding

    /**
     * Extra top-level fields to publish in the JSON state payload, for domains whose HA config reads several values
     * (e.g. cover position, climate target temperature). Point the HA option at the shared state topic with a template:
     * `{ position_topic: this.mqtt_state_topic, position_template: "{{ value_json.position }}" }`.
     * Keeps a single retained topic so updates stay atomic. `state` and `attrs` are reserved (throws if returned).
     * See `stateField()` for building the matching discovery options.
     */
    protected getStateFields(): Record<string, any> {
        return {}
    }

    /** The backend, which must be MQTT. For the MQTT encoding (topics, discovery, raw publishes) */
    protected get mqtt_backend(): MqttEntityBackend {
        const backend = this.backend;
        if (backend.kind != "mqtt") throw new Error(`${this.constructor.name} '${this.uuid}' needs the MQTT entity backend, not '${backend.kind}'`);
        return backend as MqttEntityBackend;
    }

    /**
     * Handle a payload received on one of the entity's command topics. A returned promise's rejection is logged as the
     * app's error.
     * @param key Which command topic it arrived on (see `command_keys()`); `"command"` for the primary `command_topic`.
     */
    handle_command(payload: any, key?: string): void | Promise<unknown> {
        // TODO Map services
        // TODO
    }

    /**
     * Names of the MQTT command topics this entity listens on. Each key `k` is advertised in discovery as `<k>_topic`
     * (matching HA's naming, e.g. `set_position` -> `set_position_topic`, `preset_mode_command` -> `preset_mode_command_topic`)
     * and received payloads are routed to `handle_command(payload, k)`.
     * `"command"` is the primary `command_topic` (kept at `<entity>/cmd` for back-compat). Override and extend `super.command_keys()`.
     */
    protected command_keys(): string[] {
        return ["command"];
    }

    /** MQTT topic for the given command key */
    protected command_topic_for(key: string) {
        return this.mqtt_backend.commandTopic(this.uuid, key);
    }

    protected get mqtt_topic() {
        return this.mqtt_backend.entityTopic(this.uuid);
    }

    /** MQTT topic the entity's state is published to */
    get mqtt_state_topic() {
        return this.mqtt_backend.stateTopic(this.uuid);
    }

    /** MQTT topic HA sends the entity's primary commands to */
    get mqtt_command_topic() {
        return this.mqtt_backend.commandTopic(this.uuid, "command");
    }

    /**
     * Discovery options pointing an HA `<topic>`/`<template>` option pair at a top-level field of the JSON state payload
     * (see `getStateFields()`). HA's option names vary per domain/field (`*_state_topic` + `*_state_template`,
     * `*_topic` + `*_template`, `*_state_topic` + `*_value_template`), so both are given explicitly.
     * @param template_value Template to use instead of `{{ value_json.<field> }}`
     */
    protected stateField(topic: string, template: string, field: string, template_value = `{{ value_json.${field} }}`): DiscoveryData {
        return { [topic]: this.mqtt_state_topic, [template]: template_value };
    }

    protected discovery_data(): DiscoveryData {
        const dd = {
            availability: this.mqtt_backend.availability(this.uuid),

            availability_mode: "all",

            name: this.display_name,
            unique_id: this.uuid,
            object_id: this.options?.object_id,
            default_entity_id: this.options?.object_id ? `${this.domain}.${this.options.object_id}` : undefined,

            state_topic: this.mqtt_state_topic,
            json_attributes_topic: this.mqtt_state_topic,
            value_template: "{{ value_json.state }}",
            json_attributes_template: "{{ value_json.attrs }}",

            command_topic: this.mqtt_command_topic,

            device: this.device._mqttConfig(),
        }
        for (const key of this.command_keys()) {
            dd[`${key}_topic`] = this.command_topic_for(key);
        }
        return dd;
    }

    protected _statePayload(): RawStatePayload<T> {
        const fields = this.getStateFields();
        for (const k of RESERVED_STATE_FIELDS) {
            if (k in fields) throw new Error(`${this.constructor.name}.getStateFields() returned reserved key "${k}"`);
        }
        return { ...fields, state: this.getState(), attrs: this.getExtraAttributes() };
    }

    protected _serializeState(state: T): any {
        return state;
    }

    /** Send a state payload to HA. MQTT domains override it to publish elsewhere or differently */
    protected _publishState(v: RawStatePayload<T>) {
        this.backend.pushState(this, v);
    }

    /** @internal The app's MQTT connection, for MQTT-encoded publishes */
    protected get mqttConn() {
        return this.mqtt_backend.connection;
    }

    /** MQTT topic `fire_in_ha` publishes to */
    protected get mqtt_fire_topic() {
        return this.mqtt_state_topic;
    }

    /**
     * Report something momentary to HA (an event, a trigger, a received signal), as the entity's domain encodes it:
     * over the integration `typedaemon/entity/fire` with `ws_data`; over MQTT `mqtt_payload`, published to
     * `mqtt_fire_topic`. Integration-only domains leave `mqtt_payload` out.
     */
    protected fire_in_ha(ws_data: Record<string, any> | undefined, mqtt_payload?: string, mqtt_opts?: { retain?: boolean }) {
        const backend = this.backend;
        if (backend.kind == "websocket") {
            (backend as WebsocketEntityBackend).fire(this, ws_data);
        } else {
            if (mqtt_payload === undefined) throw new Error(`${(this.constructor as any).domain} '${this.uuid}' can't be fired over MQTT`);
            this.mqttConn.publish(this.mqtt_fire_topic, mqtt_payload, mqtt_opts);
        }
    }

    // #endregion

    // #region Websocket (integration) encoding

    /**
     * Websocket encoding: the entity's config and state as HA entity properties (`name`, `is_on`, `device_class`, ...;
     * the names HA's `Entity` classes use), sent whole on every change. Override and extend `super.ha_properties()`.
     */
    protected ha_properties(): Record<string, any> {
        return {
            name: this.display_name,
            extra_state_attributes: this.getExtraAttributes() ?? {},
        };
    }

    /**
     * Websocket encoding: makes the entity a custom one when set (see `TDCustomEntity`). The integration then builds it
     * on HA's entity class for the domain, without TypeDaemon's encoding of the domain, and forwards these HA services
     * (entity method names without `async_`) with HA's raw arguments.
     */
    protected ws_custom_services(): string[] | undefined {
        return undefined;
    }

    /**
     * Websocket encoding: run HA service `service` (called with `data`) on the entity. Rejecting raises the error to the
     * HA caller. The resolved value (JSON) is the result of HA entity methods that return data (custom entities, e.g. a
     * calendar's `get_events`); HA ignores it for the rest. Entities without a websocket encoding support no services.
     */
    protected async ws_handle_service(service: string, data: Record<string, any>): Promise<unknown> {
        throw new Error(`${this.constructor.name} '${this.uuid}' does not support service '${service}'`);
    }

    // #endregion
}

const RESERVED_STATE_FIELDS = ["state", "attrs"] as const;

/** MQTT discovery config payload */
export type DiscoveryData = Record<string, any>;

/** Base discovery options a domain may need to drop (see `omitDiscoveryKeys`) */
type BaseDiscoveryKey = "state_topic" | "value_template" | "command_topic";

/** Remove base discovery options a domain's HA schema doesn't have (e.g. no primary state or command topic) */
export function omitDiscoveryKeys(dd: DiscoveryData, ...keys: BaseDiscoveryKey[]) {
    for (const k of keys) delete dd[k];
}

/** For domains (fan, humidifier, siren) whose HA schema reads the main state via `state_value_template` instead of `value_template` */
export function useStateValueTemplate(dd: DiscoveryData) {
    dd.state_value_template = dd.value_template;
    delete dd.value_template;
}

export type RawStatePayload<T> = {
    state: T;
    attrs: any;
    [k: string]: any;
}

export { TDAbstractEntity };
