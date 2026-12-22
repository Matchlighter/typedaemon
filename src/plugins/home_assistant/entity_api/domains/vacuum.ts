import { observable } from "mobx";
import { omitDiscoveryKeys } from "../general";
import { CommandHandlers, EntityClass, EntityOptionsCommon, MqttEntityOptions, MqttOptionsCommonW, OptimisticUpdates, ServiceValidators, WsServiceDecoders, discoveryPassOptions, parseJsonOrRaw, requireFeature, requireOneOf } from "./base";

/** State of a `vacuum` */
export type VacuumState = "cleaning" | "docked" | "paused" | "idle" | "returning" | "error";
/** Values HA's MQTT vacuum accepts in `supported_features` */
export type VacuumFeature = "start" | "stop" | "pause" | "return_home" | "status" | "locate" | "clean_spot" | "fan_speed" | "send_command";

type VacuumCommand = "start" | "pause" | "stop" | "return_to_base" | "clean_spot" | "locate";
const COMMANDS: VacuumCommand[] = ["start", "pause", "stop", "return_to_base", "clean_spot", "locate"];

export interface VacuumOptions extends EntityOptionsCommon, MqttEntityOptions<MqttOptionsCommonW> {
    /** Features to advertise. HA default: start, stop, return_home, status, clean_spot */
    supported_features?: VacuumFeature[];
    /** Available fan speeds. Enables `fan_speed` reporting and `set_fan_speed` commands */
    fan_speed_list?: string[];
    /** Enable the `send_command` topic */
    send_command?: boolean;
    payload_start?: string;
    payload_pause?: string;
    payload_stop?: string;
    payload_return_to_base?: string;
    payload_clean_spot?: string;
    payload_locate?: string;
}

type VacuumServices = {
    start: [];
    pause: [];
    stop: [];
    return_to_base: [];
    clean_spot: [];
    locate: [];
    set_fan_speed: [speed: string];
    send_command: [command: string, params?: Record<string, any>];
}

/** HA's default `supported_features` for vacuums */
const DEFAULT_FEATURES: VacuumFeature[] = ["start", "stop", "return_home", "clean_spot"];

/**
 * Vacuum (modern `state` schema only). Works with both entity backends. `state` is one of
 * cleaning/docked/paused/idle/returning/error. Commands call the matching `on_*` handler; `set_fan_speed` is applied
 * optimistically when no handler is set.
 * Over MQTT `fan_speed` is published with `state` as the JSON state payload.
 */
export class TDVacuum extends EntityClass<VacuumState, VacuumServices, VacuumOptions> {
    /** The HA domain */
    static domain = "vacuum";

    static { this._defaultAutocleaner(); }

    @observable accessor fan_speed: string | undefined;

    private get has_fan_speeds() { return !!this.options?.fan_speed_list?.length }

    protected optimistic_updates(): OptimisticUpdates<VacuumServices> {
        return {
            ...super.optimistic_updates(),
            set_fan_speed: (speed) => { this.fan_speed = speed },
        };
    }

    protected service_validators(): ServiceValidators<VacuumServices> {
        return {
            ...super.service_validators(),
            set_fan_speed: (speed) => requireOneOf(speed, this.options?.fan_speed_list, "fan speeds"),
            send_command: () => requireFeature(this.options?.send_command, "send_command"),
        };
    }

    /** Features to advertise: the option (or HA's default), without what the entity can't do (no fan speeds/send_command, deprecated `status`) */
    private get advertised_features(): VacuumFeature[] {
        return (this.options?.supported_features ?? DEFAULT_FEATURES).filter(f => {
            if (f == "fan_speed") return this.has_fan_speeds;
            if (f == "send_command") return !!this.options?.send_command;
            return f != "status";
        });
    }

    // #region MQTT encoding

    protected command_keys(): string[] {
        const keys = [...super.command_keys()];
        if (this.has_fan_speeds) keys.push("set_fan_speed");
        if (this.options?.send_command) keys.push("send_command");
        return keys;
    }

    protected getStateFields() {
        return this.has_fan_speeds ? { fan_speed: this.fan_speed } : {};
    }

    protected discovery_data() {
        const dd = super.discovery_data();
        // Modern schema reads the JSON state topic directly
        omitDiscoveryKeys(dd, "value_template");
        Object.assign(dd, discoveryPassOptions(this.options, [
            "supported_features",
            "fan_speed_list",
            "payload_start",
            "payload_pause",
            "payload_stop",
            "payload_return_to_base",
            "payload_clean_spot",
            "payload_locate",
        ]));
        return dd;
    }

    handle_command(payload: any, key?: string) {
        if (key == "command") {
            const cmd = COMMANDS.find(c => (this.options?.[`payload_${c}` as const] ?? c) == payload);
            if (cmd) return this.invoke(cmd, []);
        } else if (key == "set_fan_speed") {
            return this.invoke("set_fan_speed", [payload]);
        } else if (key == "send_command") {
            // Plain command string, or JSON `{"command": ..., ...params}`; malformed JSON is ignored
            const p = parseJsonOrRaw(payload);
            if (typeof p == "string") return this.invoke("send_command", [p]);
            if (typeof p?.command != "string") return;
            const { command, ...params } = p;
            return this.invoke("send_command", [command, params]);
        }
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties() {
        const props: Record<string, any> = {
            ...super.ha_properties(),
            activity: this.state ?? null,
            supported_features: this.advertised_features,
            fan_speed_list: this.options?.fan_speed_list ?? [],
        };
        if (this.has_fan_speeds) props.fan_speed = this.fan_speed ?? null;
        return props;
    }

    protected ws_services(): WsServiceDecoders<VacuumServices> {
        return {
            start: () => [],
            pause: () => [],
            stop: () => [],
            return_to_base: () => [],
            clean_spot: () => [],
            locate: () => [],
            set_fan_speed: ({ fan_speed }) => [fan_speed],
            // MQTT can only send object params
            send_command: ({ command, params }) => params && typeof params == "object" && !Array.isArray(params) ? [command, params] : [command],
        };
    }

    // #endregion
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDVacuum extends CommandHandlers<VacuumServices> { }
