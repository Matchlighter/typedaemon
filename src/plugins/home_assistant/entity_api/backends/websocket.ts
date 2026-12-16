import { comparer } from "mobx";

import type { LogLevel } from "../../../../hypervisor/logging";
import { logPluginClientMessage } from "../../../../hypervisor/logging";
import { handle_client_error } from "../../../base";
import { plgmobx } from "../../../mobx";
import type { HomeAssistantPlugin, SubCountingConnection } from "../../plugin";
import type { TDAbstractEntity } from "../general";
import type { EntityBackend, EntityBackendKind } from ".";

/** What the websocket backend needs from the HA plugin */
export interface WebsocketEntityTransport {
    connection(): Pick<SubCountingConnection, "subscribeMessage" | "addEventListener" | "removeEventListener" | "connected">;
    request(type: string, params: any): Promise<unknown>;
    log(level: LogLevel, ...args: any[]): void;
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
    /** Set by markAvailable/markUnavailable; sent with each (re-)registration */
    available: boolean;
}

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
 * HA forgets registrations with the connection, so after a reconnect each entity registers afresh with its current config.
 */
export class WebsocketEntityBackend implements EntityBackend {
    readonly kind = "websocket";

    constructor(readonly transport: WebsocketEntityTransport) { }

    static forPlugin(plugin: HomeAssistantPlugin) {
        return new WebsocketEntityBackend({
            connection: () => plugin._ha_api,
            request: (type, params) => plugin.request(type, params),
            log: (level, ...args) => logPluginClientMessage(plugin, level, ...args),
        });
    }

    private readonly registrations = new WeakMap<TDAbstractEntity<any>, Registration>();

    private ident(entity: TDAbstractEntity<any>) {
        return { unique_id: entity.uuid, domain: entity.domain };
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
        const reg: Registration = { live: true, available: true };
        this.registrations.set(entity, reg);

        const on_call = (event: ServiceCallEvent) => app.invoke(() => this.handleCall(entity, event));
        const subscribe = async () => {
            const unsubscribe = await conn.subscribeMessage(on_call, this.registerMessage(entity, reg), { resubscribe: false });
            if (!reg.live) {
                // Unlinked while subscribing
                await unsubscribe();
                return;
            }
            reg.unsubscribe = unsubscribe;
        };

        await subscribe();
        entity["_disposers"].append(async () => {
            reg.live = false;
            this.registrations.delete(entity);
            await reg.unsubscribe?.();
        });

        let dropped = false;
        const on_disconnected = () => { dropped = true };
        const on_ready = () => {
            if (!dropped) return;
            dropped = false;
            subscribe().catch(err => this.logError(entity, "re-registering", err));
        };
        conn.addEventListener("disconnected", on_disconnected);
        conn.addEventListener("ready", on_ready);
        entity["_disposers"].append(() => {
            conn.removeEventListener("disconnected", on_disconnected);
            conn.removeEventListener("ready", on_ready);
        });

        entity["_disposers"].append(plgmobx.reaction(app, () => entity["ha_properties"](), (props) => {
            // While disconnected, the re-registration carries the change
            if (!conn.connected) return;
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
        if (!this.transport.connection().connected) return;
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
        this.transport.log("error", `Error ${doing} entity '${entity.uuid}':`, err);
    }
}
