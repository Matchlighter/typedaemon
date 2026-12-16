import type { TDAbstractEntity } from "../general";

/** Name of an entity transport. Persisted in autoclean entries; entries without one predate backends and are `"mqtt"` */
export type EntityBackendKind = "mqtt" | "websocket";

/** Backend assumed for autoclean entries persisted before entries recorded one */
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
}

/** Values of the HA plugin's `entities` option */
export type EntitiesOption = "mqtt" | "integration";

/** The backend the HA plugin's `entities` option selects (default MQTT) */
export function backendKindForOption(option: EntitiesOption | undefined): EntityBackendKind {
    switch (option ?? "mqtt") {
        case "mqtt": return "mqtt";
        case "integration": return "websocket";
        default: throw new Error(`Unknown 'entities' option '${option}' of the Home Assistant plugin; expected 'mqtt' or 'integration'`);
    }
}

/**
 * Throw if the entity's class requires (`static backend`) another backend than `backend`: classes with a single
 * encoding can't silently half-work on the other transport.
 */
export function assertEntityBackend(entity: object, backend: EntityBackend) {
    const required: EntityBackendKind | undefined = (entity.constructor as any).backend;
    if (required && required != backend.kind) {
        const option = required == "websocket" ? "integration" : required;
        throw new Error(`${entity.constructor.name} '${(entity as any).uuid}' requires the '${option}' entity backend, but this Home Assistant plugin uses '${backend.kind == "websocket" ? "integration" : backend.kind}' (its 'entities' option)`);
    }
}
