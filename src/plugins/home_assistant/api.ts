
import { Context, HassEntity, HassEvent, MessageBase, StateChangedEvent } from "home-assistant-js-websocket";

import "@matchlighter/common_library/decorators/20223fills";

import { escapeRegExp, slugify } from "../../common/util";
import { current } from "../../hypervisor/current";
import { assert_application_context, bind_callback_env, makeApiExport, notePluginAnnotation } from "../base";
import { callback_or_decorator2 } from "../util";
import { _entitySubApi } from "./api_entities";
import { TDDevice } from "./entity_api";
import { EventDataFilter, matchEventData } from "./event_filter";
import { domain_entities } from "./entity_api/domains";
import type { HassEntityIdLike, HassEntityRecord } from "./entity_ids";
import { EntityClassOptions } from "./entity_api/domains/base";
import { HomeAssistantPlugin } from "./plugin";

/** An entity state with its attributes */
export interface FullState<V> {
    /** The state */
    state: V;
    [key: string]: any;
}

/** HTTP methods a webhook accepts */
export type WebhookMethods = "GET" | "POST" | "PUT" | "HEAD";
/** What a webhook handler receives */
export type WebhookPayload<T = any> = {
    /** The request body */
    payload: T,
    /** Request headers */
    headers: Record<string, string>,
    /** Query parameters */
    params: Record<string, string>,
}

/** Describes one field of an action in the HA UI */
export interface ActionField {
    /** Display name */
    name?: string;
    description?: string;
    /** Shown as required in the UI (not enforced) */
    required?: boolean;
    /** Example value shown in the UI */
    example?: any;
    /** Default value shown in the UI */
    default?: any;
    /** An HA selector config, eg `{ text: {} }` or `{ entity: { domain: "light" } }` */
    selector?: Record<string, any>;
}

/** Options of `ha.action` */
export interface ActionOptions {
    /** If `false`, the action is registered as `typedaemon.<id>` instead of `typedaemon.<app uuid>_<id>`. Default `true` */
    app_prefix?: boolean;
    /** Display name in HA */
    name?: string;
    /** Description in HA */
    description?: string;
    /** Describes the accepted fields in the HA UI. Not validated by HA. */
    fields?: Record<string, ActionField>;
}

/** A call of an action registered with `ha.action` */
export interface ActionCall<T = any> {
    /** The service data */
    data: T;
    /** The HA context of the call */
    context: Context;
    /** Whether the caller requested response data */
    return_response: boolean;
}

/** What an `ha.action` handler returns: response data for HA, if any */
export type ActionResponse = Record<string, any> | void;

export function homeAssistantApi(plugin_instace: HomeAssistantPlugin) {
    const _plugin = () => plugin_instace;

    const { registerEntity, entities, input, _entity_store } = _entitySubApi(_plugin)

    // ========= Service Helpers ========= //

    /**
     * Call a Home Assistant action (service): `ha.callService("light.turn_on", { brightness: 255 }, { entity_id: "light.kitchen" })`.
     * Resolves once HA has handled the call.
     */
    function callService(...params: Parameters<HomeAssistantPlugin['callService']>) {
        return _plugin().callService(...params);
    }

    /** Turn a `switch`, `light`, `fan` (or other `homeassistant.*` domain) entity off if it is on, else on */
    async function toggleSwitch(ent: HassEntity) {
        let domain = 'homeassistant';
        const group = ent.entity_id.split('.')[0];

        if (['switch', 'light', 'fan'].indexOf(group) !== -1) {
            domain = group;
        }

        let service = 'toggle';

        if (ent.state === 'off') {
            service = 'turn_on';
        } else if (ent.state === 'on') {
            service = 'turn_off';
        }

        return await callService(`${domain}.${service}`, { entity_id: ent.entity_id })
    }

    // async function findRelatedDevices(entity: HassEntity) {
    //     // TODO
    // }

    /** Ids of the entities related to `entity` (by HA's `search/related`, eg those of the same device) */
    async function findRelatedEntities(entity: HassEntity | HassEntityIdLike): Promise<string[]> {
        const pl = _plugin();
        const entity_id = typeof entity === "string" ? entity : entity.entity_id;
        const response1: any = await pl.request('search/related', { item_type: 'entity', item_id: entity_id });
        const relatedDeviceIds = response1['device'];
        if (!relatedDeviceIds) return [];
        // const response2: any = await pl.request('search/related', { item_type: 'device', item_id: relatedDeviceIds[0] });
        // return response2['entity'] || [];
        return response1['entity'] || [];
    }

    function _sync_subscribe(message: MessageBase, callback: (value) => void) {
        assert_application_context();

        let disposed = false;
        let disposer;

        _plugin()._ha_api.subscribeMessage(callback, message, { resubscribe: true }).then(disp => {
            if (disposer) disposer();
            if (disposed) {
                disp();
            } else {
                disposer = disp;
            }
        }, (err) => {
            console.error("Error subscribing", message, err)
        })

        const cleanups = current.application.cleanups.unorderedGroup("ha:subscriptions");
        return cleanups.addExposed(async () => {
            if (disposer) await disposer();
            disposer = null;
            disposed = true;
        })
    }

    /**
     * Start a websocket subscription with Home Assistant
     * 
     * Basically a passthrough of `subscribeMessage` from `home-assistant-js-websocket`
     */
    function subscribe_message<T>(msg: MessageBase) {
        function executor(callback: (payload: T) => void)
        function executor(target, context: ClassMethodDecoratorContext<any, (payload: T) => void>)
        function executor(target, context?: ClassMethodDecoratorContext) {
            if (context) {
                notePluginAnnotation(context, (self) => {
                    executor((payload) => {
                        self[context.name](payload);
                    })
                });
            } else {
                _sync_subscribe(msg, bind_callback_env(target));
            }
        }
        return executor;
    }

    /**
     * Subscribe to Home Assistant bus events (eg `zha_event`, `deconz_event`, `call_service`, custom events).
     *
     * Optionally filter by `event.data` - every key in `data` must strictly equal the event's value:
     *
     * ```ts
     * @ha.subscribe_events("zha_event", { device_id: "abc123", command: "on" })
     * remote_on(event: HassEvent) { }
     * ```
     */
    const subscribe_events = callback_or_decorator2((f: (event: HassEvent) => void, event_type: string | string[], data?: EventDataFilter) => {
        f = bind_callback_env(f);

        if (!Array.isArray(event_type)) event_type = [event_type];
        const event_types_set = new Set(event_type);

        // TODO Should we have HA filter the event_type, or do it in the callback?
        //   If we do it in the callback, we end up just using the cached/global subscription instead of creating a second
        return _sync_subscribe({ type: "subscribe_events" }, (evt: HassEvent) => {
            if ((event_types_set.has(evt.event_type) || event_types_set.has('*')) && matchEventData(data, evt.data)) {
                f(evt);
            }
        })
    });

    /**
     * Call `f(new_state, old_state, entity_id)` when an entity's state or attributes change.
     *
     * `entity` may be an entity id, a list of them, a RegExp, `"*"` for all, `"light.*"` for a domain, or a pattern with
     * `*` matching word characters (`"sensor.*_battery"`). Use as a method decorator or call it with a callback; the
     * callback form returns a function that unsubscribes. Ends when the app stops.
     */
    const subscribe_state = callback_or_decorator2((f: (new_state: HassEntity, old_state: HassEntity, entity_id: string) => void, entity: HassEntityIdLike | HassEntityIdLike[] | RegExp) => {
        f = bind_callback_env(f);

        // TODO: Support labels

        let match: (evt: StateChangedEvent) => boolean;
        if (typeof entity == 'string') {
            if (entity == "*") {
                match = () => true;
            } else if (entity.endsWith(".*")) {
                const [domain] = entity.split('.');
                const prefix = domain + ".";
                match = (evt) => evt.data.entity_id.startsWith(prefix);
            } else if (entity.includes("*")) {
                let pattern = entity;
                pattern = escapeRegExp(pattern);
                pattern = pattern.replace(/\\\*/g, "\\w*");
                pattern = `^${pattern}$`;
                const regex = new RegExp(pattern);
                match = (evt) => !!evt.data.entity_id.match(regex);
            } else {
                match = (evt) => evt.data.entity_id == entity;
            }
        } else if (Array.isArray(entity)) {
            const ent_set = new Set(entity);
            match = (evt) => ent_set.has(evt.data.entity_id);
        } else if (entity instanceof RegExp) {
            match = (evt) => !!evt.data.entity_id.match(entity);
        }

        // TODO Should we have HA filter the event_type, or do it in the callback?
        //   If we do it in the callback, we end up just using the cached/global subscription instead of creating a second
        return _sync_subscribe({ type: "subscribe_events" }, (evt: StateChangedEvent) => {
            if (evt.event_type == "state_changed" && match(evt)) {
                f(evt.data.new_state, evt.data.old_state, evt.data.entity_id);
            }
        })
    });

    /**
     * Create a Home Assistant Webhook with the given ID. Will be available at `http(s)://<Your HA URL>/api/webhook/<ID>`.
     * 
     * HA considers Webhooks to be "owned" by the conection that creates them. This means you won't be able to receive the same Webhook in multiple places at once.
     * TypeDaemon caches subscriptions, so you currently can use the same Webhook in multiple apps in the same TD instance, but such may not be advised.
     * 
     * Requires the Node-RED companion integration (https://github.com/zachowj/hass-node-red) to be installed in HA:
     * without it, the webhook is not created and an error is logged.
     *
     * The handler receives a {@link WebhookPayload}. `allowed_methods` defaults to `["GET"]`.
     */
    function webhook<T>(id: string, options?: { allowed_methods?: WebhookMethods[], name?: string }) {
        function webhook_executor(callback: (payload: WebhookPayload<T>) => void)
        function webhook_executor(target, context: ClassMethodDecoratorContext<any, (payload: WebhookPayload<T>) => void>)
        function webhook_executor(target, context?: ClassMethodDecoratorContext) {
            if (context) {
                notePluginAnnotation(context, (self) => {
                    _sync_subscribe({
                        type: "nodered/webhook",
                        server_id: "not used",
                        name: options?.name || context.name || id,
                        webhook_id: id,
                        allowed_methods: options?.allowed_methods || ['GET'],
                    }, (payload) => {
                        self[context.name](payload?.data);
                    })
                });
            } else {
                _sync_subscribe({
                    type: "nodered/webhook",
                    server_id: "not used",
                    name: options?.name || id,
                    webhook_id: id,
                    allowed_methods: options?.allowed_methods || ['GET'],
                }, (payload) => target(payload?.data))
            }
        }

        return webhook_executor;
    }

    /**
     * Register a custom Home Assistant Action (Service) as `typedaemon.<app uuid>_<id>` (or `typedaemon.<id>` with `app_prefix: false`),
     * slugified to a valid HA service name. The handler is invoked whenever HA calls the action.
     * If the caller requests response data, the object returned by the handler is passed back to HA. Thrown errors are raised in HA.
     *
     * Only one handler may be registered for each service name across all TypeDaemon connections.
     *
     * Requires the TypeDaemon integration (`custom_components/typedaemon`) to be installed in HA
     */
    const action = callback_or_decorator2((f: (data: any, call: ActionCall) => ActionResponse | Promise<ActionResponse>, id: string, options?: ActionOptions) => {
        type ActionCallMessage = ActionCall & { call_id: string };

        const handle_call = bind_callback_env(async ({ call_id, ...call }: ActionCallMessage) => {
            const pl = _plugin();
            try {
                const response = await f(call.data, call);
                await pl.request("typedaemon/action/response", { call_id, response: response || null });
            } catch (ex) {
                await pl.request("typedaemon/action/response", { call_id, error: String(ex?.message ?? ex) });
                throw ex;
            }
        });

        return _sync_subscribe({
            type: "typedaemon/action/register",
            service: slugify(options?.app_prefix === false ? id : `${current.application.uuid}_${id}`),
            name: options?.name,
            description: options?.description,
            fields: options?.fields,
        }, handle_call)
    });

    const _mqttApi = () => _plugin().mqttApi();

    return {
        /** @internal */
        _getPlugin: _plugin,
        /** @internal */
        get _plugin() { return _plugin() },

        /**
         * Returns the underlying Connection object from `home-assistant-js-websocket`.
         * This is advanced usage and should only be used if you know what you're doing.
         * You MUST handle disposal of any subscriptions or objects returned.
         * @internal
         */
        _getConnection: () => _plugin()._ha_api,
        /**
         * Returns the underlying Connection object from `home-assistant-js-websocket`.
         * This is advanced usage and should only be used if you know what you're doing.
         * You MUST handle disposal of any subscriptions or objects returned.
         * @internal
         */
        get _connection() { return _plugin()._ha_api },

        /** @internal */
        _getEntityStore: _entity_store,

        /** Home Assistant's core config (location, time zone, units, version, ...) */
        get hass_config() { return _plugin().ha_config },

        /**
         * Current state of every entity, by entity id. MobX-observable: reading it in a derivation (`@computed`, `when()`,
         * `wait()`, ...) re-runs it when the state changes
         */
        get states(): HassEntityRecord<HomeAssistantPlugin["state"][string]> { return _plugin().state },

        /** Entity registry entries, by entity id. Observable */
        get entities(): HassEntityRecord<HomeAssistantPlugin["entities"][string]> { return _plugin().entities },
        /** Device registry entries, by device id. Observable */
        get devices() { return _plugin().devices },
        /** Floor registry entries, by floor id. Observable */
        get floors() { return _plugin().floors },
        /** Area registry entries, by area id. Observable */
        get areas() { return _plugin().areas },
        /** Label registry entries, by label id. Observable */
        get labels() { return _plugin().labels },

        /** Find entity registry entries by criteria (area, device, label, domain, ...) */
        searchEntities: ((...args) => {
            return _plugin()._synced_store.searchEntities(...args);
        }) as HomeAssistantPlugin['_synced_store']['searchEntities'],

        /** Start a websocket subscription with Home Assistant (a passthrough of `subscribeMessage` from `home-assistant-js-websocket`). Ends when the app stops */
        subscribe_message,
        subscribe_events,
        subscribe_state,
        /** Receive a Home Assistant webhook. Requires the Node-RED companion integration in HA; see {@link WebhookPayload} */
        webhook,
        action,

        /** The MQTT plugin this HA plugin uses (`mqtt_plugin` in its config, default `mqtt`) */
        mqtt: {
            /** Its API, or `null` if there is no such plugin */
            get api() { return _mqttApi() },
            /** Its TypeDaemon base topic */
            get typedaemon_topic() {
                return _mqttApi().system_topic;
            },
            /** The calling app's topic on it */
            get application_topic() {
                return _mqttApi().application_topic;
            },
        },

        /** The HA device that represents the calling app. Entities can be attached to it with `device` */
        get application_device(): Readonly<TDDevice> {
            const app = current.application;
            return {
                name: app.options?.human_name || `TypeDaemon - ${app.id}`,
                manufacturer: "TypeDaemon",
                connections: [
                    ["td_app", app.uuid],
                ],
                identifiers: [
                    `td-${app.uuid}`,
                ],
            }
        },

        /** Register an entity created with `new` (eg `new ha.entity.switch(...)`) in HA. Decorators register theirs themselves */
        registerEntity,
        /** Create entities by domain: `ha.entity.sensor(...)`, `@ha.entity.switch(...)`. See the entities guide */
        entity: entities,
        /**
         * Home Assistant helpers (`input_number`, `input_boolean`, ...), created through HA's helper API rather than MQTT.
         * Use as accessor decorators. Helper ids are global in HA; see {@link "@td/types"!InputOptions}
         */
        input,
        /** Same as `ha.input.button` */
        button: input.button,
        /** Call a Home Assistant action (service): `ha.callService("light.turn_on", { brightness: 255 }, { entity_id: "light.kitchen" })` */
        callService,
        /** Ids of the entities related to an entity (by HA's `search/related`) */
        findRelatedEntities,
        // findRelatedDevices,
        /** Turn an entity off if it is on, else on */
        toggleSwitch,
    }
}
homeAssistantApi.defaultPluginId = "home_assistant";

/** The type of `ha`, and of `get_plugin()` for a `home_assistant` plugin */
export type HomeAssistantApi = ReturnType<typeof homeAssistantApi>;

// TODO Re-Export types
export type { HassEntities, HassEntity, HassEvent, HassService, HassServiceTarget } from "home-assistant-js-websocket";
export type { HassBoolean } from "./entity_api/input";
export type { EventDataFilter } from "./event_filter";

export type { EntityClass, EntityClassConstructor, EntityClassOptions } from "./entity_api/domains/base";
/** A domain of `ha.entity` */
export type EntityDomain = keyof typeof domain_entities;
/** The entity class of a domain of `ha.entity` */
export type EntityClassForDomain<D extends EntityDomain> = D extends keyof typeof domain_entities ? InstanceType<typeof domain_entities[D]> : never;
/** The options of a domain of `ha.entity` */
export type EntityOptionsForDomain<D extends EntityDomain> = EntityClassOptions<EntityClassForDomain<D>>;

/**
 * Home Assistant. Uses the plugin with id `home_assistant`; for another HA plugin use `get_plugin<HomeAssistantApi>(id)`.
 */
export const api = makeApiExport(homeAssistantApi)
