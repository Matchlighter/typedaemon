import { randomUUID } from "crypto";
import { comparer } from "mobx";

import type { LogLevel } from "../../../../hypervisor/logging";
import { logPluginClientMessage } from "../../../../hypervisor/logging";
import type { ApplicationInstance } from "../../../../hypervisor/application_instance";
import { HyperWrapper } from "../../../../hypervisor/managed_apps";
import { handle_client_error } from "../../../base";
import { plgmobx } from "../../../mobx";
import type { HomeAssistantPlugin, SubCountingConnection } from "../../plugin";
import { HA_PLUGIN_KEY_PREFIX } from "../../storage_keys";
import { backoffDelay } from "../../../../util";
import type { TDAbstractEntity } from "../general";
import type { EntityBackend, EntityBackendKind } from ".";

/** What the websocket backend needs from the HA plugin */
export interface WebsocketEntityTransport {
    connection(): Pick<SubCountingConnection, "subscribeMessage" | "addEventListener" | "removeEventListener" | "connected">;
    request(type: string, params: any): Promise<unknown>;
    log(level: LogLevel, ...args: any[]): void;
    /** The entity's app's owner key (see `appOwnerKey`), if any */
    ownerKey(entity: TDAbstractEntity<any>): string | undefined;
}

/**
 * The app's key for owning entities in HA through this plugin: random, kept in the app's storage, so the same in each
 * session. HA lets a connection presenting it manage (eg autoclean) what an earlier session registered, even while
 * HA hasn't yet noticed that session's connection died; other TypeDaemon apps and clients can't.
 */
export function appOwnerKey(plugin: HomeAssistantPlugin, app: Pick<ApplicationInstance, "persistedStorage">): string {
    const storageKey = `${HA_PLUGIN_KEY_PREFIX}${plugin[HyperWrapper].id}].owner_key`;
    let key: string | undefined = app.persistedStorage.getValue(storageKey);
    if (!key) {
        key = randomUUID();
        app.persistedStorage.setValue(storageKey, key, { min_time_to_disk: 0, max_time_to_disk: 0 });
    }
    return key;
}

/** A service call HA forwards on an entity's register subscription */
interface ServiceCallEvent {
    call_id: string;
    service: string;
    data: Record<string, any>;
}

/** Live state of one registered entity */
interface Registration {
    /** Closes the current register subscription */
    unsubscribe?: () => Promise<void>;
    /** False once unlinked/destroyed */
    live: boolean;
    /** Whether HA holds the current registration (false while disconnected and until re-registered) */
    registered: boolean;
    /** Set by markAvailable/markUnavailable; sent with each (re-)registration */
    available: boolean;
    /** Bumped on each disconnect: a registration started before it is stale */
    generation: number;
    /** The (re-)registration in flight */
    subscribing?: Promise<void>;
    /** Register again once the one in flight settles (a reconnect happened meanwhile) */
    again: boolean;
    /** Failed re-registrations in a row, and the pending retry */
    failures: number;
    retry?: ReturnType<typeof setTimeout>;
}

/**
 * HA's error for a `typedaemon/*` command, with what to do when it means the integration is missing (or older than
 * this TypeDaemon) or not set up; other errors as they are.
 */
export function explainIntegrationError(err: any): any {
    const hint = {
        unknown_command: "Home Assistant doesn't know the TypeDaemon integration's entity commands: install the integration (custom_components/typedaemon) on TypeDaemon's release and restart Home Assistant",
        not_loaded: "The TypeDaemon integration isn't set up: add it under Settings > Devices & Services in Home Assistant",
    }[err?.code as string];
    if (!hint) return err;
    return Object.assign(new Error(`${hint} (${err.message ?? err.code})`, { cause: err }), { code: err.code });
}

/** Delay before retrying a failed re-registration: doubles from 1 s up to a minute */
export const reregisterDelay = (failures: number) => backoffDelay(failures, 60_000);

/** Options of the MQTT encoding that mean nothing over the websocket */
const MQTT_ONLY_OPTIONS = ["qos", "retain", "optimistic", "encoding", "expire_after", "off_delay"];
const isMqttOnlyOption = (key: string) => MQTT_ONLY_OPTIONS.includes(key) || key.endsWith("_template") || key.endsWith("_topic");

/**
 * Creates entities through the TypeDaemon integration (`custom_components/typedaemon`) over HA's websocket.
 *
 * - `typedaemon/entity/register` (a subscription) creates the entity, or takes over an existing one, from its
 *   `ha_properties` (HA entity property names: `name`, `is_on`, ...). The entity is available while it's open.
 *   HA forwards service calls on it as `{call_id, service, data}` events; TD answers each with
 *   `typedaemon/action/response` (`error` is raised to the HA caller).
 *   Custom entities (`ws_custom_services()`) add `services`: the HA services forwarded by name, with HA's raw arguments.
 * - `typedaemon/entity/update` replaces the `ha_properties` snapshot and/or sets `available`.
 * - `typedaemon/entity/fire` fires a device trigger (domain `device_automation`, which is no entity: HA lists it on the
 *   device and runs the automations attached to it) or an event entity (`event_type`, `event_attributes?`).
 * - `typedaemon/tag/scan` reports a tag scan to HA's tag component (tags aren't entities, nothing is registered).
 * - `typedaemon/entity/remove` deletes the entity and its registry entry.
 * - `typedaemon/entity/release` moves the entity's registry entry to MQTT (switching the entity to the MQTT backend).
 *   Registering an entity whose MQTT entity is in HA's registry moves that entry to the integration.
 *
 * HA forgets registrations with the connection, so after a reconnect each entity registers afresh with its current config
 * (retried until it succeeds). Changes made while the entity isn't registered go with the registration.
 *
 * Only the registering connection may update/fire/remove/release what it registered, or one sending the same
 * `owner_key` (`appOwnerKey`): the app's next session, eg autocleaning before HA noticed the old connection died.
 */
export class WebsocketEntityBackend implements EntityBackend {
    readonly kind = "websocket";

    constructor(readonly transport: WebsocketEntityTransport) { }

    static forPlugin(plugin: HomeAssistantPlugin) {
        return new WebsocketEntityBackend({
            connection: () => plugin._ha_api,
            request: (type, params) => plugin.request(type, params),
            log: (level, ...args) => logPluginClientMessage(plugin, level, ...args),
            ownerKey: (entity) => appOwnerKey(plugin, entity["application"]),
        });
    }

    private readonly registrations = new WeakMap<TDAbstractEntity<any>, Registration>();

    /** Names the entity in `typedaemon/entity/*` commands, as owned by its app */
    private ident(entity: TDAbstractEntity<any>) {
        const owner_key = this.transport.ownerKey(entity);
        return { unique_id: entity.uuid, domain: entity.domain, ...(owner_key ? { owner_key } : {}) };
    }

    private registerMessage(entity: TDAbstractEntity<any>, reg: Registration) {
        const object_id = entity["options"]?.object_id;
        const services = entity["ws_custom_services"]();
        return {
            type: "typedaemon/entity/register",
            ...this.ident(entity),
            device: entity["device"],
            ...(object_id ? { default_entity_id: `${entity.domain}.${object_id}` } : {}),
            available: reg.available,
            ha_properties: entity["ha_properties"](),
            ...(services ? { services } : {}),
        };
    }

    async register(entity: TDAbstractEntity<any>) {
        this.warnMqttOnlyOptions(entity);

        const app = entity["application"];
        const conn = this.transport.connection();
        const reg: Registration = { live: true, registered: false, available: true, generation: 0, again: false, failures: 0 };
        this.registrations.set(entity, reg);
        entity["_disposers"].append(async () => {
            reg.live = false;
            clearTimeout(reg.retry);
            this.registrations.delete(entity);
            await reg.unsubscribe?.();
        });

        const on_call = (event: ServiceCallEvent) => app.invoke(() => this.handleCall(entity, event));
        const subscribe = async () => {
            const generation = reg.generation;
            const msg = this.registerMessage(entity, reg);
            const unsubscribe = await conn.subscribeMessage(on_call, msg, { resubscribe: false });
            if (!reg.live) {
                // Unlinked while subscribing
                await unsubscribe();
                return;
            }
            // Registered on a connection that has since dropped: HA forgot it, and the reconnect registers again
            if (generation != reg.generation) return;
            reg.unsubscribe = unsubscribe;
            reg.registered = true;
            // Changes made while registering
            const props = entity["ha_properties"]();
            if (!comparer.structural(props, msg.ha_properties)) this.pushState(entity, props);
            if (reg.available != msg.available) await this.update(entity, { available: reg.available }).catch(err => this.logError(entity, "updating availability of", err));
        };

        /** Re-register (after a reconnect), one at a time, retrying failures while connected */
        const reregister = () => {
            if (!reg.live || !conn.connected) return;
            if (reg.subscribing) {
                reg.again = true;
                return;
            }
            clearTimeout(reg.retry);
            reg.subscribing = subscribe().then(() => {
                reg.failures = 0;
            }, (err) => {
                reg.failures++;
                const delay = reregisterDelay(reg.failures);
                this.logError(entity, `re-registering (retrying in ${delay / 1000} s)`, err);
                reg.retry = setTimeout(reregister, delay);
            }).finally(() => {
                reg.subscribing = undefined;
                if (reg.again) {
                    reg.again = false;
                    reregister();
                }
            });
        };

        try {
            await subscribe();
        } catch (err) {
            reg.live = false;
            this.registrations.delete(entity);
            throw explainIntegrationError(err);
        }
        if (!reg.live) return;

        const on_disconnected = () => {
            reg.generation++;
            reg.registered = false;
            reg.unsubscribe = undefined; // HA dropped it with the connection
            clearTimeout(reg.retry);
            reg.failures = 0;
        };
        const on_ready = () => {
            if (!reg.registered) reregister();
        };
        conn.addEventListener("disconnected", on_disconnected);
        conn.addEventListener("ready", on_ready);
        entity["_disposers"].append(() => {
            conn.removeEventListener("disconnected", on_disconnected);
            conn.removeEventListener("ready", on_ready);
        });

        entity["_disposers"].append(plgmobx.reaction(app, () => entity["ha_properties"](), (props) => {
            // Until (re-)registered, the registration carries the change
            if (!reg.registered) return;
            this.pushState(entity, props);
        }, { equals: comparer.structural }));
    }

    /** Run a service call from HA and answer it; the handler's error goes to the HA caller (and the app's log) */
    private async handleCall(entity: TDAbstractEntity<any>, { call_id, service, data }: ServiceCallEvent) {
        let reply: { response: null } | { error: string };
        try {
            await entity["ws_handle_service"](service, data ?? {});
            reply = { response: null };
        } catch (ex) {
            handle_client_error(ex);
            reply = { error: String(ex?.message ?? ex) };
        }
        try {
            await this.transport.request("typedaemon/action/response", { call_id, ...reply });
        } catch (err) {
            this.logError(entity, `answering '${service}'`, err);
        }
    }

    async reconfigure(entity: TDAbstractEntity<any>) {
        await this.update(entity, { ha_properties: entity["ha_properties"]() });
    }

    pushState(entity: TDAbstractEntity<any>, snapshot: Record<string, any>) {
        this.update(entity, { ha_properties: snapshot }).catch(err => this.logError(entity, "updating", err));
    }

    async markAvailable(entity: TDAbstractEntity<any>) {
        await this.setAvailable(entity, true);
    }

    async markUnavailable(entity: TDAbstractEntity<any>) {
        await this.setAvailable(entity, false);
    }

    private async setAvailable(entity: TDAbstractEntity<any>, available: boolean) {
        const reg = this.registrations.get(entity);
        // Unregistered entities are unavailable anyway
        if (!reg || reg.available == available) return;
        reg.available = available;
        // Until (re-)registered, the registration carries it
        if (!reg.registered) return;
        await this.update(entity, { available }).catch(err => this.logError(entity, "updating availability of", err));
    }

    private async update(entity: TDAbstractEntity<any>, change: { ha_properties?: Record<string, any>, available?: boolean }) {
        await this.transport.request("typedaemon/entity/update", { ...this.ident(entity), ...change });
    }

    /** Fire a device trigger (`typedaemon/entity/fire`: HA runs the automations attached to it) or, with `event`, an event entity */
    fire(entity: TDAbstractEntity<any>, event?: { event_type: string, event_attributes?: Record<string, any> }) {
        this.transport.request("typedaemon/entity/fire", { ...this.ident(entity), ...event }).catch(err => this.logError(entity, "firing", err));
    }

    /** Report a scan of tag `tag_id` by the entity's device (`typedaemon/tag/scan`): HA fires `tag_scanned` */
    scanTag(entity: TDAbstractEntity<any>, tag_id: string) {
        this.transport.request("typedaemon/tag/scan", { tag_id, device: entity["device"] })
            .catch(err => this.logError(entity, `reporting scan '${tag_id}' of`, err));
    }

    /** Remove the entity and its registry entry from HA. Works for entities not registered since HA (or TD) started */
    async destroy(entity: TDAbstractEntity<any>) {
        await this.transport.request("typedaemon/entity/remove", this.ident(entity));
    }

    /** Switching to MQTT: move the registry entry to MQTT, whose discovery then takes it over (the integration adopts MQTT's by itself) */
    async handOver(entity: TDAbstractEntity<any>, to: EntityBackendKind) {
        if (to == "mqtt") await this.transport.request("typedaemon/entity/release", { ...this.ident(entity), to: "mqtt" });
    }

    private warnMqttOnlyOptions(entity: TDAbstractEntity<any>) {
        const options = entity["options"] ?? {};
        const ignored = Object.keys(options).filter(k => options[k] !== undefined && isMqttOnlyOption(k));
        if (ignored.length) {
            this.transport.log("warn", `Entity '${entity.uuid}' has MQTT-only options, ignored by the integration entity backend: ${ignored.join(", ")}`);
        }
    }

    private logError(entity: TDAbstractEntity<any>, doing: string, err: any) {
        this.transport.log("error", `Error ${doing} entity '${entity.uuid}':`, explainIntegrationError(err));
    }
}
