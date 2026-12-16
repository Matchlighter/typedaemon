import { action } from "mobx";
import { omitDiscoveryKeys } from "../general";
import { CommandHandlers, EntityClass, EntityOptionsCommon, EntityOptionsCommonW, ServiceValidators, WsServiceDecoders, definedProperties, discoveryPassOptions, requireFeature } from "./base";

export interface UpdateOptions extends EntityOptionsCommon, EntityOptionsCommonW {
    /** Device class, e.g. `firmware` */
    device_class?: string;
    /** Software/firmware title */
    title?: string;
    /** Brief release description (max 255 chars) */
    release_summary?: string;
    /** Link to full release notes */
    release_url?: string;
    /** Entity picture URL */
    entity_picture?: string;
    /** Decimal digits for progress display. HA default: 0 */
    display_precision?: number;
    /** If `false`, no command topic is advertised and HA will not offer installation. Default: true */
    installable?: boolean;
}

/** Fields of HA's JSON update state payload (all optional) */
export interface UpdateInfo {
    installed_version?: string;
    latest_version?: string;
    title?: string;
    release_summary?: string;
    release_url?: string;
    entity_picture?: string;
    in_progress?: boolean;
    /** 0-100; `null` resets progress */
    update_percentage?: number | null;
}

const INFO_KEYS = ["latest_version", "title", "release_summary", "release_url", "entity_picture", "in_progress", "update_percentage"] as const;

const PAYLOAD_INSTALL = "INSTALL";

type UpdateServices = {
    install: [];
}

/**
 * Update. Works with both entity backends. State is the installed version; the remaining `UpdateInfo` fields live in the
 * attributes. Install requests call `on_install`.
 * Over MQTT the `UpdateInfo` fields are published as top-level fields of the JSON state payload (HA reads them directly).
 */
export class TDUpdate extends EntityClass<string | undefined, UpdateServices, UpdateOptions> {
    /** The HA domain */
    static domain = "update";

    static { this._defaultAutocleaner(); }

    /** Set installed version and all other info at once */
    @action
    setInfo(info: UpdateInfo) {
        const { installed_version, ...rest } = info;
        this.setState(installed_version, rest);
    }

    protected service_validators(): ServiceValidators<UpdateServices> {
        return {
            ...super.service_validators(),
            install: () => requireFeature(this.options?.installable !== false, "install"),
        };
    }

    // #region MQTT encoding

    protected command_keys(): string[] {
        return this.options?.installable === false ? [] : super.command_keys();
    }

    protected getStateFields() {
        const f: Record<string, any> = { installed_version: this.state };
        for (const k of INFO_KEYS) if (this.state_attrs?.[k] !== undefined) f[k] = this.state_attrs[k];
        return f;
    }

    protected discovery_data() {
        const dd = super.discovery_data();
        // HA parses the JSON state payload (installed_version etc.) directly
        omitDiscoveryKeys(dd, "value_template");
        if (this.options?.installable === false) {
            omitDiscoveryKeys(dd, "command_topic");
        } else {
            dd.payload_install = PAYLOAD_INSTALL;
        }
        Object.assign(dd, discoveryPassOptions(this.options, [
            "device_class", "title", "release_summary", "release_url", "entity_picture", "display_precision",
        ]));
        return dd;
    }

    handle_command(payload: any) {
        if (payload == PAYLOAD_INSTALL) return this.invoke("install", []);
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties() {
        const o = this.options;
        const attrs = this.state_attrs ?? {};
        // Info from the app wins over the options, which only provide the initial values
        const info = (k: "title" | "release_summary" | "release_url" | "entity_picture") => attrs[k] ?? o?.[k] ?? null;
        return {
            ...super.ha_properties(),
            ...definedProperties({ device_class: o?.device_class, display_precision: o?.display_precision }),
            installed_version: this.state ?? null,
            latest_version: attrs.latest_version ?? null,
            title: info("title"),
            release_summary: info("release_summary"),
            release_url: info("release_url"),
            entity_picture: info("entity_picture"),
            update_percentage: attrs.update_percentage ?? null,
            // Like HA's MQTT update: progress follows `update_percentage` unless `in_progress` is given
            in_progress: attrs.in_progress ?? attrs.update_percentage != null,
            supported_features: o?.installable === false ? ["progress"] : ["progress", "install"],
        };
    }

    protected ws_services(): WsServiceDecoders<UpdateServices> {
        return {
            // HA's `version` / `backup` arguments aren't passed on: MQTT can't carry them
            install: () => [],
        };
    }

    // #endregion
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDUpdate extends CommandHandlers<UpdateServices> { }
