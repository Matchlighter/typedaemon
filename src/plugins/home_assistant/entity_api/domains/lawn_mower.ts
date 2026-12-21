import { CommandHandlers, EntityOptionsCommon, EnumEntityClass, MqttEntityOptions, MqttOptionsCommonW, OptimisticUpdates, WsServiceDecoders } from "./base";
import { omitDiscoveryKeys } from "../general";

/** Activity of a `lawn_mower` */
export type LawnMowerActivity = "mowing" | "docked" | "paused" | "returning" | "idle" | "error";

const ACTIVITIES: readonly LawnMowerActivity[] = ["mowing", "docked", "paused", "returning", "idle", "error"];

export interface LawnMowerOptions extends EntityOptionsCommon, MqttEntityOptions<MqttOptionsCommonW> { }

type LawnMowerServices = {
    start_mowing: [];
    pause: [];
    dock: [];
    stop: [];
}

/** What HA's MQTT lawn mower reads as an unknown activity */
const PAYLOAD_NONE = "None";

/** Each command's MQTT command key (HA's `<command>_command_topic`); HA's payload is the command's name */
const COMMAND_KEYS = {
    start_mowing_command: "start_mowing",
    pause_command: "pause",
    dock_command: "dock",
    stop_command: "stop",
} as const;

/**
 * Lawn mower. `state` is the activity: mowing, docked, paused, returning, idle or error. Commands from HA call the
 * matching `on_*` handler; when a handler isn't set `start_mowing`, `pause` and `dock` are applied optimistically
 * (state set to mowing, paused, docked). HA offers `stop` only if `on_stop` is set when the entity registers (it has
 * no optimistic update). Works with both entity backends.
 */
export class TDLawnMower extends EnumEntityClass<LawnMowerActivity, LawnMowerServices, LawnMowerOptions> {
    /** The HA domain */
    static domain = "lawn_mower";

    static { this._defaultAutocleaner(); }

    protected get states() { return ACTIVITIES }
    protected get stateNoun() { return "activity" }

    protected optimistic_updates(): OptimisticUpdates<LawnMowerServices> {
        return {
            ...super.optimistic_updates(),
            start_mowing: () => { this.state = "mowing" },
            pause: () => { this.state = "paused" },
            dock: () => { this.state = "docked" },
        };
    }

    // #region MQTT encoding

    // No primary `command_topic` in HA's lawn_mower schema
    protected command_keys(): string[] {
        return Object.keys(COMMAND_KEYS).filter(k => k != "stop_command" || this.hasHandler("stop"));
    }

    protected discovery_data() {
        const dd = super.discovery_data();
        omitDiscoveryKeys(dd, "command_topic", "state_topic", "value_template");
        Object.assign(dd, this.stateField("activity_state_topic", "activity_value_template", "state"));
        return dd;
    }

    protected _serializeState(state: LawnMowerActivity) {
        return state ?? PAYLOAD_NONE;
    }

    handle_command(payload: any, key?: string) {
        const service = COMMAND_KEYS[key as keyof typeof COMMAND_KEYS];
        // HA sends the command's name
        if (service && payload == service) return this.invoke(service, []);
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties() {
        const features = ["start_mowing", "pause", "dock"];
        if (this.hasHandler("stop")) features.push("stop");
        return {
            ...super.ha_properties(),
            activity: this.getState() ?? null,
            supported_features: features,
        };
    }

    protected ws_services(): WsServiceDecoders<LawnMowerServices> {
        return {
            ...super.ws_services(),
            start_mowing: () => [],
            pause: () => [],
            dock: () => [],
            stop: () => [],
        };
    }

    // #endregion
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDLawnMower extends CommandHandlers<LawnMowerServices> { }
