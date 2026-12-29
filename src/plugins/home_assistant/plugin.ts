import * as path from "path";
import { SimpleStore, isThenable } from "../../common/util";
import { ENTITY_STATE_KEY_PREFIX } from "./storage_keys";

import {
    Connection,
    ERR_CANNOT_CONNECT,
    ERR_CONNECTION_LOST,
    ERR_HASS_HOST_REQUIRED,
    ERR_INVALID_AUTH,
    ERR_INVALID_HTTPS_TO_HTTP,
    MessageBase,
    createConnection as _createConnection,
    callService,
    getConfig,
    subscribeServices,
    type HassServices,
    createLongLivedTokenAuth
} from 'home-assistant-js-websocket';
import * as ws from "ws";
import objectHash from 'object-hash';

import { HAMobXStore } from 'ha-mobx-store';
import { comparer, computed, reaction, toJS, when, type IComputedValue } from 'mobx';
import { TypedEmitter } from 'tiny-typed-emitter';

import type { ApplicationInstance } from '../../hypervisor/application_instance';
import type { PersistentStorage } from '../../hypervisor/persistent_storage';
import { logPluginClientMessage } from '../../hypervisor/logging';
import { HyperWrapper } from '../../hypervisor/managed_apps';
import { sharedListener } from '../../common/shared_listener';
import { ResumablePromise } from "../../runtime/resumable";
import { CancellableResumablePromise, SerializeContext } from '../../runtime/resumable/resumable_promise';
import { defineReferenceType } from '../../runtime/resumable/references';
import { current } from '../../hypervisor/current';
import { startHeartbeat } from './heartbeat';
import { internal_sleep } from '../../util';
import { Plugin, get_plugin, handle_client_error, type PluginConnectionState } from '../base';
import { MqttPlugin } from '../mqtt/plugin';
import { HomeAssistantApi, homeAssistantApi } from './api';
import { syncEntityTypes, type EntityTypesConfig, type HassServiceName, type ActionCallArgs, type StringLike } from './entity_ids';
import { autoCleanEntitiesKey, destroyUnlinkedEntity } from './entity_api/auto_cleaning';
import { pickHaBaseUrl } from './base_url';
import { checkIntegration, describeIntegrationStatus, integrationStatusRow, sameIntegrationStatus, type IntegrationStatus } from './integration_compat';
import { partialHaConnection, resolveHaConnection } from './connection';
import { entityIdsByUniqueId, listEntityRows, type AppEntityInfo, type EntityStateInfo } from './entity_api/inspect';
import { EntityStore, systemEntitiesMode, type SystemEntitiesMode } from './entity_api/store';
import { type EntitiesOption, type EntityBackendKind, backendKindForOption } from './entity_api/backends';

// @ts-ignore
global.WebSocket ||= ws.WebSocket

const HA_WS_ERRORS = {
    [ERR_CANNOT_CONNECT]: "ERR_CANNOT_CONNECT",
    [ERR_CONNECTION_LOST]: "ERR_CONNECTION_LOST",
    [ERR_HASS_HOST_REQUIRED]: "ERR_HASS_HOST_REQUIRED",
    [ERR_INVALID_AUTH]: "ERR_INVALID_AUTH",
    [ERR_INVALID_HTTPS_TO_HTTP]: "ERR_INVALID_HTTPS_TO_HTTP",
}

interface CountedSubscription {
    message: MessageBase;
    callbacks: Set<(...args: any[]) => void>;
    unsubscribe: () => any;
}
/**
 * The wrapper callbacks `SubCountingConnection` registers with the library. On reconnect the library re-issues
 * `this.subscribeMessage(wrapper, msg)` itself; those calls must reach the library untouched (not be counted).
 */
const COUNTER_WRAPPERS = new WeakSet<Function>();

export class SubCountingConnection extends Connection {
    private subscription_counts: Record<string, CountedSubscription> = {};

    private async createCounterSubscription(counter: CountedSubscription) {
        const wrapper = (...args: any[]) => {
            for (let h of counter.callbacks) {
                try {
                    const result = h(...args) as unknown;
                    if (isThenable(result)) {
                        Promise.resolve(result).catch(handle_client_error);
                    }
                } catch (ex) {
                    handle_client_error(ex);
                }
            }
        };
        COUNTER_WRAPPERS.add(wrapper);
        const unsubscribe = await super.subscribeMessage(wrapper, counter.message, { resubscribe: true });

        counter.unsubscribe = unsubscribe;
    }

    async subscribeMessage<Result>(callback: (result: Result) => void, subscribeMessage: MessageBase, options?: { resubscribe?: boolean; }): Promise<() => Promise<void>> {
        // The library's own resubscribe-after-reconnect: pass through (it restores the server-side subscription)
        if (COUNTER_WRAPPERS.has(callback)) return super.subscribeMessage(callback, subscribeMessage, options);

        const hash_key = objectHash(subscribeMessage);

        // TODO Support resubscribe: false? Use case?

        let counter = this.subscription_counts[hash_key];
        if (!counter) {
            counter = this.subscription_counts[hash_key] = {
                message: { ...subscribeMessage },
                callbacks: new Set(),
                unsubscribe: null,
            }

            logPluginClientMessage(this, "debug", "New HA Subscription:", subscribeMessage);

            await this.createCounterSubscription(counter);
        }

        counter.callbacks.add(callback);

        return async () => {
            counter.callbacks.delete(callback);
            if (counter.callbacks.size == 0) {
                logPluginClientMessage(this, "debug", "Closing HA Subscription:", subscribeMessage);
                delete this.subscription_counts[hash_key];
                await counter.unsubscribe();
            }
        }
    }
}
const createConnection: typeof _createConnection = async (...args) => {
    const conn = await _createConnection(...args) as any as SubCountingConnection;
    Object.setPrototypeOf(conn, SubCountingConnection.prototype);
    conn['subscription_counts'] = {};
    return conn;
}

/** Config of a `home_assistant` plugin */
export interface HomeAssistantPluginConfig {
    /** Selects the Home Assistant plugin */
    type: "home_assistant";
    /** Home Assistant's URL, eg `http://homeassistant.local:8123`. Optional under the Supervisor (add-on), which provides it */
    url?: string;
    /** A long-lived access token. Optional under the Supervisor (add-on), which provides one */
    access_token?: string;
    /** Id of the MQTT plugin used for HA MQTT discovery (`ha.mqtt`). Default `mqtt` */
    mqtt_plugin?: string;

    /**
     * How `ha.entity.*` entities are created in HA.
     * - `mqtt`: MQTT discovery, through the MQTT plugin (`mqtt_plugin`)
     * - `integration`: through the TypeDaemon integration (`custom_components/typedaemon`) over HA's websocket. Entities
     *   are unavailable while TypeDaemon is disconnected. MQTT-only entity options (`qos`, `retain`, `optimistic`,
     *   `encoding`, `expire_after`, `off_delay`, `*_template`, `*_topic`) are ignored, with a warning.
     *
     * Left out: `integration` once the TypeDaemon integration has been seen set up in HA (in a version this TypeDaemon can
     * use), and from then on, even while HA hasn't loaded it. Until then `mqtt`, if that is set up. Picked once per
     * TypeDaemon start.
     *
     * Switching keeps each entity's `entity_id` and customizations. The integration doesn't need updating with every
     * TypeDaemon release: TypeDaemon checks its protocol version on connect and warns when either side needs updating.
     *
     * MQTT is only required when an app uses an MQTT entity.
     * See https://matchlighter.github.io/typedaemon/guides/entities#entity-backends
     */
    entities?: EntitiesOption;

    /**
     * Generate types of the entity IDs in Home Assistant (`HassEntityIds`, `HassSensorIds`, ...), its areas, floors and
     * labels (`HassAreaRef`, ...) and its services (typing `callAction`), via ha-typegen. Enabled (for all entities and
     * services) by default; set to `false` to disable.
     */
    entity_types?: EntityTypesConfig | false;
}

/** Max time `initialize()` waits for the store's first sync */
const FIRST_SYNC_TIMEOUT = 30_000;

/** An app's settings for a Home Assistant plugin: `plugins: { <plugin id>: { ... } }` in the app's config entry */
export interface HomeAssistantAppConfig {
    /**
     * The diagnostic "Running" binary sensor on the app's device, which keeps the device in HA (and devices connected
     * through it linked) even when no entity of the app sits on it:
     * - `"lazy"` (default): created with the app's first entity.
     * - `"always"`: created as the app starts, whether or not it registers entities.
     * - `false`: never (an existing one is removed by auto-clean).
     */
    system_entities?: SystemEntitiesMode;
}

export class HomeAssistantPlugin extends Plugin<HomeAssistantPluginConfig, HomeAssistantAppConfig> {
    readonly api: HomeAssistantApi = homeAssistantApi(this);

    async initialize() {
        await this.connect();
        this.watchAlwaysSystemEntities();
    }

    /** Give apps with `system_entities: "always"` their system entities as they start (and those already running now) */
    private watchAlwaysSystemEntities() {
        const hypervisor = this[HyperWrapper].hypervisor;
        const ensure = (app: ApplicationInstance) => {
            try {
                if (systemEntitiesMode(this, app) != "always") return;
                app.invoke(() => EntityStore.forApplication(this, app).ensureSystemEntities());
            } catch (ex) {
                app.logMessage("error", ex);
            }
        };
        const onLifecycle = (app: ApplicationInstance, state: string) => {
            if (state == "starting") ensure(app);
        };
        hypervisor.on("app_lifecycle", onLifecycle);
        this.addCleanup(() => hypervisor.off("app_lifecycle", onLifecycle));
        for (const app of hypervisor.listApplications()) {
            if (app.state == "started") ensure(app);
        }
    }

    async shutdown() {
        this.stopEntityTypes?.();
        this._ha_api?.close();
        this.heartbeat?.stop();
    }

    private stopEntityTypes: () => void;
    private startEntityTypes() {
        this.stopEntityTypes?.();
        this.stopEntityTypes = null;
        if (this.config.entity_types === false) return;
        this.stopEntityTypes = syncEntityTypes(this, this.config.entity_types || {});
    }

    async request<T = {}>(type: string, parameters: any): Promise<T> {
        return await this._ha_api.sendMessagePromise<T>({
            type,
            ...parameters,
        })
    }

    async sendMessage(type: string, parameters: any) {
        return this._ha_api.sendMessage({ type, ...parameters });
    }

    /**
     * Call a Home Assistant action (`"domain.action"`). With generated action types (see `entity_types`), the name
     * suggests known actions, and data and target are typed from each action's fields. Other action names (unknown,
     * or a plain `string`) take untyped data and target.
     */
    async callAction<S extends StringLike<HassServiceName>>(...[action, data, target]: ActionCallArgs<S>): Promise<unknown> {
        const [domain, service] = action.split('.')
        return await callService(this._ha_api, domain, service, data, target);
    }

    /** Like {@link callAction}, but resolves with the action's response data. Rejects if the action doesn't return any */
    async queryAction<S extends StringLike<HassServiceName>>(...[action, data, target]: ActionCallArgs<S>): Promise<any> {
        const [domain, service] = action.split('.')
        const { response } = await callService(this._ha_api, domain, service, data, target, true) as { response: unknown };
        return response;
    }

    /** @deprecated Renamed to {@link callAction} */
    async callService<S extends StringLike<HassServiceName>>(...params: ActionCallArgs<S>): Promise<unknown> {
        return await this.callAction<S>(...params);
    }

    /** Subscribe to HA's services (re-notified as services are registered/removed). Returns an unsubscriber. */
    subscribeServices(onChange: (services: HassServices) => void) {
        return subscribeServices(this._ha_api, onChange);
    }

    /** Fires when an app's tracked entities change (not for state changes - see `observeAppEntities`) */
    readonly entityEvents = new TypedEmitter<{ change: (app: ApplicationInstance) => void }>();

    /** Entities `app` has registered here (linked) plus the ones only its autoclean registry remembers (unlinked) */
    appEntities(app: ApplicationInstance): AppEntityInfo[] {
        const storage = app.persistedStorage;
        // Storage is loaded early in the app's startup; before that there is nothing to know
        if (!storage) return [];
        return this.entityRows(storage, EntityStore.peek(this, app));
    }

    /** The entities remembered in an app's store, none of them linked: for an app that is not running (an orphan) */
    storedEntities(storage: PersistentStorage): AppEntityInfo[] {
        return this.entityRows(storage, undefined);
    }

    private entityRows(storage: PersistentStorage, store: EntityStore | undefined): AppEntityInfo[] {
        const tracked = [...(store?.tracked_entities ?? [])].map((e: any) => ({ uuid: e.uuid as string, domain: e.domain as string, entity_kind: e.entity_kind as string | undefined, name: e.name as string | undefined }));
        return listEntityRows({
            pluginId: this[HyperWrapper].id,
            tracked,
            registry: storage.getValue(autoCleanEntitiesKey(this)) ?? {},
            entityIds: this._entity_ids?.get() ?? new Map(),
            haStates: (this._synced_store?.get("state") ?? {}) as any,
            persistedStateUuids: new Set(storage.keys.filter(k => k.startsWith(ENTITY_STATE_KEY_PREFIX)).map(k => k.slice(ENTITY_STATE_KEY_PREFIX.length))),
        });
    }

    /**
     * Call `cb` whenever `appEntities(app)` may have changed (tracking, registry, HA state). Returns a disposer.
     * Called per observer × app (eg dashboard clients), so it shares one listener per emitter.
     */
    observeAppEntities(app: ApplicationInstance, cb: () => void): () => void {
        const offEntities = sharedListener(this.entityEvents, 'change', (a: ApplicationInstance) => { if (a === app) cb() });

        const registryKey = autoCleanEntitiesKey(this);
        const storage = app.persistedStorage;
        const offStorage = storage && sharedListener(storage, 'change', (c: { key: string }) => { if (c.key === registryKey || c.key.startsWith(ENTITY_STATE_KEY_PREFIX)) cb() });

        // HA-side changes (state, entity_id assignment) arrive through the synced MobX store
        const offReaction = reaction(() => this.appEntities(app), () => cb(), { equals: comparer.structural });

        return () => {
            offEntities();
            offStorage?.();
            offReaction();
        };
    }

    /** HA's live state object of an entity (by entity_id), if it has one */
    entityState(entityId: string): EntityStateInfo | undefined {
        const st = this.state?.[entityId] as any;
        if (!st) return undefined;
        return { attributes: toJS(st.attributes ?? {}), lastChanged: st.last_changed, lastUpdated: st.last_updated };
    }

    /** Call `cb` whenever `entityState(entityId)` may have changed. Returns a disposer. */
    observeEntityState(entityId: string, cb: () => void): () => void {
        return reaction(() => this.entityState(entityId), () => cb(), { equals: comparer.structural });
    }

    /** Delete an unlinked entity (see `appEntities`) from HA and `app`'s autoclean registry. `cuid` = the registry key. */
    async deleteUnlinkedEntity(app: ApplicationInstance, cuid: string) {
        await destroyUnlinkedEntity(EntityStore.forApplication(this, app), cuid);
    }

    /**
     * The backend of entities whose class doesn't need a specific one: the `entities` option, else the default. The
     * default is picked once, so all apps get the same.
     */
    async entityBackendKind(): Promise<EntityBackendKind> {
        const option = this.config.entities;
        if (option !== undefined) {
            const kind = backendKindForOption(option);
            if (kind === "mqtt") await this.saveIntegrationUsed(false);
            return kind;
        }
        return await (this._default_backend_kind ??= this.pickDefaultBackend());
    }
    private _default_backend_kind?: Promise<EntityBackendKind>;

    /**
     * The integration if it was ever used (see `rememberIntegration`) or works now, else MQTT if it's set up. HA not
     * having loaded the integration (yet) thus never moves entities back to MQTT, which only the `entities` option does;
     * their registration waits for it instead. With neither, entities wait for the integration too.
     */
    private async pickDefaultBackend(): Promise<EntityBackendKind> {
        const store = await this.backendChoice();
        if (store.data.integration_used) return "websocket";

        const [config, status] = await Promise.all([
            getConfig(this._ha_api).catch(() => undefined), // Fetched: the store's copy doesn't follow HA's `state`
            checkIntegration((type, params) => this.request(type, params)),
        ]);
        if (status.state === "compatible") {
            await this.saveIntegrationUsed(true);
            return "websocket";
        }

        // While HA is starting, `components` doesn't tell what is set up
        const running = config?.state === "RUNNING";
        if (this.mqttPlugin() && (!running || config.components.includes("mqtt"))) {
            if (running && config.components.includes("typedaemon")) {
                const problem = status.state === "not_loaded" ? "isn't set up (add it under Settings > Devices & Services)"
                    : status.state === "unknown" ? "couldn't be checked"
                        : "is too old for entities, or too new for this TypeDaemon (update both)";
                this[HyperWrapper].logMessage("warn", `The TypeDaemon integration in Home Assistant ${problem}, so entities use MQTT until TypeDaemon next starts`);
            }
            return "mqtt";
        }
        this[HyperWrapper].logMessage("warn", "No entity backend is set up, so entities wait for the TypeDaemon integration: set it up in Home Assistant. Or use MQTT: add the MQTT plugin to TypeDaemon and the MQTT integration to Home Assistant, and restart TypeDaemon");
        return "websocket";
    }

    /** An entity was registered through the integration: from now on it's the default backend */
    rememberIntegration() {
        if (this.config.entities !== "mqtt") void this.saveIntegrationUsed(true);
    }

    private _backend_choice?: Promise<SimpleStore<{ integration_used?: boolean }>>;
    /** Whether entities have used the integration, kept across starts (per plugin id) */
    private backendChoice() {
        return this._backend_choice ??= (async () => {
            const wrapper = this[HyperWrapper];
            const store = new SimpleStore<{ integration_used?: boolean }>(path.join(wrapper.hypervisor.operations_directory, `${encodeURIComponent(wrapper.id)}.entity_backend.json`));
            await store.load();
            return store;
        })();
    }

    private async saveIntegrationUsed(used: boolean) {
        const store = await this.backendChoice();
        if (!!store.data.integration_used === used) return;
        store.data.integration_used = used;
        try {
            await store.save();
        } catch (ex) {
            this[HyperWrapper].logMessage("warn", "Couldn't save which entity backend is in use; it's picked again when TypeDaemon next starts:", ex);
        }
    }

    mqttPlugin() {
        return get_plugin(this.config.mqtt_plugin || "mqtt") as MqttPlugin;
    }

    mqttApi() {
        const pl = this.mqttPlugin();
        if (!pl) return null;
        return pl.api;
    }

    // onConnected(callback: () => void)
    // onConnected(when: OnConnectedWhen, callback: () => void)
    // onConnected(arg1, arg2?) {
    //     // TODO
    // }

    // subscribe(callback: (event: HassEvent) => void) {
    //     // TODO
    // }

    _synced_store: HAMobXStore;
    /** Shared by every app's entity rows, so a registry change is indexed once rather than once per app and reader */
    private _entity_ids?: IComputedValue<ReadonlyMap<string, string>>;

    get ha_config() { return this._synced_store.ha_config }

    get state() { return this._synced_store.get("state") }

    get entities() { return this._synced_store.get("entity") }
    get devices() { return this._synced_store.get("device") }
    get floors() { return this._synced_store.get("floor") }
    get areas() { return this._synced_store.get("area") }
    get labels() { return this._synced_store.get("label") }

    private _connectionState: PluginConnectionState = 'disconnected';
    get connectionState() { return this._connectionState }
    get statusSummary() {
        if (this._connectionState !== 'connected' || !this._synced_store) return undefined;
        const rows = [{ label: 'WebSocket', value: `subscribed · ${Object.keys(this.entities ?? {}).length} entities` }];
        const integration = integrationStatusRow(this._integration);
        if (integration) rows.push(integration);
        return rows;
    }

    private _integration: IntegrationStatus | undefined;
    /** HA's TypeDaemon integration, and whether it speaks a protocol this TypeDaemon understands. Checked on every (re)connect */
    get integration() { return this._integration }

    private async refreshIntegration() {
        const status = await checkIntegration((type, params) => this.request(type, params));
        const changed = !sameIntegrationStatus(this._integration, status);
        this._integration = status;
        if (!changed) return;
        const { level, message } = describeIntegrationStatus(status);
        this[HyperWrapper].logMessage(level, message);
        this.connectionChanged();
    }

    get connectionTarget() { return partialHaConnection(this.config).url }

    private _haBaseUrl: string | undefined;
    /** Where a browser can open HA (see `pickHaBaseUrl`); known once connected, refreshed on every reconnect */
    get haBaseUrl() { return this._haBaseUrl }

    private async refreshBaseUrl() {
        const config = await getConfig(this._ha_api).catch(() => undefined);
        const url = pickHaBaseUrl(config, this.config.url);
        if (url === this._haBaseUrl) return;
        this._haBaseUrl = url;
        this.connectionChanged();
    }

    private setConnectionState(state: PluginConnectionState) {
        if (this._connectionState === state) return;
        this._connectionState = state;
        this.connectionChanged();
    }

    _ha_api: SubCountingConnection;
    private heartbeat: ReturnType<typeof startHeartbeat>;

    // awaitForEvent(pattern) {
    //     const app = current.application;
    //     return new EventAwaiter(this, pattern);
    // }

    protected trackEventAwaiter(awaiter: EventAwaiter) {
        // TODO
        return () => {

        }
    }

    private async connect() {
        while (true) {
            const { url, access_token } = resolveHaConnection(this.config);

            try {
                const ha = await createConnection({
                    auth: createLongLivedTokenAuth(url, access_token),
                })
                ha[HyperWrapper] = this[HyperWrapper];
                this._ha_api = ha as any;
                break;
            } catch (ex) {
                if (HA_WS_ERRORS[ex]) {
                    this[HyperWrapper].logMessage("error", `Could not connect to Home Assistant (${HA_WS_ERRORS[ex]}). Retrying in 30s...`);
                    await internal_sleep(30_000);
                } else {
                    throw ex;
                }
            }
        }

        this.heartbeat = startHeartbeat({
            ping: () => this._ha_api.ping(),
            isConnected: () => this._ha_api.connected,
            onDead: () => {
                this[HyperWrapper].logMessage("warn", `No pong from Home Assistant; reconnecting`);
                this._ha_api.reconnect(true);
            },
        });

        const store = this._synced_store = new HAMobXStore(this._ha_api);
        this._entity_ids = computed(() => entityIdsByUniqueId((store.get("entity") ?? {}) as any), { keepAlive: true, equals: comparer.structural });
        this._synced_store.enableEntityIndex();
        this.startEntityTypes();
        this.addCleanup(reaction(() => Object.keys(this.entities ?? {}).length, () => this.connectionChanged()));

        this._ha_api.subscribeMessage(() => {
            this.heartbeat.touch();
        }, { type: "subscribe_events" });

        this.setConnectionState('connected');
        void this.refreshBaseUrl();
        void this.refreshIntegration();
        this.addCleanup(() => this.setConnectionState('disconnected'));

        this._ha_api.addEventListener("ready", () => {
            this[HyperWrapper].logMessage("info", `HA Websocket Ready`)
            this.setConnectionState('connected');
            void this.refreshBaseUrl();
            // HA may have restarted with another integration version
            void this.refreshIntegration();
        })
        this._ha_api.addEventListener("disconnected", () => {
            this[HyperWrapper].logMessage("warn", `HA Websocket Disconnected`)
            // The library keeps retrying on its own
            this.setConnectionState('reconnecting');
        })
        this._ha_api.addEventListener("reconnect-error", (conn, err) => {
            this[HyperWrapper].logMessage("warn", `HA Websocket Reconnect Error (${HA_WS_ERRORS[err] || err})`)
            this.setConnectionState('reconnecting');
        })

        await this.awaitFirstSync();
    }

    /**
     * Hold until the store's first full sync (states, registries, config), so apps - which start once plugins have -
     * see `ha.entities`, `ha.states`, ... populated. A sync that fails (not just a dropped connection) never completes:
     * give up after a while, warn, and let apps start against what has loaded.
     */
    private async awaitFirstSync() {
        try {
            await when(() => this._synced_store.isInitialized, { timeout: FIRST_SYNC_TIMEOUT });
        } catch {
            const pending = Object.entries(this._synced_store.registries).filter(([, r]) => !r.isInitialized).map(([k]) => k);
            if (!this._synced_store.ha_config) pending.push("config");
            this[HyperWrapper].logMessage("warn", `Home Assistant's first sync did not finish within ${FIRST_SYNC_TIMEOUT / 1000}s (pending: ${pending.join(", ")}); continuing`);
        }
    }

    reconnect() {
        if (!this._ha_api) throw new Error('Home Assistant is not connected yet; nothing to reconnect');
        this._ha_api.reconnect(true);
    }

    configuration_updated(new_config: HomeAssistantPluginConfig, old_config: HomeAssistantPluginConfig) {
        if (this._synced_store) this.startEntityTypes();
        if (this._ha_api) {
            const { url, access_token } = resolveHaConnection(this.config);
            this._ha_api.options.auth = createLongLivedTokenAuth(url, access_token);
            this._ha_api.reconnect();
        }
    }
}

class EventAwaiter extends CancellableResumablePromise<any> {
    constructor(readonly hap: HomeAssistantPlugin, readonly schema) {
        super();
        this.do_unsuspend();
    }

    static {
        ResumablePromise.defineClass({
            type: 'ha_event_waiter',
            resumer: (data) => {
                const { plugin, schema } = data;
                const ha = get_plugin<HomeAssistantPlugin>(plugin);
                return new this(ha, schema);
            },
        })
    }

    private ha_untrack: () => void;

    protected do_suspend(): void {
        this.ha_untrack?.();
    }

    protected do_unsuspend(): void {
        this.ha_untrack = this.hap['trackEventAwaiter'](this);
    }

    serialize(ctx: SerializeContext) {
        ctx.set_type('ha_event_waiter');
        ctx.side_effects(false);
        return {
            plugin: this.hap[HyperWrapper].id,
            schema: this.schema,
        }
    }
}

/** A model from an HA plugin's store (`ha.states[...]`, `ha.devices[...]`, ...), saved in a resumable by reference */
interface HaModelReference {
    plugin: string;
    type: string;
    id: string;
}

// A resumable holding eg `ha.states["light.kitchen"]` gets the live entity back when it resumes, not a stale copy
defineReferenceType<HaModelReference>("ha", {
    identify(value) {
        for (const pl of current.hypervisor?.listPlugins() ?? []) {
            const store = (pl.instance as HomeAssistantPlugin)?._synced_store;
            if (!store) continue;
            const found = store.identify(value);
            if (found) return { plugin: pl.id, ...found };
        }
        return undefined;
    },
    resolve({ plugin, type, id }) {
        const store = (current.hypervisor?.getPlugin(plugin)?.instance as HomeAssistantPlugin)?._synced_store;
        if (!store) throw new Error(`Can't resume a reference to HA ${type} '${id}': Home Assistant plugin '${plugin}' isn't running`);
        const model = store.get(type as any, id) as object;
        if (!model) throw new Error(`Can't resume a reference to HA ${type} '${id}' (plugin '${plugin}'): it no longer exists, or isn't loaded yet`);
        return model;
    },
});
