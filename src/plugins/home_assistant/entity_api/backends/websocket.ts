import { randomUUID } from "crypto";
import { comparer } from "mobx";
import { ERR_CONNECTION_LOST } from "home-assistant-js-websocket";

import type { LogLevel } from "../../../../hypervisor/logging";
import { logPluginClientMessage } from "../../../../hypervisor/logging";
import { instanceKey } from "../../../../common/instance_key";
import { HyperWrapper } from "../../../../hypervisor/managed_apps";
import { handle_client_error } from "../../../base";
import { plgmobx } from "../../../mobx";
import type { HomeAssistantPlugin, SubCountingConnection } from "../../plugin";
import { backoffDelay } from "../../../../util";
import type { TDAbstractEntity } from "../general";
import { type EntityBackend, type EntityBackendKind, warnIgnoredOptions } from ".";

/** What the websocket backend needs from the HA plugin */
export interface WebsocketEntityTransport {
    connection(): Pick<SubCountingConnection, "subscribeMessage" | "addEventListener" | "removeEventListener" | "connected">;
    request(type: string, params: any): Promise<unknown>;
    log(level: LogLevel, ...args: any[]): void;
    /** The instance's owner key (see `pluginOwnerKey`), if any */
    ownerKey(): string | undefined;
    /** Called when HA has taken a registration: the integration works */
    onRegistered?(): void;
}

/**
 * This TypeDaemon instance's key for owning entities in HA through `plugin`: random, kept in the operations directory, so
 * the same in each session (and available when autocleaning a deleted app's entities). HA lets a connection presenting it
 * manage (eg autoclean) what an earlier session registered, even while HA hasn't yet noticed that session's connection
 * died; other clients can't.
 */
export function pluginOwnerKey(plugin: HomeAssistantPlugin): string {
    return instanceKey(plugin[HyperWrapper].hypervisor.operations_directory, `home_assistant-${plugin[HyperWrapper].id}`);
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
    /** Set when the first registration has to be retried; resolved once HA has the entity (see `whenCreated`) */
    created?: { promise: Promise<void>, resolve: () => void };
    retry?: ReturnType<typeof setTimeout>;
    /** The last re-registration was too large to send: retried on the next property change, not on a timer */
    too_large?: boolean;
    /** The `ha_properties` HA last took, while registered: retained properties unchanged since are left out of updates */
    sent?: Record<string, any>;
}

/**
 * HA's error for a `typedaemon/*` command, with what to do when it means the integration is missing (or older than
 * this TypeDaemon) or not set up; other errors as they are.
 */
export function explainIntegrationError(err: any): any {
    const hint = {
        unknown_command: "Home Assistant doesn't know the TypeDaemon integration's entity commands: install the integration (custom_components/typedaemon), or update it if TypeDaemon logged that it's too old, and restart Home Assistant",
        not_loaded: "The TypeDaemon integration isn't set up: add it under Settings > Devices & Services in Home Assistant",
    }[err?.code as string];
    if (!hint) return err;
    return Object.assign(new Error(`${hint} (${err.message ?? err.code})`, { cause: err }), { code: err.code });
}

/** Whether HA's error means the integration is missing, too old or not set up (perhaps because HA is still starting) */
const integrationMissing = (err: any) => err?.code === "unknown_command" || err?.code === "not_loaded";

/** Most bytes HA's websocket takes in one message (aiohttp's default `max_msg_size`): HA closes the connection on more */
export const HA_WS_MAX_MESSAGE_BYTES = 4 * 1024 * 1024;
/** Room left for what the websocket client adds to each message (its `id`) */
const MESSAGE_ID_ROOM = 64;

/** A message HA would drop the whole connection over: sending the same again won't help */
export class MessageTooLargeError extends Error { }

/** Throw instead of sending a message HA would drop the whole connection over (eg a camera's large image) */
function assertMessageFits(msg: object) {
    const bytes = Buffer.byteLength(JSON.stringify(msg));
    if (bytes > HA_WS_MAX_MESSAGE_BYTES - MESSAGE_ID_ROOM) {
        throw new MessageTooLargeError(`Message too large for Home Assistant's websocket (${bytes} bytes; it takes up to ${HA_WS_MAX_MESSAGE_BYTES / 1024 / 1024} MiB)`);
    }
}

/** Delay before retrying a failed re-registration: doubles from 1 s up to a minute */
export const reregisterDelay = (failures: number) => backoffDelay(failures);


/**
 * Creates entities through the TypeDaemon integration (`custom_components/typedaemon`) over HA's websocket.
 *
 * - `typedaemon/entity/register` (a subscription) creates the entity, or takes over an existing one, from its
 *   `ha_properties` (HA entity property names: `name`, `is_on`, ...). The entity is available while it's open.
 *   HA forwards service calls on it as `{call_id, service, data}` events; TD answers each with
 *   `typedaemon/action/response` (`error` is raised to the HA caller).
 *   Custom entities (`ws_custom_services()`) add `services`: the HA services forwarded by name, with HA's raw arguments.
 * - `typedaemon/entity/update` replaces the `ha_properties` snapshot and/or sets `available`. Retained properties
 *   (`ws_retained_properties`, eg a camera's image) are left out while unchanged, and HA keeps them.
 * - `typedaemon/entity/fire` fires a device trigger (domain `device_automation`, which is no entity: HA lists it on the
 *   device and runs the automations attached to it), an event entity (`event_type`, `event_attributes?`), an
 *   infrared receiver (`signal`) or a weather entity (`forecast_types?`).
 * - `typedaemon/tag/scan` reports a tag scan to HA's tag component (tags aren't entities, nothing is registered).
 * - `typedaemon/entity/remove` deletes the entity and its registry entry.
 * - `typedaemon/entity/release` moves the entity's registry entry to MQTT (switching the entity to the MQTT backend).
 *   Registering an entity whose MQTT entity is in HA's registry moves that entry to the integration.
 *
 * HA forgets registrations with the connection, so after a reconnect each entity registers afresh with its current config
 * (retried until it succeeds). The first registration is retried the same way while the integration is missing or the
 * connection drops (`whenCreated`), so an app may start before HA has loaded the integration. Changes made while the entity isn't registered go with the registration.
 *
 * HA closes the connection on a message over `HA_WS_MAX_MESSAGE_BYTES`, so a larger one fails instead of being sent. A
 * re-registration too large to send is tried again on the entity's next property change, not on a timer.
 *
 * Only the registering connection may update/fire/remove/release what it registered, or one sending the same
 * `owner_key` (`pluginOwnerKey`): the instance's next session, eg autocleaning before HA noticed the old connection died.
 */
export class WebsocketEntityBackend implements EntityBackend {
    readonly kind = "websocket";

    constructor(readonly transport: WebsocketEntityTransport) { }

    static forPlugin(plugin: HomeAssistantPlugin) {
        return new WebsocketEntityBackend({
            connection: () => plugin._ha_api,
            request: (type, params) => plugin.request(type, params),
            log: (level, ...args) => logPluginClientMessage(plugin, level, ...args),
            ownerKey: () => pluginOwnerKey(plugin),
            onRegistered: () => plugin.rememberIntegration(),
        });
    }

    private readonly registrations = new WeakMap<TDAbstractEntity<any>, Registration>();

    /** Names the entity in `typedaemon/entity/*` commands, with the instance's owner key */
    private ident(entity: TDAbstractEntity<any>) {
        const owner_key = this.transport.ownerKey();
        return { unique_id: entity.uuid, domain: entity.domain, ...(owner_key ? { owner_key } : {}) };
    }

    private registerMessage(entity: TDAbstractEntity<any>, reg: Registration) {
        const object_id = entity["options"]?.object_id;
        const services = entity["ws_custom_services"]();
        return {
            type: "typedaemon/entity/register",
            ...this.ident(entity),
            device: entity["device"]._wsConfig(),
            ...(object_id ? { default_entity_id: `${entity.domain}.${object_id}` } : {}),
            available: reg.available,
            ha_properties: entity["ha_properties"](),
            ...(services ? { services } : {}),
        };
    }

    async register(entity: TDAbstractEntity<any>) {
        warnIgnoredOptions(this.kind, entity, this.transport.log);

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
            assertMessageFits(msg);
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
            reg.sent = msg.ha_properties;
            this.missing_logged = undefined;
            this.transport.onRegistered?.();
            reg.created?.resolve();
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
            reg.too_large = false;
            reg.subscribing = subscribe().then(() => {
                reg.failures = 0;
            }, failed).finally(() => {
                reg.subscribing = undefined;
                if (reg.again) {
                    reg.again = false;
                    reregister();
                }
            });
        };
        const failed = (err: any) => {
            if (err instanceof MessageTooLargeError) {
                // The same payload would fail again: wait for it to change
                reg.too_large = true;
                this.logError(entity, "re-registering (again on its next change)", err);
                return;
            }
            reg.failures++;
            const delay = reregisterDelay(reg.failures);
            if (integrationMissing(err)) this.logMissing(err);
            else this.logError(entity, `${reg.created ? "registering" : "re-registering"} (retrying in ${delay / 1000} s)`, err);
            if (reg.live) reg.retry = setTimeout(reregister, delay);
        };

        try {
            await subscribe();
        } catch (err) {
            if (!integrationMissing(err) && err !== ERR_CONNECTION_LOST) {
                reg.live = false;
                this.registrations.delete(entity);
                throw err;
            }
            if (!reg.live) return;
            let resolve!: () => void;
            const promise = new Promise<void>(r => { resolve = r });
            reg.created = { promise, resolve };
            failed(err);
        }
        if (!reg.live) return;

        const on_disconnected = () => {
            reg.generation++;
            reg.registered = false;
            reg.sent = undefined;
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
            if (!reg.registered) {
                if (reg.too_large) reregister();
                return;
            }
            this.pushState(entity, props);
        }, { equals: comparer.structural }));
    }

    whenCreated(entity: TDAbstractEntity<any>) {
        const reg = this.registrations.get(entity);
        return reg?.registered ? undefined : reg?.created?.promise;
    }

    /** The missing-integration error last logged: one problem fails every entity's registration, on every retry */
    private missing_logged?: string;
    private logMissing(err: any) {
        const repeated = this.missing_logged === err.code;
        this.missing_logged = err.code;
        this.transport.log(repeated ? "debug" : "error", "Entities can't be registered yet, and are retried until they can (to use MQTT instead, set the Home Assistant plugin's `entities` option to \"mqtt\"):", explainIntegrationError(err));
    }

    /**
     * Run a service call from HA and answer it with the handler's result (as JSON: `Date`s become ISO 8601 strings); the
     * handler's error goes to the HA caller (and the app's log)
     */
    private async handleCall(entity: TDAbstractEntity<any>, { call_id, service, data }: ServiceCallEvent) {
        let reply: { response: unknown } | { error: string };
        try {
            const result = await entity["ws_handle_service"](service, data ?? {});
            // A result JSON can't carry, or too large to send, fails the call here rather than the response
            reply = { response: JSON.parse(JSON.stringify(result ?? null)) };
            assertMessageFits({ type: "typedaemon/action/response", call_id, ...reply });
        } catch (ex) {
            handle_client_error(ex);
            reply = { error: String(ex?.message ?? ex) };
        }
        try {
            await this.request("typedaemon/action/response", { call_id, ...reply });
        } catch (err) {
            this.logError(entity, `answering '${service}'`, err);
        }
    }

    async reconfigure(entity: TDAbstractEntity<any>) {
        // Until (re-)registered, the registration carries the change. Without one HA doesn't have the entity (refused, or unlinking)
        if (!this.registrations.get(entity)?.registered) return;
        await this.updateProperties(entity, entity["ha_properties"]());
    }

    pushState(entity: TDAbstractEntity<any>, snapshot: Record<string, any>) {
        this.updateProperties(entity, snapshot).catch(err => this.logError(entity, "updating", err));
    }

    /** Send `snapshot`, without the retained properties HA already has */
    private async updateProperties(entity: TDAbstractEntity<any>, snapshot: Record<string, any>) {
        const reg = this.registrations.get(entity);
        const sent = reg?.sent;
        const ha_properties = { ...snapshot };
        for (const key of (entity.constructor as typeof TDAbstractEntity).ws_retained_properties ?? []) {
            if (sent && key in sent && comparer.structural(sent[key], snapshot[key])) delete ha_properties[key];
        }
        await this.update(entity, { ha_properties });
        // Only once HA has it, so a failed update doesn't hide a retained property's change from the next
        if (reg?.registered) reg.sent = snapshot;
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
        await this.request("typedaemon/entity/update", { ...this.ident(entity), ...change });
    }

    /**
     * Fire a device trigger (`typedaemon/entity/fire`: HA runs the automations attached to it), or an entity with the
     * domain's `data`: an event entity's `{event_type, event_attributes?}`, an infrared receiver's `{signal}`, a weather
     * entity's `{forecast_types?}`
     */
    fire(entity: TDAbstractEntity<any>, data?: Record<string, any>) {
        this.request("typedaemon/entity/fire", { ...this.ident(entity), ...data }).catch(err => this.logError(entity, "firing", err));
    }

    /** Report a scan of tag `tag_id` by the entity's device (`typedaemon/tag/scan`): HA fires `tag_scanned` */
    scanTag(entity: TDAbstractEntity<any>, tag_id: string) {
        this.request("typedaemon/tag/scan", { tag_id, device: entity["device"]._wsConfig() })
            .catch(err => this.logError(entity, `reporting scan '${tag_id}' of`, err));
    }

    /** Remove the entity and its registry entry from HA. Works for entities not registered since HA (or TD) started */
    async destroy(entity: TDAbstractEntity<any>) {
        await this.request("typedaemon/entity/remove", this.ident(entity));
    }

    /** Switching to MQTT: move the registry entry to MQTT, whose discovery then takes it over (the integration adopts MQTT's by itself) */
    async handOver(entity: TDAbstractEntity<any>, to: EntityBackendKind) {
        if (to == "mqtt") await this.request("typedaemon/entity/release", { ...this.ident(entity), to: "mqtt" });
    }

    /** Send a one-shot `typedaemon/*` command */
    private async request(type: string, params: Record<string, any>) {
        assertMessageFits({ type, ...params });
        return await this.transport.request(type, params);
    }

    private logError(entity: TDAbstractEntity<any>, doing: string, err: any) {
        this.transport.log("error", `Error ${doing} entity '${entity.uuid}':`, explainIntegrationError(err));
    }
}
