
import * as mqtt from "mqtt";
import mqtt_match from 'mqtt-match';

import { computed, observable } from "mobx";
import { MqttPlugin } from "./plugin";
import { current } from "../../hypervisor/current";
import { HyperWrapper } from "../../hypervisor/managed_apps";
import { assert_application_context, bind_callback_env, client_call_safe, makeApiExport, notePluginAnnotation, pluginAnnotationDecorator } from "../base";
import { plgmobx } from "../mobx";

/** Stops a subscription */
export type Unsubscriber = () => void;
/** Receives an MQTT message: the topic it arrived on, and its payload (parsed per {@link SubscribeOptions.format}) */
export type MqttMessageHandler<T = any> = (topic: string, payload: any) => any;

/** Options of `mqtt.subscribe`. The MQTT subscribe options (`qos`, default 0, etc) are passed to the broker */
export interface SubscribeOptions extends Partial<mqtt.IClientSubscribeOptions> {
    /**
     * How the payload is decoded:
     * - default (`true`): parsed as JSON if it is valid JSON, else the string
     * - `'json'`: parsed as JSON; a message that isn't JSON is an error
     * - `false`: the string
     */
    format?: 'json' | boolean;
}

/** Options of `mqtt.publish` and `mqtt.published` */
export interface PublishOptions {
    /** Default 0 */
    qos?: mqtt.QoS;
    /** Ask the broker to keep the message for new subscribers */
    retain?: boolean;
    /** MQTT duplicate flag */
    dup?: boolean;
}

type RawMessageHandler = (topic: string, payload: Buffer, packet: mqtt.IPublishPacket) => void;

// A single "message" listener per connection fans out to all subscriptions.
// Attaching one listener per subscription trips Node's MaxListeners warning once an app has >10 subscriptions.
const connectionHandlers = new WeakMap<mqtt.MqttClient, Set<RawMessageHandler>>();

function connectionHandlerSet(conn: mqtt.MqttClient) {
    let handlers = connectionHandlers.get(conn);
    if (!handlers) {
        handlers = new Set();
        connectionHandlers.set(conn, handlers);
        conn.on("message", (topic, payload, packet) => {
            for (const handler of handlers) handler(topic, payload, packet);
        });
    }
    return handlers;
}

export function mqttApi(plugin_instace: MqttPlugin) {
    // NB Each application has it's own connection to the broker.
    // Otherwise we'd either need to NEVER usubscribe anything, OR we'd need to implement subscription counting logic... that takes wildcards into account.
    // Since there's no shared state between apps, we can just discard the connection and not have to worry about creating individual cleanups

    // TODO Support "bound" APIs where current.application is always the same
    const _plugin = () => plugin_instace;
    const _connection = () => {
        assert_application_context();
        return _plugin().instanceConnection(current.application);
    }

    function listen(topic: string, options: SubscribeOptions, handler: MqttMessageHandler) {
        const conn = _connection();
        conn.subscribe(topic, options as mqtt.IClientSubscribeOptions);

        // Run (and report errors) as the subscribing app, so a throwing handler lands in the app's log
        const safeHandler = bind_callback_env((...args: Parameters<MqttMessageHandler>) => client_call_safe(handler, ...args));

        const wrappedHandler = (rtopic, payload, packet) => {
            if (mqtt_match(topic, rtopic)) {
                let spayload = payload.toString();

                if (options?.format == 'json') {
                    spayload = JSON.parse(spayload)
                } else if (options?.format !== false) {
                    try {
                        spayload = JSON.parse(spayload)
                    } catch (ex) { }
                }

                safeHandler(rtopic, spayload);
            }
        }
        const handlers = connectionHandlerSet(conn);
        handlers.add(wrappedHandler);
        return () => {
            handlers.delete(wrappedHandler);
        }
    }

    /**
     * Subscribe to `topic` (MQTT wildcards `+` and `#` allowed). Call it with a callback, which returns a function that
     * unsubscribes, or use it as a method decorator: `@mqtt.subscribe("some/topic")`. Ends when the app stops.
     */
    function subscribe(topic: string, callback: MqttMessageHandler): Unsubscriber
    function subscribe(topic: string, options: SubscribeOptions, callback: MqttMessageHandler): Unsubscriber
    function subscribe(topic: string, options?: SubscribeOptions): (func, context: ClassMethodDecoratorContext<any, MqttMessageHandler>) => void
    function subscribe(topic, options?, callback?) {
        if (typeof options == 'function') {
            callback = options;
            options = {};
        }

        if (callback == null) {
            return pluginAnnotationDecorator<ClassMethodDecoratorContext>((ctx, self) => {
                const f = self[ctx.name];
                f['_td_mqtt_dispose'] = listen(topic, options, (...args) => f.call(self, ...args));
            })
        } else {
            return listen(topic, options, callback);
        }
    }

    /** Publish `message` to `topic`. Objects are sent as JSON, other values as strings */
    function publish(topic: string, message: string | number | object, options?: PublishOptions) {
        if (typeof message == 'object') message = JSON.stringify(message);
        message = String(message);
        _connection().publish(topic, message, options);
    }

    /**
     * Automatically publish the decorated getter/accessor to the given topic: an accessor whenever it is set, a getter
     * (made a MobX computed) at start and whenever its value changes. Values are published as by `publish`.
     */
    function published(topic: string, options?: PublishOptions) {
        return <V>(target, context: ClassAccessorDecoratorContext<any, V> | ClassGetterDecoratorContext<any, V>) => {
            if (context.kind == 'getter') {
                const comptd = (computed as any)(target, context);

                notePluginAnnotation(context, (self) => {
                    plgmobx.autorun(self[HyperWrapper], () => {
                        const msg = client_call_safe(() => comptd.call(self));
                        publish(topic, msg, options);
                    })
                })

                return comptd;
            }

            if (context.kind == 'accessor') {
                const obsvd = (observable as any)(target, context);
                return {
                    ...obsvd,
                    set(value) {
                        publish(topic, value, options);
                        obsvd.set.call(this, value);
                    },
                }
            }
        }
    }

    return {
        /** @internal */
        _getPlugin: _plugin,
        /** @internal */
        get _plugin() { return _plugin() },

        /** TypeDaemon's base topic on this broker (`system_topic` in the plugin config, default `td`) */
        get system_topic() { return _plugin().td_system_topic },
        /** The calling app's own topic: `<system_topic>/applications/<app uuid>` */
        get application_topic() { return _plugin().getInstanceTopic(current.application) },

        /**
         * Returns the underlying MqttClient instance from the MQTT library. This is advanced usage and should only be used if you know what you're doing.
         * Each app has its own connection
         * @internal
         */
        _getConnection: _connection,
        /**
         * Returns the underlying MqttClient instance from the MQTT library. This is advanced usage and should only be used if you know what you're doing
         * @internal
         */
        get _connection() { return _connection() },

        subscribe,
        publish,
        published,
    }
}
mqttApi.defaultPluginId = "mqtt"

/** The type of `mqtt`, and of `get_plugin()` for an `mqtt` plugin */
export type MqttApi = ReturnType<typeof mqttApi>;

/**
 * MQTT. Uses the plugin with id `mqtt`; for another MQTT plugin use `get_plugin<MqttApi>(id)`.
 * Each app has its own connection to the broker.
 */
export const api = makeApiExport(mqttApi);
