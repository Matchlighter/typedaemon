import { comparer, reaction, untracked } from "mobx";

import { toMs, type Duration } from "../../common/duration";
import { saveGeneratedTypes } from "../../common/generate_tsconfig";
import { SlidingWindowCounter } from "../../common/rate_window";
import { HyperWrapper } from "../../hypervisor/managed_apps";
import type { HassServiceTarget } from "home-assistant-js-websocket";

import type { HomeAssistantPlugin } from "./plugin";

/**
 * Entity IDs of the user's Home Assistant, keyed by entity ID.
 *
 * Empty here; augmented by the `.d.ts` that the HA plugin generates from the live entity list.
 */
export interface HassEntityIdRegistry { }

/** @internal */
export type KnownHassEntityIds = keyof HassEntityIdRegistry & string;

/** All known entity IDs (any `string` until entity types have been generated) */
export type HassEntityIds = [KnownHassEntityIds] extends [never] ? string : KnownHassEntityIds;

/** Known entity IDs of domain `D` (any `D.*` until entity types have been generated) */
export type HassEntityIdsOf<D extends string> = [KnownHassEntityIds] extends [never] ? `${D}.${string}` : Extract<KnownHassEntityIds, `${D}.${string}`>;

/** An entity ID; known IDs are suggested, but any string is accepted (eg for entities excluded from generation) */
export type HassEntityIdLike = HassEntityIds | (string & {});

/** `HassServiceTarget`, with entity IDs suggested */
export type HassEntityServiceTarget = Omit<HassServiceTarget, "entity_id"> & {
    /** One or more entity IDs */
    entity_id?: HassEntityIdLike | HassEntityIdLike[]
};

/** A record keyed by entity ID. Known IDs are suggested (with their generated docs), but any string may be used */
export type HassEntityRecord<V> = { readonly [K in keyof HassEntityIdRegistry]: V } & { readonly [entity_id: string]: V };

/** Known `alarm_control_panel` entity IDs (any `alarm_control_panel.*` until entity types have been generated) */
export type HassAlarmControlPanelIds = HassEntityIdsOf<"alarm_control_panel">;
/** Known `automation` entity IDs (any `automation.*` until entity types have been generated) */
export type HassAutomationIds = HassEntityIdsOf<"automation">;
/** Known `binary_sensor` entity IDs (any `binary_sensor.*` until entity types have been generated) */
export type HassBinarySensorIds = HassEntityIdsOf<"binary_sensor">;
/** Known `button` entity IDs (any `button.*` until entity types have been generated) */
export type HassButtonIds = HassEntityIdsOf<"button">;
/** Known `calendar` entity IDs (any `calendar.*` until entity types have been generated) */
export type HassCalendarIds = HassEntityIdsOf<"calendar">;
/** Known `camera` entity IDs (any `camera.*` until entity types have been generated) */
export type HassCameraIds = HassEntityIdsOf<"camera">;
/** Known `climate` entity IDs (any `climate.*` until entity types have been generated) */
export type HassClimateIds = HassEntityIdsOf<"climate">;
/** Known `counter` entity IDs (any `counter.*` until entity types have been generated) */
export type HassCounterIds = HassEntityIdsOf<"counter">;
/** Known `cover` entity IDs (any `cover.*` until entity types have been generated) */
export type HassCoverIds = HassEntityIdsOf<"cover">;
/** Known `date` entity IDs (any `date.*` until entity types have been generated) */
export type HassDateIds = HassEntityIdsOf<"date">;
/** Known `datetime` entity IDs (any `datetime.*` until entity types have been generated) */
export type HassDateTimeIds = HassEntityIdsOf<"datetime">;
/** Known `device_tracker` entity IDs (any `device_tracker.*` until entity types have been generated) */
export type HassDeviceTrackerIds = HassEntityIdsOf<"device_tracker">;
/** Known `event` entity IDs (any `event.*` until entity types have been generated) */
export type HassEventIds = HassEntityIdsOf<"event">;
/** Known `fan` entity IDs (any `fan.*` until entity types have been generated) */
export type HassFanIds = HassEntityIdsOf<"fan">;
/** Known `group` entity IDs (any `group.*` until entity types have been generated) */
export type HassGroupIds = HassEntityIdsOf<"group">;
/** Known `humidifier` entity IDs (any `humidifier.*` until entity types have been generated) */
export type HassHumidifierIds = HassEntityIdsOf<"humidifier">;
/** Known `image` entity IDs (any `image.*` until entity types have been generated) */
export type HassImageIds = HassEntityIdsOf<"image">;
/** Known `input_boolean` entity IDs (any `input_boolean.*` until entity types have been generated) */
export type HassInputBooleanIds = HassEntityIdsOf<"input_boolean">;
/** Known `input_button` entity IDs (any `input_button.*` until entity types have been generated) */
export type HassInputButtonIds = HassEntityIdsOf<"input_button">;
/** Known `input_datetime` entity IDs (any `input_datetime.*` until entity types have been generated) */
export type HassInputDateTimeIds = HassEntityIdsOf<"input_datetime">;
/** Known `input_number` entity IDs (any `input_number.*` until entity types have been generated) */
export type HassInputNumberIds = HassEntityIdsOf<"input_number">;
/** Known `input_select` entity IDs (any `input_select.*` until entity types have been generated) */
export type HassInputSelectIds = HassEntityIdsOf<"input_select">;
/** Known `input_text` entity IDs (any `input_text.*` until entity types have been generated) */
export type HassInputTextIds = HassEntityIdsOf<"input_text">;
/** Known `lawn_mower` entity IDs (any `lawn_mower.*` until entity types have been generated) */
export type HassLawnMowerIds = HassEntityIdsOf<"lawn_mower">;
/** Known `light` entity IDs (any `light.*` until entity types have been generated) */
export type HassLightIds = HassEntityIdsOf<"light">;
/** Known `lock` entity IDs (any `lock.*` until entity types have been generated) */
export type HassLockIds = HassEntityIdsOf<"lock">;
/** Known `media_player` entity IDs (any `media_player.*` until entity types have been generated) */
export type HassMediaPlayerIds = HassEntityIdsOf<"media_player">;
/** Known `notify` entity IDs (any `notify.*` until entity types have been generated) */
export type HassNotifyIds = HassEntityIdsOf<"notify">;
/** Known `number` entity IDs (any `number.*` until entity types have been generated) */
export type HassNumberIds = HassEntityIdsOf<"number">;
/** Known `person` entity IDs (any `person.*` until entity types have been generated) */
export type HassPersonIds = HassEntityIdsOf<"person">;
/** Known `remote` entity IDs (any `remote.*` until entity types have been generated) */
export type HassRemoteIds = HassEntityIdsOf<"remote">;
/** Known `scene` entity IDs (any `scene.*` until entity types have been generated) */
export type HassSceneIds = HassEntityIdsOf<"scene">;
/** Known `schedule` entity IDs (any `schedule.*` until entity types have been generated) */
export type HassScheduleIds = HassEntityIdsOf<"schedule">;
/** Known `script` entity IDs (any `script.*` until entity types have been generated) */
export type HassScriptIds = HassEntityIdsOf<"script">;
/** Known `select` entity IDs (any `select.*` until entity types have been generated) */
export type HassSelectIds = HassEntityIdsOf<"select">;
/** Known `sensor` entity IDs (any `sensor.*` until entity types have been generated) */
export type HassSensorIds = HassEntityIdsOf<"sensor">;
/** Known `siren` entity IDs (any `siren.*` until entity types have been generated) */
export type HassSirenIds = HassEntityIdsOf<"siren">;
/** Known `sun` entity IDs (any `sun.*` until entity types have been generated) */
export type HassSunIds = HassEntityIdsOf<"sun">;
/** Known `switch` entity IDs (any `switch.*` until entity types have been generated) */
export type HassSwitchIds = HassEntityIdsOf<"switch">;
/** Known `text` entity IDs (any `text.*` until entity types have been generated) */
export type HassTextIds = HassEntityIdsOf<"text">;
/** Known `time` entity IDs (any `time.*` until entity types have been generated) */
export type HassTimeIds = HassEntityIdsOf<"time">;
/** Known `timer` entity IDs (any `timer.*` until entity types have been generated) */
export type HassTimerIds = HassEntityIdsOf<"timer">;
/** Known `todo` entity IDs (any `todo.*` until entity types have been generated) */
export type HassTodoIds = HassEntityIdsOf<"todo">;
/** Known `update` entity IDs (any `update.*` until entity types have been generated) */
export type HassUpdateIds = HassEntityIdsOf<"update">;
/** Known `vacuum` entity IDs (any `vacuum.*` until entity types have been generated) */
export type HassVacuumIds = HassEntityIdsOf<"vacuum">;
/** Known `valve` entity IDs (any `valve.*` until entity types have been generated) */
export type HassValveIds = HassEntityIdsOf<"valve">;
/** Known `water_heater` entity IDs (any `water_heater.*` until entity types have been generated) */
export type HassWaterHeaterIds = HassEntityIdsOf<"water_heater">;
/** Known `weather` entity IDs (any `weather.*` until entity types have been generated) */
export type HassWeatherIds = HassEntityIdsOf<"weather">;
/** Known `zone` entity IDs (any `zone.*` until entity types have been generated) */
export type HassZoneIds = HassEntityIdsOf<"zone">;

/** `entity_types` options of the `home_assistant` plugin config */
export interface EntityTypesConfig {
    /** Only include entities with at least one of these labels (by label ID or name) */
    labels?: string[];

    /** Minimum time between regenerations. Duration string (eg `"30s"`) or milliseconds. Default `"30s"` */
    min_interval?: Duration;

    /**
     * Guard against entity churn: if more than `count` regenerations occur within `window`, a warning is raised and
     * generation is paused until the rate drops. Defaults to 10 per `"15m"`.
     */
    rate_limit?: {
        /** Most regenerations per `window` */
        count?: number;
        /** Duration string (eg `"15m"`) or milliseconds */
        window?: Duration;
    };

    /** Create a Home Assistant persistent notification while generation is paused. Default `true` */
    notify?: boolean;
}

interface EntityIdEntry {
    entity_id: string;
    /** JSDoc lines */
    docs: string[];
}

function describeEntity(plugin: HomeAssistantPlugin, entity_id: string, reg?: HomeAssistantPlugin["entities"][string]) {
    // Attributes are read untracked, so that state changes don't trigger a recompute (they're picked up on the next one)
    const attrs = untracked(() => plugin.state[entity_id]?.attributes) || {};
    const name = attrs.friendly_name || reg?.name || reg?.original_name;

    const docs: string[] = [];
    if (name) docs.push(`**${name}**`, "");
    const details: [string, any][] = [
        ["Area", reg?.area?.name],
        ["Device", reg?.device && (reg.device.name_by_user || reg.device.name)],
        ["Integration", reg?.platform],
        ["Labels", reg?.labels?.map(l => l.name).join(", ")],
        ["Device class", attrs.device_class],
        ["Unit", attrs.unit_of_measurement],
    ];
    for (const [k, v] of details) {
        if (v) docs.push(`- ${k}: ${v}`);
    }
    return docs;
}

/**
 * List the entities to include in the generated types, sorted by entity ID
 * @internal
 */
export function collectEntities(plugin: HomeAssistantPlugin, config: EntityTypesConfig): EntityIdEntry[] {
    let entity_ids = Object.values(plugin.state).map(s => s.entity_id);
    const registry = new Map(Object.values(plugin.entities).map(e => [e.entity_id, e]));

    if (config.labels?.length) {
        const wanted = new Set(config.labels);
        const label_ids = new Set(Object.values(plugin.labels).filter(l => wanted.has(l.label_id) || wanted.has(l.name)).map(l => l.label_id));
        entity_ids = entity_ids.filter(id => registry.get(id)?.label_ids?.some(l => label_ids.has(l)));
    }

    return entity_ids.sort().map(entity_id => ({
        entity_id,
        docs: describeEntity(plugin, entity_id, registry.get(entity_id)),
    }));
}

/** @internal */
export function generateEntityTypes(entities: EntityIdEntry[]) {
    const lines: string[] = [];
    for (const { entity_id, docs } of entities) {
        if (docs.length) {
            lines.push(`        /**`);
            for (const d of docs) lines.push(`         * ${String(d).replaceAll("*/", "*\\/")}`.trimEnd());
            lines.push(`         */`);
        }
        lines.push(`        ${JSON.stringify(entity_id)}: true;`);
    }
    return [
        "// Generated by TypeDaemon. Do not edit.",
        // Makes this file a module, so the `declare module` below augments rather than declares
        `export {};`,
        `declare module "@td" {`,
        `    interface HassEntityIdRegistry {`,
        ...lines,
        `    }`,
        `}`,
        "",
    ].join("\n");
}

const ISSUE_KEY = "entity_types";

/**
 * Keep the generated entity types in sync with Home Assistant's entities.
 *
 * Returns a disposer.
 * @internal
 */
export function syncEntityTypes(plugin: HomeAssistantPlugin, config: EntityTypesConfig) {
    const instance = plugin[HyperWrapper];
    const notification_id = `typedaemon_entity_types_${instance.id}`;
    const notify = config.notify ?? true;

    const max_count = config.rate_limit?.count ?? 10;
    const window = config.rate_limit?.window ?? "15m";
    const counter = new SlidingWindowCounter(toMs(window));

    let pending: EntityIdEntry[] = null;
    let paused = false;
    let resume_timer: ReturnType<typeof setTimeout>;

    const callService = (service: string, data: any) => plugin.callService(service, data).catch((ex) => {
        instance.logMessage("warn", `Failed to call ${service}:`, ex);
    });

    instance.clearIssue(ISSUE_KEY);
    if (notify) callService("persistent_notification.dismiss", { notification_id });

    /** Write the latest entities, unless regenerations are over the rate limit */
    const flush = async () => {
        clearTimeout(resume_timer);

        if (counter.count() > max_count) {
            if (!paused) {
                paused = true;
                const message = `Home Assistant entities changed more than ${max_count} times within ${window}; entity type generation (plugin "${instance.id}") is paused until the rate drops`;
                instance.logMessage("warn", message);
                instance.raiseIssue(ISSUE_KEY, "warn", message);
                if (notify) callService("persistent_notification.create", { notification_id, title: "TypeDaemon", message });
            }
            resume_timer = setTimeout(flush, counter.timeUntilAtMost(max_count));
            return;
        }

        if (paused) {
            paused = false;
            instance.logMessage("info", `Entity change rate has dropped; resuming entity type generation`);
            instance.clearIssue(ISSUE_KEY);
            if (notify) callService("persistent_notification.dismiss", { notification_id });
        }

        if (!pending) return;
        const entities = pending;
        pending = null;
        try {
            await saveGeneratedTypes(instance.hypervisor, `ha_entities.${instance.id}`, generateEntityTypes(entities));
        } catch (ex) {
            instance.logMessage("warn", `Failed to write entity types:`, ex);
        }
    }

    const dispose = reaction(
        () => plugin._synced_store.isInitialized ? collectEntities(plugin, config) : null,
        (entities) => {
            if (!entities) return;
            counter.record();
            pending = entities;
            flush();
        },
        { fireImmediately: true, delay: toMs(config.min_interval ?? "30s"), equals: comparer.structural },
    );

    return () => {
        dispose();
        clearTimeout(resume_timer);
    };
}
