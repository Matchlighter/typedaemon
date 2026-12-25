import { TDEntity } from ".";
import type { HomeAssistantPlugin } from "../plugin";
import { ApplicationInstance } from "../../../hypervisor/application_instance";
import { logPluginClientMessage } from "../../../hypervisor/logging";
import { HyperWrapper } from "../../../hypervisor/managed_apps";
import { getOrCreateLocalData, peekLocalData } from "../../base";
import { retrying } from "../../../util";
import { type AutoCleanEntry, type Autocleaner, HAEntititesDestroyer, addLeftover, autocleanEntities, forgetLeftover, lastEntryOf, legacyEntryOf, leftoversOf, recordEntityBackend, removeLeftover, trackAutocleanEntity, untrackAutocleanEntity } from "./auto_cleaning";
import { entityCuid } from "./inspect";
import { EntityBackend, EntityBackendKind } from "./backends";
import { MqttEntityBackend } from "./backends/mqtt";
import { WebsocketEntityBackend } from "./backends/websocket";
import { TDAbstractEntity } from "./general";
import { TDBinarySensor } from "./domains/binary_sensor";

/** Values of the HA plugin's per-app `system_entities` setting (see `HomeAssistantAppConfig`) */
export type SystemEntitiesMode = "always" | "lazy" | false;

/** The app's `system_entities` setting for the HA plugin (default `"lazy"`). Throws on an unknown value */
export function systemEntitiesMode(plugin: HomeAssistantPlugin, app: ApplicationInstance): SystemEntitiesMode {
    const mode = plugin.appConfig(app)?.system_entities ?? "lazy";
    if (mode !== "always" && mode !== "lazy" && mode !== false) {
        throw new Error(`Unknown 'system_entities' value ${JSON.stringify(mode)} in app '${app.id}''s settings of plugin '${plugin[HyperWrapper].id}'; expected "always", "lazy" or false`);
    }
    return mode;
}

/** An entity's previous backend (see `EntityStore.switchedFrom`), with the entry that removes it from there */
type BackendSwitch = { kind: EntityBackendKind, entry: AutoCleanEntry, cleaner: Autocleaner };

/**
 * Attempts (the first included) at handing an entity over from its old backend (blocks registering it) and at removing
 * it from there afterwards (in the background; once these fail, the next app start tries again)
 */
export const SWITCH_ATTEMPTS = { handOver: 3, remove: 6 };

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

    private default_backend_kind?: EntityBackendKind;

    /**
     * Pick the backend of entities that don't need a specific one (see `HomeAssistantPlugin.entityBackendKind`). Once per
     * app run, so its entities stay on one backend.
     */
    private async resolveDefaultBackend() {
        this.default_backend_kind ??= await this.plugin.entityBackendKind();
    }

    /** Transport of entities that don't need a specific one (see `resolveDefaultBackend`, done on registering) */
    get backend(): EntityBackend {
        if (!this.default_backend_kind) throw new Error("The entity backend is picked on registering the app's first entity");
        return this.backendFor(this.default_backend_kind);
    }

    private readonly backends: Partial<Record<EntityBackendKind, EntityBackend>> = {};

    /**
     * The backend of a transport, created on first use (so an app needn't have MQTT unless something uses it). For
     * entities whose class names a transport, and for autoclean entries (created possibly before `entities` changed)
     */
    backendFor(kind: EntityBackendKind): EntityBackend {
        return this.backends[kind] ||= this.createBackend(kind);
    }

    private createBackend(kind: EntityBackendKind): EntityBackend {
        switch (kind) {
            case "mqtt": {
                if (!this.plugin.mqttPlugin()) throw new Error(`MQTT entities need an MQTT plugin ('${this.plugin.config.mqtt_plugin || "mqtt"}' not found)`);
                const mqtt = MqttEntityBackend.forApplication(this.plugin, this.application);
                mqtt.connection; // Force MQTT cleanup to run after store cleanup
                return mqtt;
            }
            case "websocket":
                return WebsocketEntityBackend.forPlugin(this.plugin);
            default:
                throw new Error(`Unknown entity backend '${kind}'`);
        }
    }

    /**
     * Create the entity in HA and track it. `auto_clean`: add it to the auto-clean registry (removed from HA if not
     * registered again on the next app start); registering without it takes it off; `"unchanged"` leaves it as it was
     */
    async registerEntity(entity: TDEntity<any>, { auto_clean = false }: { auto_clean?: boolean | "unchanged" } = {}) {
        if (entity['_bound_store']) {
            throw new Error(`Entity ${entity.uuid} already registered!`)
        }

        // Fail (before anything is bound) if the transport the entity's class needs isn't available
        const required: EntityBackendKind | undefined = entity.constructor['backend'];
        if (required) this.backendFor(required);
        else if (entity instanceof TDAbstractEntity) await this.resolveDefaultBackend(); // Helpers need no backend

        if (entity instanceof TDAbstractEntity && entity !== this.running_entity) await this.ensureSystemEntities();

        entity['_bound_store'] = this;
        logPluginClientMessage(this.plugin, "debug", `Registering entity '${entity.uuid}'`)

        entity['_disposers'].prepend(() => {
            this._untrackEntity(entity)
            entity['_bound_store'] = null;
        })

        this.tracked_entities.add(entity);
        this.plugin.entityEvents.emit('change', this.application);

        const switched_from = this.switchedFrom(entity);
        if (switched_from) await this.handOver(entity, switched_from);

        await entity['_register_in_ha']();

        const created = () => {
            if (switched_from) addLeftover(this, entity, switched_from.kind, switched_from.entry);
            recordEntityBackend(this, entity);
            this.removeLeftovers(entity);

            if (auto_clean == "unchanged") {
                // Leave the auto-clean registry as it is
            } else if (auto_clean) {
                trackAutocleanEntity(this, entity);
            } else {
                untrackAutocleanEntity(this, entity);
            }
        };

        // Until HA has the entity, what is recorded about it stays: it's still on its old backend, and removing it from
        // there now would delete the HA registry entry the new one is to take over
        const pending = (entity['backend'] as EntityBackend | undefined)?.whenCreated?.(entity as any);
        if (pending) void pending.then(() => { if (entity['_bound_store'] === this) created() });
        else created();
    }

    private running_entity?: TDBinarySensor;
    private system_entities_registration?: Promise<void>;

    /**
     * Give the app's service device an entity of its own, a diagnostic "Running" binary sensor (per the app's
     * `system_entities` setting; before its first entity by default): a device exists in HA only through its entities,
     * and devices connected through the app's device need it to exist (over MQTT, HA links them by identifier and drops
     * or stubs a missing parent). Auto-cleaned like a decorator's entity when registered while the app starts: removed
     * if not registered by the next start. Registered later (the app's first entity came after startup), its auto-clean
     * tracking is left as it was, so an app that registers entities after each start doesn't have it removed and
     * recreated every time.
     */
    ensureSystemEntities() {
        if (systemEntitiesMode(this.plugin, this.application) === false) return;
        return this.system_entities_registration ??= (async () => {
            const running = this.running_entity = new TDBinarySensor(`uuid:td-${this.application.uuid}-running`, {
                name: "Running",
                device_class: "running",
                entity_category: "diagnostic",
            });
            running.setState(true);
            await this.registerEntity(running, { auto_clean: this.application.state == "starting" ? true : "unchanged" });
        })().catch(ex => {
            logPluginClientMessage(this.plugin, "warn", "Couldn't create the diagnostic entity of the app's device, so HA may not link the devices connected through it:", ex);
        });
    }

    /**
     * The backend the entity was on before the app switched it to another one (`entities` option or its class), per the
     * backend registry (see `lastEntryOf`). An entity nothing is recorded about may be from before the registry, on MQTT:
     * it's taken as such while there's an MQTT plugin (clearing it there does nothing if it's new). Switching keeps the entity's HA identity (entity_id, customizations,
     * history): the old backend hands the HA registry entry over (or the new one takes it over when registering), and
     * only then is the entity removed from the old backend (a leftover till then, see `removeLeftovers`), which would
     * otherwise delete the entry (MQTT: clearing discovery).
     */
    private switchedFrom(entity: TDEntity<any>): BackendSwitch | undefined {
        const current: EntityBackend | undefined = entity['backend'];
        const previous = current && (lastEntryOf(this, entity) ?? (this.plugin.mqttPlugin() ? legacyEntryOf(this, entity) : undefined));
        const kind = previous?.cleaner.backend_of?.(previous.entry.cleaner_opts) as EntityBackendKind | undefined;
        return kind && kind != current.kind ? { kind, ...previous } : undefined;
    }

    private async handOver(entity: TDEntity<any>, from: BackendSwitch) {
        let backend: EntityBackend;
        try {
            backend = this.backendFor(from.kind);
        } catch {
            // Gone (eg no MQTT plugin any more): nothing to hand over from. Removing the entity from there logs it
            return;
        }
        if (!backend.handOver) return;
        await retrying(() => backend.handOver(entity as any, entity['backend'].kind), {
            attempts: SWITCH_ATTEMPTS.handOver,
            onError: (ex, retryIn) => {
                const then = retryIn !== undefined ? `retrying in ${retryIn / 1000} s` : "HA will create it anew";
                logPluginClientMessage(this.plugin, "warn", `Couldn't hand entity '${entity.uuid}' over from the ${from.kind} backend (${then}):`, ex);
            },
        });
    }

    /**
     * Remove the entity from the backends it was switched away from (its leftovers), retrying in the background until the
     * entity unlinks. A leftover stays recorded until removed, so a later start tries again, whatever backend the entity
     * is on by then: left behind, the old backend could recreate the entity in HA (MQTT: retained discovery, eg after HA's
     * MQTT reconnects or restarts) as a duplicate. A leftover on the entity's current backend (switched back before it
     * was removed) is its live copy again: forgotten, not removed.
     */
    private removeLeftovers(entity: TDEntity<any>) {
        const current: EntityBackendKind | undefined = entity['backend']?.kind;
        if (!current) return; // Not created through a backend (input helpers): never switched
        const cuid = entityCuid(entity as any);
        const leftovers = leftoversOf(this, cuid);
        if (!leftovers.length) return;
        const unlinked = new AbortController();
        entity['_disposers'].append(() => unlinked.abort());
        for (const leftover of leftovers) {
            const { kind } = leftover;
            if (kind == current) {
                forgetLeftover(this, cuid, kind);
                continue;
            }
            void retrying(() => removeLeftover(this, cuid, leftover), {
                attempts: SWITCH_ATTEMPTS.remove,
                signal: unlinked.signal,
                onError: (ex, retryIn) => {
                    const then = retryIn !== undefined ? `retrying in ${retryIn / 1000} s` : "retrying when the app next starts";
                    logPluginClientMessage(this.plugin, "warn", `Couldn't remove entity '${entity.uuid}' from the ${kind} backend after switching backends (${then}):`, ex);
                },
            });
        }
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
