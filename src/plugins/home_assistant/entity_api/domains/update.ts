import { action } from "mobx";
import { omitDiscoveryKeys } from "../general";
import { CommandHandlers, EntityClass, EntityOptionsCommon, MqttEntityOptions, MqttOptionsCommonW, ServiceValidators, WsServiceDecoders, definedProperties, discoveryPassOptions, requireFeature } from "./base";

export interface UpdateOptions extends EntityOptionsCommon, MqttEntityOptions<MqttOptionsCommonW> {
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
    /** Let HA's install dialog pick a version, passed to `on_install` as `version`. Websocket backend only: HA's MQTT update can't carry it. Default: false */
    specific_version?: boolean;
    /** Let HA's install dialog offer a backup first, passed to `on_install` as `backup`. Websocket backend only. Default: false */
    backup?: boolean;
}

/** Argument of `on_install`. Fields are only set when the entity's option enables them (and the backend is websocket) */
export interface UpdateInstallOptions {
    /** The version picked in HA (default: the latest) */
    version?: string;
    /** Whether the user asked for a backup first */
    backup?: boolean;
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
    install: [options?: UpdateInstallOptions];
}

/**
 * Update. Works with both entity backends. State is the installed version; the remaining `UpdateInfo` fields live in the
 * attributes. Install requests call `on_install(options?)`; with the `specific_version` / `backup` options (websocket backend only) `options` carries HA's chosen `version` / `backup`.
 * Over MQTT the `UpdateInfo` fields are published as top-level fields of the JSON state payload (HA reads them directly).
 */
export class TDUpdate extends EntityClass<string | undefined, UpdateServices, UpdateOptions> {
    /** The HA domain */
    static domain = "update";

    static websocket_only_options = ["specific_version", "backup"] as const;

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
        const installable = o?.installable !== false;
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
            supported_features: [
                "progress",
                ...(installable ? ["install"] : []),
                ...(installable && o?.specific_version ? ["specific_version"] : []),
                ...(installable && o?.backup ? ["backup"] : []),
            ],
        };
    }

    protected ws_services(): WsServiceDecoders<UpdateServices> {
        return {
            // HA only sends `version` / `backup` when the matching feature is advertised
            install: ({ version, backup }) => {
                const options: UpdateInstallOptions = {};
                if (this.options?.specific_version && version != null) options.version = String(version);
                if (this.options?.backup && backup != null) options.backup = !!backup;
                return Object.keys(options).length ? [options] : [];
            },
        };
    }

    // #endregion
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDUpdate extends CommandHandlers<UpdateServices> { }
