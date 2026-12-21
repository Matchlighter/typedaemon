
import { action, observable, runInAction } from "mobx";
import { TDAbstractEntity, TDAbstractEntityOptions } from "../general";

export const KEEP_ATTRS = Symbol("Keep Attrs")

/**
 * An entity whose state TypeDaemon holds: set `state` (and `state_attrs`) and HA follows. `T` is the state type,
 * `S` the commands HA can send (handled by `on_<command>` handlers), `O` the domain's options.
 */
export class EntityClass<T, S extends Record<string, any[]>, O = {}> extends TDAbstractEntity<T> {
    /**
     * @param id The entity's id; defaults to the property name when created with a decorator
     * @param options The domain's options
     */
    constructor(id: string, options?: TDAbstractEntityOptions & O & LegacyMqttOptions<O>) {
        const { options: lifted, moved } = liftLegacyMqttOptions(options);
        super(id, lifted);
        this.legacy_mqtt_options = moved;
    }

    /** The options the entity was created with (MQTT-only ones given at the top level moved under `mqtt`) */
    declare readonly options: Readonly<TDAbstractEntityOptions & O>;

    /** @internal MQTT-only options the app gave at the top level, moved under `mqtt` (warned about on registering) */
    readonly legacy_mqtt_options: readonly string[];

    @observable private accessor _state: T;

    /** The state published to HA. Observable; assigning it updates HA. Assigning a value `checkState` refuses throws */
    get state(): T { return this._state }
    set state(value: T) { this._state = this.checkState(value) }

    /** Extra attributes published to HA. Observable */
    @observable.struct accessor state_attrs: any = {};

    /**
     * `value` as a state: returns it (or a normalized copy, e.g. `HH:MM` as `HH:MM:SS`), or throws a `TypeError` if the
     * domain can't take it. Runs on every assignment to `state`, decorated values included. Override to check states;
     * `null` and `undefined` (unknown in HA) should pass.
     */
    protected checkState(value: T): T { return value }

    /**
     * Throw if the options can't be registered (a missing required option, a unit HA doesn't know). Runs on registering,
     * not in the constructor: auto-clean builds stand-in instances without options. Override and call
     * `super.validate_options()`.
     */
    protected validate_options(): void { }

    /** Whether the app set the `on_<service>` handler (e.g. to offer the service's feature only then) */
    protected hasHandler(service: keyof S & string): boolean {
        return typeof (this as any)[`on_${service}`] == "function";
    }

    /**
     * @internal Apply the value of the getter/accessor the entity is decorated onto (see `DecoratedValue`). Default:
     * the value is `state`. Domains whose decorated value carries more (e.g. a location's coordinates) override it with
     * the value's type. `any` here marks "not overridden" for `DecoratedValue`: `unknown` would be indistinguishable from
     * an override taking an all-optional object (`{ a?: number } | null | undefined`).
     */
    applyDecoratedValue(value: any): void { this.state = value }

    /** @internal */
    getState(): T { return this.state }
    /** @internal */
    getExtraAttributes() {
        return this.state_attrs;
    }

    // on<K extends keyof S>(event: K, handler: (...params: S[K]) => void) {

    // }

    /**
     * Run HA service `service` on the entity: call the app's `on_<service>` handler when set, otherwise apply the
     * domain's optimistic update (see `optimistic_updates()`) so HA reflects the change without the app's involvement.
     * Without either, the call is refused (`InvalidServiceCall`).
     * Transport-neutral: backends parse their payloads into `args` and call this.
     *
     * `service_validators()` checks `args` first; a refused call rejects without reaching the handler.
     *
     * The handler is called (or the update applied) synchronously; the returned promise resolves with the handler's
     * result, and rejects with the handler's (or validator's) error, sync or async.
     */
    async invoke<K extends keyof S & string>(service: K, args: S[K]): Promise<unknown> {
        this.service_validators()[service]?.apply(this, args);
        if (this.hasHandler(service)) {
            return await (this as any)[`on_${service}`].apply(this, args);
        }
        // Succeeding without doing anything would tell HA the command worked
        if (!this.applyOptimistic(service, args)) throw new InvalidServiceCall(`No on_${service} handler: the app doesn't handle '${service}' on entity '${this.uuid}'`);
    }

    /**
     * @internal Apply `service`'s optimistic update (see `optimistic_updates()`), whether or not a handler is set.
     * `false` if the service has none.
     */
    applyOptimistic<K extends keyof S & string>(service: K, args: S[K]): boolean {
        const optimistic = this.optimistic_updates()[service];
        if (!optimistic) return false;
        runInAction(() => optimistic.apply(this, args));
        return true;
    }

    /**
     * Per-service fallbacks `invoke` applies when the app hasn't set the service's `on_<service>` handler. Services
     * left out are refused without a handler. Override and extend `super.optimistic_updates()`.
     */
    protected optimistic_updates(): OptimisticUpdates<S> {
        return {};
    }

    /**
     * Per-service argument checks `invoke` runs before the handler or optimistic update; throw to refuse the call.
     * The error reaches whoever made it: the HA caller over the websocket, the app's log over MQTT. Checks that depend
     * on options (a preset mode must be one of `preset_modes`, a service needs its feature enabled) belong here, so
     * every encoding applies them. Override and extend `super.service_validators()`.
     */
    protected service_validators(): ServiceValidators<S> {
        return {};
    }

    /** Set `state` and `state_attrs` together. Pass `KEEP_ATTRS` (internal) to keep the attributes */
    @action
    setState(state: T, state_attrs?: any) {
        this.state = state;
        if (state_attrs != KEEP_ATTRS) {
            this.state_attrs = state_attrs || {};
        }
    }

    protected async _register_in_ha() {
        this.validate_options();
        await super._register_in_ha();
    }

    // #region MQTT encoding

    /**
     * Called with each MQTT command payload HA sends. Domains with `on_<service>` handlers parse the payload and pass it
     * to `invoke` instead. Assign your own to handle raw commands (the default logs the payload).
     * A returned promise's rejection is logged as the app's error.
     * @param key Which command topic it arrived on (see `command_keys()`); `"command"` for the primary `command_topic`.
     */
    handle_command(payload: any, key?: string): void | Promise<unknown> {
        // TODO
        console.log(payload)
    }

    protected discovery_data() {
        const dd = super.discovery_data();
        Object.assign(dd,
            discoveryPassOptions(this.options as EntityOptionsCommon, ["enabled_by_default", "entity_category", "icon"]),
            discoveryPassOptions((this.options as MqttEntityOptions<MqttOptionsCommonW>)?.mqtt, ["encoding", "qos", "optimistic", "retain"]),
        );
        return dd;
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties(): Record<string, any> {
        const o = this.options as EntityOptionsCommon;
        return {
            ...super.ha_properties(),
            ...definedProperties({
                icon: o?.icon,
                entity_category: o?.entity_category,
                entity_registry_enabled_default: o?.enabled_by_default,
            }),
        };
    }

    /**
     * Websocket encoding: the services HA may call on the entity, each decoding HA's service data into `invoke`'s args.
     * Services left out are refused. Override and extend `super.ws_services()`.
     */
    protected ws_services(): WsServiceDecoders<S> {
        return {};
    }

    /**
     * Websocket encoding: the services whose handler's result is the answer to HA (HA entity methods that return data,
     * e.g. a weather entity's forecasts), each turning the result into HA's JSON; throw to fail HA's call instead.
     * Other services answer nothing. Override and extend `super.ws_results()`.
     */
    protected ws_results(): WsResultEncoders<S> {
        return {};
    }

    protected async ws_handle_service(service: string, data: Record<string, any>): Promise<unknown> {
        const decode = (this.ws_services() as Record<string, (data: Record<string, any>) => any[]>)[service];
        if (!decode) return super.ws_handle_service(service, data);
        const result = await this.invoke(service as keyof S & string, decode.call(this, data));
        const encode = (this.ws_results() as Record<string, (result: unknown) => unknown>)[service];
        return encode?.call(this, result);
    }

    // #endregion
}

/** A constructor of an {@link EntityClass} */
export type EntityClassConstructor<E extends EntityClass<any, any, any>> = {
    new(id: string, options?: EntityClassOptions<E>): E
}

/**
 * What a getter/accessor decorated with the entity class's decorator returns: the class's state, unless it takes more
 * (see `EntityClass.applyDecoratedValue`)
 */
export type DecoratedValue<E extends EntityClass<any, any, any>> = Parameters<E["applyDecoratedValue"]>[0] extends infer V
    ? 0 extends (1 & V) ? EntityClassType<E> : V
    : never;

/** The services of an {@link EntityClass} */
export type EntityClassServices<T extends EntityClass<any, any, any>> = T extends EntityClass<any, infer S, any> ? S : never;

/** The state type of an {@link EntityClass} */
export type EntityClassType<T extends EntityClass<any, any>> = T extends EntityClass<infer S, any, any> ? S : never;
/** The options of an {@link EntityClass} (with, for one release, its `mqtt` options at the top level: see `LegacyMqttOptions`) */
export type EntityClassOptions<T extends EntityClass<any, any>> = T extends EntityClass<any, any, infer O> ? O & TDAbstractEntityOptions & LegacyMqttOptions<O> : never;

/** Copy the given (defined) options into discovery data verbatim */
export function discoveryPassOptions<O extends {}>(options: O | undefined, keys: (keyof O)[]) {
    const pass: any = {}
    for (let k of keys) {
        if (options?.[k] !== undefined) pass[k] = options[k];
    }
    return pass;
}

/**
 * `on_<service>` handler properties for a domain's Services map. Merge into the entity class so handler names always
 * match the services: `export interface TDFan extends CommandHandlers<FanServices> { }`. `R` is what handlers return.
 */
export type CommandHandlers<S extends Record<string, any[]>, R = void> = {
    [K in keyof S & string as `on_${K}`]?: (...args: S[K]) => R | Promise<R>;
}

/** Websocket decoders of the services `S`: HA's service data -> `invoke` args (see `EntityClass.ws_services()`) */
export type WsServiceDecoders<S extends Record<string, any[]>> = {
    [K in keyof S & string]?: (data: Record<string, any>) => S[K];
}

/** Websocket encoders of the results of services `S`: handler result -> HA's JSON (see `EntityClass.ws_results()`) */
export type WsResultEncoders<S extends Record<string, any[]>> = {
    [K in keyof S & string]?: (result: unknown) => unknown;
}

/** The given properties whose value isn't `undefined` */
export function definedProperties<P extends Record<string, any>>(props: P): Partial<P> {
    const defined: Partial<P> = {};
    for (const k in props) {
        if (props[k] !== undefined) defined[k] = props[k];
    }
    return defined;
}

/** Argument checks for the services `S`, keyed by service name (see `EntityClass.service_validators()`) */
export type ServiceValidators<S extends Record<string, any[]>> = {
    [K in keyof S & string]?: (...args: S[K]) => void;
}

/** A service call an entity refuses (see `EntityClass.service_validators()`) */
export class InvalidServiceCall extends Error {
    name = "InvalidServiceCall";
}

/** Refuse the call unless `enabled` (the option enabling the service's feature) */
export function requireFeature(enabled: unknown, feature: string) {
    if (!enabled) throw new InvalidServiceCall(`${feature} is not enabled for this entity`);
}

/** Refuse the call unless `value` is one of `allowed`; `what` names the list in the error */
export function requireOneOf<V>(value: V, allowed: readonly V[] | undefined, what: string) {
    if (!allowed?.includes(value)) throw new InvalidServiceCall(`'${value}' is not one of the ${what} (${allowed?.join(", ") ?? "none"})`);
}

/** Refuse the call unless `value` is within the (optional, inclusive) bounds; `what` names the value in the error */
export function requireInRange(value: number, what: string, min?: number, max?: number) {
    if (min == null && max == null) return;
    if (!(value >= (min ?? -Infinity) && value <= (max ?? Infinity))) {
        throw new InvalidServiceCall(`${what} must be in ${min ?? "-inf"}..${max ?? "inf"}, got ${value}`);
    }
}

/** Optimistic fallbacks for the services `S`, keyed by service name (see `EntityClass.optimistic_updates()`) */
export type OptimisticUpdates<S extends Record<string, any[]>> = {
    [K in keyof S & string]?: (...args: S[K]) => void;
}

/** Base for entities whose boolean state is published as HA's default `ON`/`OFF` payloads */
export class BooleanEntityClass<S extends Record<string, any[]>, O = {}> extends EntityClass<boolean, S, O> {
    protected _serializeState(state: boolean) {
        if (state === true) return "ON";
        if (state === false) return "OFF";
        return state;
    }
}

/**
 * Base for entities whose state is one of a fixed set of strings (`states`). Assigning another (a decorated value
 * included) throws a `TypeError`. `null` and `undefined` (unknown) pass.
 */
export abstract class EnumEntityClass<T extends string, S extends Record<string, any[]>, O = {}> extends EntityClass<T, S, O> {
    /** The states HA knows */
    protected abstract get states(): readonly T[];
    /** Names the state in errors (e.g. `activity`) */
    protected get stateNoun() { return "state" }

    /** Throws a `TypeError` for a state HA doesn't know */
    protected checkState(value: T): T {
        if (value != null && !this.states.includes(value)) {
            const domain = (this.constructor as { domain?: string }).domain;
            throw new TypeError(`'${value}' is not a valid ${domain} ${this.stateNoun} (one of ${this.states.join(", ")}; entity '${this.uuid}')`);
        }
        return super.checkState(value);
    }
}

/** Services of the `OPEN`/`CLOSE`/`STOP` command payloads of HA's MQTT cover and valve (HA's defaults; a valve's `STOP` is TypeDaemon's) */
export const OPEN_CLOSE_STOP_PAYLOADS = { OPEN: "open", CLOSE: "close", STOP: "stop" } as const;

/** The service of an `OPEN`/`CLOSE`/`STOP` command payload (see {@link OPEN_CLOSE_STOP_PAYLOADS}), if it is one */
export function openCloseStopService(payload: unknown) {
    return OPEN_CLOSE_STOP_PAYLOADS[payload as keyof typeof OPEN_CLOSE_STOP_PAYLOADS] as "open" | "close" | "stop" | undefined;
}

/** Services of entities HA turns on and off, without arguments */
export type OnOffServices = { turn_on: []; turn_off: [] };

/**
 * A {@link BooleanEntityClass} HA turns on and off: `turn_on`/`turn_off` (MQTT: `ON`/`OFF` on the command topic) set
 * `state` unless the app handles them.
 */
export class OnOffEntityClass<S extends OnOffServices, O = {}> extends BooleanEntityClass<S, O> {
    protected optimistic_updates(): OptimisticUpdates<S> {
        return {
            ...super.optimistic_updates(),
            turn_on: () => { this.state = true },
            turn_off: () => { this.state = false },
        };
    }

    protected ws_services(): WsServiceDecoders<S> {
        return {
            ...super.ws_services(),
            turn_on: () => [],
            turn_off: () => [],
        };
    }

    /** MQTT: `invoke` turn_on/turn_off for an `ON`/`OFF` command payload; ignores anything else */
    protected invokeOnOff(payload: unknown) {
        const on = parseOnOff(payload);
        if (on == null) return;
        return this.invoke(on ? "turn_on" : "turn_off", [] as S["turn_on"]);
    }
}

/** Round like Python's `round` (halves to even), as HA does when it scales values for MQTT */
export function pyRound(n: number): number {
    const r = Math.round(n);
    return Math.abs(n % 1) == 0.5 && r % 2 != 0 ? r - 1 : r;
}

/** Parse an `ON`/`OFF` (or custom) command payload; `undefined` for anything else */
export function parseOnOff(payload: unknown, on = "ON", off = "OFF"): boolean | undefined {
    if (payload == on) return true;
    if (payload == off) return false;
    return undefined;
}

/** Parse a numeric command payload; `undefined` if it isn't a number or falls outside the (optional) inclusive bounds */
export function parseNumberPayload(payload: unknown, min?: number, max?: number): number | undefined {
    const n = typeof payload == "number" ? payload : parseFloat(String(payload));
    if (isNaN(n)) return undefined;
    if ((min != null && n < min) || (max != null && n > max)) return undefined;
    return n;
}

/**
 * Normalise a command payload that may be a JSON object or a plain string. Returns the object, or the payload as a string.
 * Payloads that look like a JSON object but fail to parse return `undefined`: callers must ignore the command rather
 * than misinterpret it. (Subscriptions normally JSON-decode payloads already; this also covers raw strings.)
 */
export function parseJsonOrRaw(payload: unknown): Record<string, any> | string | undefined {
    if (payload == null) return undefined;
    if (typeof payload == "object" && !(payload instanceof Uint8Array)) return payload as Record<string, any>;
    const str = String(payload);
    if (!str.trim().startsWith("{")) return str;
    try {
        const parsed = JSON.parse(str);
        return parsed && typeof parsed == "object" ? parsed : undefined;
    } catch {
        return undefined;
    }
}

export function typedEntityClass<T, const S extends Record<string, any[]>>(domain: string): typeof EntityClass<T, S> {
    class SimpleEntity extends EntityClass<T, S> {
        static domain = domain;
    }
    return SimpleEntity
}

type HAIcon = string;
/** A Home Assistant template string */
export type HATemplate = `{{${string}}}`;

/** Options common to most domains, on both entity backends */
export interface EntityOptionsCommon {
    /** Flag which defines if the entity should be enabled when first added. */
    enabled_by_default?: boolean;

    /** The category of the entity. */
    entity_category?: string;

    /** Icon for the entity. */
    icon?: HAIcon;
}

/** MQTT discovery options common to most domains: under the entity's `mqtt` option */
export interface MqttOptionsCommon {
    /** The encoding of the payloads received and published messages. Set to "" to disable decoding of incoming payload. */
    encoding?: string;

    /** The maximum QoS level of the state topic. */
    qos?: 0 | 1 | 2;
}

/** MQTT discovery options common to domains that accept commands: under the entity's `mqtt` option */
export interface MqttOptionsCommonW extends MqttOptionsCommon {
    /**
     * HA's own optimistic mode (MQTT): HA shows a command's result without waiting for the state.
     * Default: true if no state topic defined, else false. Not TypeDaemon's optimistic updates (see the entities guide).
     */
    optimistic?: boolean;

    /** If the published message should have the retain flag on or not. */
    retain?: boolean;
}

/** The `mqtt` option of domains HA's MQTT integration has: discovery options the integration backend ignores */
export interface MqttEntityOptions<M = MqttOptionsCommon> {
    /** MQTT discovery options. The integration entity backend ignores them (and warns) */
    mqtt?: M;
}

/** @deprecated The MQTT options moved under `mqtt` (`MqttOptionsCommonW`); top-level ones still work for one release */
export type EntityOptionsCommonW = MqttOptionsCommonW;

/**
 * Deprecated, for one release: an entity's `mqtt` options given at the top level (`{ qos: 1 }` for `{ mqtt: { qos: 1 } }`).
 * They're moved under `mqtt` (where `mqtt` doesn't set them) with a warning.
 */
export type LegacyMqttOptions<O> = O extends { mqtt?: infer M } ? { [K in keyof NonNullable<M>]?: NonNullable<M>[K] } : {};

/** Options that only ever meant something to HA's MQTT discovery, when given at the top level (see `LegacyMqttOptions`) */
const LEGACY_MQTT_OPTION = (key: string) =>
    ["qos", "retain", "optimistic", "encoding", "expire_after", "off_delay"].includes(key) || key.endsWith("_template") || key.endsWith("_topic");

/** `options` with the top-level MQTT-only ones moved under `mqtt` (where it doesn't set them), and the keys moved */
export function liftLegacyMqttOptions<O extends {}>(options: O | undefined): { options: O | undefined, moved: string[] } {
    const moved = Object.keys(options ?? {}).filter(k => k != "mqtt" && options![k] !== undefined && LEGACY_MQTT_OPTION(k));
    if (!moved.length) return { options, moved };
    const rest: Record<string, any> = { ...options }, mqtt: Record<string, any> = { ...(options as any).mqtt };
    for (const k of moved) {
        if (mqtt[k] === undefined) mqtt[k] = rest[k];
        delete rest[k];
    }
    return { options: { ...rest, mqtt } as unknown as O, moved };
}
