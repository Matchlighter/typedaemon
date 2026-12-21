import type { LogLevel } from "../../../../hypervisor/logging";
import type { TDAbstractEntity } from "../general";

/** Name of an entity transport. Persisted in autoclean entries; entries without one predate backends and are `"mqtt"` */
export type EntityBackendKind = "mqtt" | "websocket";

/** Backend assumed for autoclean entries persisted before entries recorded one (unless the class has a fixed backend) */
export const LEGACY_ENTITY_BACKEND: EntityBackendKind = "mqtt";

/**
 * Transport that creates an entity in HA and keeps it in sync. Owned by the app's `EntityStore`; the entity holds the
 * transport-neutral model and its per-backend encoding, the backend moves it over the wire.
 */
export interface EntityBackend {
    readonly kind: EntityBackendKind;

    /**
     * Create the entity in HA (or take over an existing one), route HA's commands to it, mark it available and push
     * state changes until the entity's disposers run.
     */
    register(entity: TDAbstractEntity<any>): Promise<void>;

    /** Send the entity's config to HA again (eg after changing options) */
    reconfigure(entity: TDAbstractEntity<any>): Promise<void>;

    /** Send a state snapshot (in the backend's encoding) to HA */
    pushState(entity: TDAbstractEntity<any>, snapshot: any): void | Promise<void>;

    markAvailable(entity: TDAbstractEntity<any>): Promise<void>;
    markUnavailable(entity: TDAbstractEntity<any>): Promise<void>;

    /**
     * Remove the entity from HA. Also used by autoclean with an unregistered entity rebuilt from its autoclean entry,
     * so it may only rely on the entity's identity (uuid, domain) and encoding, not on live state or a registration.
     */
    destroy(entity: TDAbstractEntity<any>): Promise<void>;

    /**
     * The app switched the entity from this backend to `to`: before it registers there, hand its HA registry entry
     * (entity_id, user customizations) over to `to`'s HA platform, unless that platform takes it over by itself. The
     * entity is then removed from this backend (autoclean entry) once registered on `to`.
     */
    handOver?(entity: TDAbstractEntity<any>, to: EntityBackendKind): Promise<void>;
}

/** The entity's options that only backend `kind` reads: MQTT's are under `mqtt`; an entity class names its websocket-only ones */
function backendOnlyOptions(kind: EntityBackendKind, entity: TDAbstractEntity<any>): string[] {
    const options: Record<string, any> = entity["options"] ?? {};
    if (kind == "mqtt") {
        const mqtt = options.mqtt ?? {};
        return Object.keys(mqtt).filter(k => mqtt[k] !== undefined).map(k => `mqtt.${k}`);
    }
    const ws_only = (entity.constructor as typeof TDAbstractEntity).websocket_only_options ?? [];
    return ws_only.filter(k => options[k] !== undefined);
}

/** Backend names as the user knows them (the `entities` option) */
const BACKEND_LABEL: Record<EntityBackendKind, string> = { mqtt: "MQTT", websocket: "integration" };

/**
 * Warn about the entity's options that backend `kind` ignores (those only another backend reads), and about MQTT
 * options given at the top level (deprecated: see `LegacyMqttOptions`)
 */
export function warnIgnoredOptions(kind: EntityBackendKind, entity: TDAbstractEntity<any>, log: (level: LogLevel, ...args: any[]) => void) {
    const legacy: readonly string[] = (entity as any).legacy_mqtt_options ?? [];
    if (legacy.length) {
        log("warn", `Entity '${entity.uuid}': MQTT options at the top level are deprecated and will stop working in the next release; move them under \`mqtt\`: ${legacy.join(", ")}`);
    }
    for (const other of Object.keys(BACKEND_LABEL) as EntityBackendKind[]) {
        if (other == kind) continue;
        const ignored = backendOnlyOptions(other, entity);
        if (ignored.length) {
            log("warn", `Entity '${entity.uuid}' has ${BACKEND_LABEL[other]}-only options, ignored by the ${BACKEND_LABEL[kind]} entity backend: ${ignored.join(", ")}`);
        }
    }
}

/** Values of the HA plugin's `entities` option */
export type EntitiesOption = "mqtt" | "integration";

/** What is set up for each backend, for picking one when the `entities` option is left out */
export interface EntityBackendAvailability {
    /** HA's MQTT integration is loaded and TypeDaemon has the MQTT plugin */
    mqtt: boolean;
    /** The TypeDaemon integration is set up in HA */
    integration: boolean;
}

/**
 * The backend the HA plugin's `entities` option selects. Left out: MQTT if it's set up, else the integration if it's
 * set up, else an error (`available` is only needed then). The integration will come first once it becomes the default.
 */
export function backendKindForOption(option: EntitiesOption | undefined, available?: EntityBackendAvailability): EntityBackendKind {
    switch (option) {
        case "mqtt": return "mqtt";
        case "integration": return "websocket";
        case undefined: {
            const { mqtt, integration } = available ?? { mqtt: false, integration: false };
            if (mqtt) return "mqtt";
            if (integration) return "websocket";
            throw new Error("No entity backend is set up: either add the MQTT plugin to TypeDaemon and the MQTT integration to Home Assistant, or set up the TypeDaemon integration in Home Assistant (or pick one with the Home Assistant plugin's 'entities' option)");
        }
        default: throw new Error(`Unknown 'entities' option '${option}' of the Home Assistant plugin; expected 'mqtt' or 'integration'`);
    }
}
