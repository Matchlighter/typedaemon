import { observable } from "mobx";
import type { EntityBackendKind } from "../backends";
import { BooleanEntityClass, CommandHandlers, EntityOptionsCommon, EntityOptionsCommonW, OptimisticUpdates, ServiceValidators, WsServiceDecoders, definedProperties, requireOneOf } from "./base";

export interface RemoteOptions extends EntityOptionsCommon, EntityOptionsCommonW {
    /** Activities the remote can run (`Watch TV`, ...). Enables `turn_on`'s `activity` and HA's `current_activity` */
    activity_list?: string[];
}

/** What a `send_command` is sent to and how often. Each is left out unless the caller of the HA service set it */
export interface RemoteSendCommandOptions {
    /** The device (of a hub's several) the commands are for */
    device?: string;
    /** How many times to send the commands. HA default: 1 */
    num_repeats?: number;
    /** Seconds between repeats. HA default: 0.4 */
    delay_secs?: number;
    /** Seconds to hold each press. HA default: 0 */
    hold_secs?: number;
}

/** What `learn_command` records. Each is left out unless the caller of the HA service set it */
export interface RemoteLearnCommandParams {
    device?: string;
    /** The names to learn the commands as */
    command?: string[];
    command_type?: "ir" | "rf";
    /** Learn an alternative (toggle) code of the command */
    alternative?: boolean;
    /** Seconds to wait for the command */
    timeout?: number;
}

type RemoteServices = {
    /** `activity` only with an `activity_list` */
    turn_on: [activity?: string];
    turn_off: [];
    send_command: [command: string[], options?: RemoteSendCommandOptions];
    learn_command: [params?: RemoteLearnCommandParams];
    delete_command: [command: string[], options?: { device?: string }];
}

/**
 * Remote (IR/RF blaster, universal remote, activity hub). State is on/off. Commands from HA call the matching `on_*`
 * handler; `turn_on`/`turn_off` are applied optimistically without one, `send_command` needs `on_send_command`. HA
 * offers `learn_command` and `delete_command` only if `on_learn_command` and `on_delete_command` are set when the
 * entity registers, and activities with the `activity_list` option (`current_activity` is the running one).
 *
 * HA's MQTT integration has no remote: always uses the `integration` entity backend, whatever the `entities`
 * option says.
 */
export class TDRemote extends BooleanEntityClass<RemoteServices, RemoteOptions> {
    /** The HA domain */
    static domain = "remote";
    /** @internal HA MQTT has no remote */
    static backend: EntityBackendKind = "websocket";

    static { this._defaultAutocleaner(); }

    /** The running activity (one of `activity_list`) */
    @observable accessor current_activity: string | undefined;

    protected optimistic_updates(): OptimisticUpdates<RemoteServices> {
        return {
            ...super.optimistic_updates(),
            turn_on: (activity) => {
                this.state = true;
                if (activity != null) this.current_activity = activity;
            },
            turn_off: () => { this.state = false },
        };
    }

    protected service_validators(): ServiceValidators<RemoteServices> {
        return {
            ...super.service_validators(),
            turn_on: (activity) => {
                if (activity != null) requireOneOf(activity, this.options?.activity_list, "activities");
            },
        };
    }

    protected validate_options() {
        super.validate_options();
        const list = this.options?.activity_list;
        if (list != null && (!Array.isArray(list) || list.some(a => typeof a != "string" || !a))) {
            throw new Error(`Remote '${this.uuid}': activity_list must be a list of non-empty strings`);
        }
    }

    // #region Websocket (integration) encoding

    protected ha_properties() {
        const list = this.options?.activity_list;
        const state = this.getState();
        const features = [
            ...(this.hasHandler("learn_command") ? ["learn_command"] : []),
            ...(this.hasHandler("delete_command") ? ["delete_command"] : []),
            ...(list?.length ? ["activity"] : []),
        ];
        return {
            ...super.ha_properties(),
            is_on: state ?? null,
            ...(list?.length ? { activity_list: list, current_activity: this.current_activity ?? null } : {}),
            supported_features: features,
        };
    }

    protected ws_services(): WsServiceDecoders<RemoteServices> {
        return {
            turn_on: ({ activity }) => activity == null ? [] : [String(activity)],
            turn_off: () => [],
            send_command: ({ command, device, num_repeats, delay_secs, hold_secs }) => [toList(command), definedProperties({ device, num_repeats, delay_secs, hold_secs })],
            learn_command: ({ device, command, command_type, alternative, timeout }) => [definedProperties({ device, command, command_type, alternative, timeout })],
            delete_command: ({ command, device }) => [toList(command), definedProperties({ device })],
        };
    }

    // #endregion
}

const toList = (command: unknown): string[] => Array.isArray(command) ? command.map(String) : command == null ? [] : [String(command)];

/** `on_<service>` handlers, called for commands from HA */
export interface TDRemote extends CommandHandlers<RemoteServices> { }
