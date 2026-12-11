import { generate } from "ha-typegen/generate";
import type { HassEntityServiceTarget, HassLabelRefLike, HassServiceCall, HassServiceRegistry, HassSnapshot } from "ha-typegen";
import type { HassServices } from "home-assistant-js-websocket";
import { observable, reaction, untracked } from "mobx";

import { toMs, type Duration } from "../../common/duration";
import { saveGeneratedTypes } from "../../common/generate_tsconfig";
import { SlidingWindowCounter } from "../../common/rate_window";
import { HyperWrapper } from "../../hypervisor/managed_apps";

import type { HomeAssistantPlugin } from "./plugin";
import { labelRefEntries, resolveRegistryRefs } from "./refs";

// Entity/area/floor/label/service types live in ha-typegen; the generated `.d.ts` augments its registries
export type * from "ha-typegen";

/**
 * Args of `callService` for service `S`: typed (see `HassServiceCall`) for generated services; untyped data and target
 * for any other service name, including a plain `string` (eg computed) or before service types are generated.
 */
export type ServiceCallArgs<S extends string> = S extends keyof HassServiceRegistry
    ? HassServiceCall<S>
    : [service: S, data?: Record<string, unknown>, target?: HassEntityServiceTarget];

/** `entity_types` options of the `home_assistant` plugin config */
export interface EntityTypesConfig {
    /** Only include entities with at least one of these labels (by ID or name; `id:` / `name:` force one) */
    labels?: HassLabelRefLike[];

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

    /**
     * Generate service types (`HassServiceRegistry`), which type `callService`'s service name, data and target.
     * Default `true`
     */
    services?: boolean;

    /** Only generate types for the services of these domains (eg `["light", "notify"]`). Default: all */
    service_domains?: string[];
}

type ResolvedEntityTypesConfig = Omit<EntityTypesConfig, "rate_limit" | "notify" | "services" | "min_interval"> &
    Required<Pick<EntityTypesConfig, "notify" | "services" | "min_interval">> & {
        rate_limit: Required<EntityTypesConfig["rate_limit"]>;
    };

/** `config` with defaults filled in */
function resolveConfig(config: EntityTypesConfig): ResolvedEntityTypesConfig {
    return {
        ...config,
        min_interval: config.min_interval ?? "30s",
        rate_limit: { count: config.rate_limit?.count ?? 10, window: config.rate_limit?.window ?? "15m" },
        notify: config.notify ?? true,
        services: config.services ?? true,
    };
}

/**
 * The plugin's (reactive, already loaded) registries as a ha-typegen snapshot. Registry fields are read tracked, so a
 * reaction over this reruns when they change; states are read untracked (except which entities exist), so state and
 * attribute changes are picked up on the next regeneration rather than triggering one.
 */
function pluginSnapshot(plugin: HomeAssistantPlugin, services: HassServices): HassSnapshot {
    return {
        states: Object.values(plugin.state).map(s => untracked(() => ({
            entity_id: s.entity_id,
            state: s.state,
            attributes: { ...s.attributes },
            last_changed: s.last_changed,
            last_updated: s.last_updated,
            context: s.context,
        }))),
        entities: Object.values(plugin.entities).map(e => ({
            entity_id: e.entity_id,
            name: e.name ?? null,
            original_name: e.original_name ?? null,
            platform: e.platform,
            device_id: e.device_id ?? null,
            area_id: e.area_id ?? null,
            labels: e.label_ids ?? [],
            // Not modelled by the store (the registry list it syncs from omits disabled entities)
            disabled_by: null,
            hidden_by: null,
            entity_category: null,
        })),
        devices: Object.values(plugin.devices).map(d => ({
            id: d.id,
            name: d.name ?? null,
            name_by_user: d.name_by_user ?? null,
            area_id: d.area_id ?? null,
            labels: d.label_ids ?? [],
            disabled_by: d.disabled_by ?? null,
        })),
        areas: Object.values(plugin.areas).map(a => ({
            area_id: a.area_id,
            name: a.name,
            aliases: a.aliases ?? [],
            floor_id: a.floor_id ?? null,
        })),
        floors: Object.values(plugin.floors).map(f => ({
            floor_id: f.floor_id,
            name: f.name,
            aliases: f.aliases ?? [],
            level: f.level ?? null,
        })),
        labels: Object.values(plugin.labels).map(l => ({
            label_id: l.label_id,
            name: l.name,
            description: l.description ?? null,
        })),
        services,
    };
}

/** The `.d.ts` text for the plugin's current entities/registries/services */
function generateEntityTypes(plugin: HomeAssistantPlugin, services: HassServices, config: ResolvedEntityTypesConfig) {
    return generate(pluginSnapshot(plugin, services), {
        // ha-typegen matches label IDs and names, but not `id:` / `name:` refs
        labels: config.labels && resolveRegistryRefs(config.labels, labelRefEntries(plugin.labels)),
        services: config.services,
        serviceDomains: config.service_domains,
        // Unknown entity IDs/refs stay accepted, as they always have been in TD
        loose: true,
    });
}

const ISSUE_KEY = "entity_types";

/**
 * Keep the generated entity types in sync with Home Assistant's entities.
 *
 * Returns a disposer.
 * @internal
 */
export function syncEntityTypes(plugin: HomeAssistantPlugin, user_config: EntityTypesConfig) {
    const config = resolveConfig(user_config);
    const instance = plugin[HyperWrapper];
    const notification_id = `typedaemon_entity_types_${instance.id}`;
    const { notify, rate_limit: { count: max_count, window } } = config;
    const counter = new SlidingWindowCounter(toMs(window));

    let pending: string = null;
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
        const text = pending;
        pending = null;
        try {
            await saveGeneratedTypes(instance.hypervisor, `ha_entities.${instance.id}`, text);
        } catch (ex) {
            instance.logMessage("warn", `Failed to write entity types:`, ex);
        }
    }

    // HA's services (kept current through service_registered/service_removed); `null` until loaded
    const services = observable.box<HassServices>(null, { deep: false });
    const with_services = config.services;
    const unsubscribeServices = with_services ? plugin.subscribeServices(s => services.set(s)) : null;
    const servicesReady = () => !with_services || !!services.get();

    const dispose = reaction(
        () => plugin._synced_store.isInitialized && servicesReady() ? generateEntityTypes(plugin, services.get() ?? {}, config) : null,
        (text) => {
            if (!text) return;
            counter.record();
            pending = text;
            flush();
        },
        { fireImmediately: true, delay: toMs(config.min_interval) },
    );

    return () => {
        dispose();
        unsubscribeServices?.();
        clearTimeout(resume_timer);
    };
}
