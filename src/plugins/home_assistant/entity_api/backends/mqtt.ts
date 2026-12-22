import { action } from "mobx";

import { handle_client_error } from "../../../base";
import { plgmobx } from "../../../mobx";
import type { LogLevel } from "../../../../hypervisor/logging";
import { logPluginClientMessage } from "../../../../hypervisor/logging";
import type { HomeAssistantPlugin } from "../../plugin";
import { HA_DISCOVERY_PREFIX } from "../../../mqtt/constants";
import type { MqttPlugin } from "../../../mqtt/plugin";
import type { TDAbstractEntity, RawStatePayload } from "../general";
import { isBuiltinDevice } from "../device";
import { type EntityBackend, warnIgnoredOptions } from ".";

/** What the MQTT backend needs from the MQTT plugin, bound to one app */
export interface MqttEntityTransport {
    /** The MQTT plugin's API (subscriptions, discovery publishes); null without an MQTT plugin */
    api(): MqttPlugin["api"] | null;
    /** The app's own connection (its LWT is the app status topic) */
    connection(): Pick<ReturnType<MqttPlugin["instanceConnection"]>, "publish">;
    /** TD status topic prefix */
    readonly system_topic: string;
    /** App topic prefix */
    readonly application_topic: string;
    log(level: LogLevel, ...args: any[]): void;
}

/**
 * Creates entities through MQTT discovery. Entity topics live under `<app topic>/entities/<uuid>`: `/stat` (retained JSON
 * state), `/cmd[/<key>]` (commands), `/status` (availability, alongside the TD and app status topics).
 */
export class MqttEntityBackend implements EntityBackend {
    readonly kind = "mqtt";

    constructor(readonly transport: MqttEntityTransport) { }

    private warned_service_device = false;

    /** MQTT discovery has no device kind, so a device the app made a service becomes a regular one: say so, once per app (the app's own service device does so silently) */
    private warnServiceDevice(entity: TDAbstractEntity<any>) {
        const device = entity["device"];
        if (this.warned_service_device || isBuiltinDevice(device) || device.entry_type != "service") return;
        this.warned_service_device = true;
        this.transport.log("warn", `Device '${device.name ?? device.identifiers[0]}' of entity '${entity.uuid}' asks to be a service, which MQTT discovery can't express: HA shows it as a regular device. Use the integration entity backend for service devices`);
    }

    /** The backend for `application`'s entities, over the MQTT plugin of the HA plugin `plugin` (which must have one) */
    static forApplication(plugin: HomeAssistantPlugin, application: Parameters<MqttPlugin["getInstanceTopic"]>[0]) {
        const mqttPlugin = plugin.mqttPlugin();
        return new MqttEntityBackend({
            api: () => plugin.mqttApi(),
            log: (level, ...args) => logPluginClientMessage(plugin, level, ...args),
            connection: () => mqttPlugin.instanceConnection(application),
            get system_topic() { return mqttPlugin.td_system_topic },
            get application_topic() { return mqttPlugin.getInstanceTopic(application) },
        });
    }

    get connection() {
        return this.transport.connection();
    }

    entityTopic(uuid: string) {
        return `${this.transport.application_topic}/entities/${uuid}`;
    }

    stateTopic(uuid: string) {
        return `${this.entityTopic(uuid)}/stat`;
    }

    /** `"command"` is the primary `command_topic` (`<entity>/cmd`), other keys `<entity>/cmd/<key>` */
    commandTopic(uuid: string, key: string) {
        const base = `${this.entityTopic(uuid)}/cmd`;
        return key == "command" ? base : `${base}/${key}`;
    }

    statusTopic(uuid: string) {
        return `${this.entityTopic(uuid)}/status`;
    }

    discoveryTopic(domain: string, uuid: string) {
        return `${HA_DISCOVERY_PREFIX}/${domain}/${uuid}/config`;
    }

    /** Discovery `availability`: TD, app and entity status topics, all of which must be online */
    availability(uuid: string) {
        return [
            { topic: `${this.transport.system_topic}/status` }, // TD
            { topic: `${this.transport.application_topic}/status` }, // App
            { topic: this.statusTopic(uuid) }, // Entity
        ];
    }

    async register(entity: TDAbstractEntity<any>) {
        const mqtt = this.transport.api();
        if (!mqtt) throw new Error("HA Plugin not associated with an MQTT Plugin");
        warnIgnoredOptions(this.kind, entity, this.transport.log);
        this.warnServiceDevice(entity);

        // Dispatch MQTT Discovery message
        await this.reconfigure(entity);

        // Listen for Commands
        for (const key of entity["command_keys"]()) {
            entity["_disposers"].append(mqtt.subscribe(this.commandTopic(entity.uuid, key), action((topic, payload) => {
                // The subscription logs sync throws as the app's errors; do the same for rejections (e.g. a handler's error via `invoke`)
                const result = entity.handle_command(payload, key);
                if (result instanceof Promise) result.catch(handle_client_error);
            })))
        }

        // Post availability
        await this.markAvailable(entity);

        // Observe getState() and getAttributes(), pushing any changes to HA (use one topic so we can have atomic updates)
        entity["_disposers"].append(plgmobx.reaction(entity["application"], () => entity["_statePayload"](), (v: RawStatePayload<any>) => {
            v.state = entity["_serializeState"](v.state);
            entity["_publishState"](v);
        }, { fireImmediately: true }))
    }

    async reconfigure(entity: TDAbstractEntity<any>) {
        const dd = entity["discovery_data"]();
        this.transport.api().publish(this.discoveryTopic(entity.domain, entity.uuid), JSON.stringify(dd), {
            retain: true,
        });
    }

    pushState(entity: TDAbstractEntity<any>, snapshot: RawStatePayload<any>) {
        this.connection.publish(this.stateTopic(entity.uuid), JSON.stringify(snapshot), {
            retain: true,
        });
    }

    async markAvailable(entity: TDAbstractEntity<any>) {
        this.connection.publish(this.statusTopic(entity.uuid), "online", { retain: true });
    }

    async markUnavailable(entity: TDAbstractEntity<any>) {
        this.connection.publish(this.statusTopic(entity.uuid), "offline", { retain: true });
    }

    /** Clear the entity's retained discovery, status, state and command topics */
    async destroy(entity: TDAbstractEntity<any>) {
        const conn = this.connection;
        const clear_topics = [
            this.discoveryTopic(entity.domain, entity.uuid),
            this.statusTopic(entity.uuid),
            this.stateTopic(entity.uuid),
            // With the `retain` option HA publishes commands retained. Clear them so a stale command (e.g. `OPEN`) isn't
            // replayed to a future entity re-registered under the same uuid.
            ...entity["command_keys"]().map(k => this.commandTopic(entity.uuid, k)),
        ]
        for (let t of clear_topics) {
            conn.publish(t, null, { retain: true });
        }
    }
}
