import { TDEntity } from ".";
import type { HomeAssistantPlugin } from "../plugin";
import { ApplicationInstance } from "../../../hypervisor/application_instance";
import { logPluginClientMessage } from "../../../hypervisor/logging";
import { HyperWrapper } from "../../../hypervisor/managed_apps";
import { getOrCreateLocalData, peekLocalData } from "../../base";
import { HAEntititesDestroyer, autocleanEntities } from "./auto_cleaning";
import { EntityBackend, EntityBackendKind, assertEntityBackend, backendKindForOption } from "./backends";
import { MqttEntityBackend } from "./backends/mqtt";
import { WebsocketEntityBackend } from "./backends/websocket";

export class EntityStore {
    /** The app's store for `plugin`, created on first use */
    static forApplication(plugin: HomeAssistantPlugin, application: ApplicationInstance) {
        return getOrCreateLocalData(plugin, application, "entities", (plg, app) => new EntityStore(plg, app));
    }

    /** The app's store, if it has registered anything with `plugin` yet */
    static peek(plugin: HomeAssistantPlugin, application: ApplicationInstance) {
        return peekLocalData<EntityStore>(plugin, application, "entities");
    }

    constructor(readonly plugin: HomeAssistantPlugin, readonly application: ApplicationInstance) {
        this.backend = this.createBackend(backendKindForOption(plugin.config.entities));
        application.cleanups.append(() => this.cleanup());

        if (application.state == 'starting') {
            // Compare registered Entitites vs previously registered Entitites. Cleanup any that are no longer declared.
            application.addLifeCycleHook("started", async () => {
                await autocleanEntities(this);
            })
        }

        application.destroyerStore.requireDestroyer(HAEntititesDestroyer, {
            plugin_id: plugin[HyperWrapper].id,
        });
    }

    tracked_entities = new Set<TDEntity<any>>();

    /** Transport that creates this app's entities in HA */
    readonly backend: EntityBackend;

    private readonly other_backends: Partial<Record<EntityBackendKind, EntityBackend>> = {};

    /** The backend named by an autoclean entry, to remove an entity it created (possibly before the `entities` option changed) */
    backendFor(kind: EntityBackendKind): EntityBackend {
        if (kind == this.backend.kind) return this.backend;
        return this.other_backends[kind] ||= this.createBackend(kind);
    }

    private createBackend(kind: EntityBackendKind): EntityBackend {
        switch (kind) {
            case "mqtt": {
                if (!this.plugin.mqttPlugin()) throw new Error(`MQTT entities need an MQTT plugin ('${this.plugin.config.mqtt_plugin || "mqtt"}' not found)`);
                const mqtt = MqttEntityBackend.forApplication(this.plugin.mqttPlugin(), () => this.plugin.mqttApi(), this.application);
                mqtt.connection; // Force MQTT cleanup to run after store cleanup
                return mqtt;
            }
            case "websocket":
                return WebsocketEntityBackend.forPlugin(this.plugin);
            default:
                throw new Error(`Unknown entity backend '${kind}'`);
        }
    }

    async registerEntity(entity: TDEntity<any>) {
        if (entity['_bound_store']) {
            throw new Error(`Entity ${entity.uuid} already registered!`)
        }

        assertEntityBackend(entity, this.backend);

        entity['_bound_store'] = this;
        logPluginClientMessage(this.plugin, "debug", `Registering entity '${entity.uuid}'`)

        entity['_disposers'].prepend(() => {
            this._untrackEntity(entity)
            entity['_bound_store'] = null;
        })

        this.tracked_entities.add(entity);
        this.plugin.entityEvents.emit('change', this.application);

        await entity['_register_in_ha']();
    }

    protected _untrackEntity(entity: TDEntity<any>) {
        this.tracked_entities.delete(entity);
        this.plugin.entityEvents.emit('change', this.application);
    }

    async cleanup() {
        // May not really be needed - marking the entities as `unavailable` will already be handled by the app status topic. All (current) event subscriptions are app-scoped
        const all_ents = [...this.tracked_entities];
        const unlink_proms = all_ents.map(ent => ent.unlink());
        await Promise.all(unlink_proms);
    }
}
