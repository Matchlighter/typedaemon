import { CommandHandlers, EntityClass, EntityOptionsCommon, InvalidServiceCall, MqttEntityOptions, MqttOptionsCommonW, OptimisticUpdates, ServiceValidators, WsServiceDecoders, discoveryPassOptions, parseJsonOrRaw, requireFeature } from "./base";

/** State of an `alarm_control_panel` */
export type AlarmState =
    | "disarmed" | "armed_home" | "armed_away" | "armed_night" | "armed_vacation" | "armed_custom_bypass"
    | "pending" | "triggered" | "arming" | "disarming";

/** An arming mode/feature an `alarm_control_panel` supports */
export type AlarmFeature = "arm_home" | "arm_away" | "arm_night" | "arm_vacation" | "arm_custom_bypass" | "trigger";

export interface AlarmControlPanelOptions extends EntityOptionsCommon, MqttEntityOptions<MqttOptionsCommonW> {
    /** Features to offer in HA. HA default: all */
    supported_features?: AlarmFeature[];
    /** Local code HA validates, or `REMOTE_CODE` / `REMOTE_CODE_TEXT` to receive the entered code in handlers for validation */
    code?: string;
    /** HA default: true */
    code_arm_required?: boolean;
    /** HA default: true */
    code_disarm_required?: boolean;
    /** HA default: true */
    code_trigger_required?: boolean;
}

type AlarmServices = {
    arm_home: [code?: string];
    arm_away: [code?: string];
    arm_night: [code?: string];
    arm_vacation: [code?: string];
    arm_custom_bypass: [code?: string];
    disarm: [code?: string];
    trigger: [code?: string];
}

/** HA default payloads -> TD service */
const ACTIONS = {
    ARM_HOME: "arm_home",
    ARM_AWAY: "arm_away",
    ARM_NIGHT: "arm_night",
    ARM_VACATION: "arm_vacation",
    ARM_CUSTOM_BYPASS: "arm_custom_bypass",
    DISARM: "disarm",
    TRIGGER: "trigger",
} as const;

/** The state each service results in, when applied optimistically */
const RESULT_STATES = {
    arm_home: "armed_home",
    arm_away: "armed_away",
    arm_night: "armed_night",
    arm_vacation: "armed_vacation",
    arm_custom_bypass: "armed_custom_bypass",
    disarm: "disarmed",
    trigger: "triggered",
} as const satisfies Record<keyof AlarmServices, AlarmState>;

/** HA's default `supported_features`: all of them */
const ALL_FEATURES: AlarmFeature[] = ["arm_home", "arm_away", "arm_night", "arm_vacation", "arm_custom_bypass", "trigger"];

const REMOTE_CODE = "REMOTE_CODE";
const REMOTE_CODE_TEXT = "REMOTE_CODE_TEXT";

/**
 * Alarm control panel. Works with both entity backends. Commands call the matching `on_*` handler (with the code, if
 * any); when a handler isn't set the resulting state is applied optimistically. Transitional states (`arming`,
 * `pending`, ...) are set by the app via `state`.
 * Over MQTT, HA's `command_template` is used to send `{"action","code"}` JSON so the entered code reaches the handlers.
 */
export class TDAlarmControlPanel extends EntityClass<AlarmState, AlarmServices, AlarmControlPanelOptions> {
    /** The HA domain */
    static domain = "alarm_control_panel";

    static { this._defaultAutocleaner(); }

    protected optimistic_updates(): OptimisticUpdates<AlarmServices> {
        const results = {} as OptimisticUpdates<AlarmServices>;
        for (const service of Object.keys(RESULT_STATES) as (keyof AlarmServices)[]) {
            results[service] = () => { this.state = RESULT_STATES[service] };
        }
        return { ...super.optimistic_updates(), ...results };
    }

    /** Whether `service`'s HA feature is enabled, and the `code` is acceptable (same rules as HA's MQTT alarm, which has no TD involvement over MQTT) */
    private validate(service: keyof AlarmServices, feature: AlarmFeature | undefined, code_required: boolean | undefined, code: string | undefined) {
        if (feature) requireFeature((this.options?.supported_features ?? ALL_FEATURES).includes(feature), feature);
        const local = this.options?.code;
        if (!(code_required ?? true) || local == null) return;
        const ok = code == local || ((local == REMOTE_CODE || local == REMOTE_CODE_TEXT) && !!code);
        if (!ok) throw new InvalidServiceCall(`Wrong code entered for ${service}`);
    }

    protected service_validators(): ServiceValidators<AlarmServices> {
        const arm = (service: keyof AlarmServices, feature: AlarmFeature) =>
            (code?: string) => this.validate(service, feature, this.options?.code_arm_required, code);
        return {
            ...super.service_validators(),
            arm_home: arm("arm_home", "arm_home"),
            arm_away: arm("arm_away", "arm_away"),
            arm_night: arm("arm_night", "arm_night"),
            arm_vacation: arm("arm_vacation", "arm_vacation"),
            arm_custom_bypass: arm("arm_custom_bypass", "arm_custom_bypass"),
            disarm: (code) => this.validate("disarm", undefined, this.options?.code_disarm_required, code),
            trigger: (code) => this.validate("trigger", "trigger", this.options?.code_trigger_required, code),
        };
    }

    // #region MQTT encoding

    protected discovery_data() {
        const dd = super.discovery_data();
        Object.assign(dd, {
            command_template: '{"action":"{{ action }}","code":{{ code | tojson }}}',
            ...discoveryPassOptions(this.options, [
                "supported_features", "code", "code_arm_required", "code_disarm_required", "code_trigger_required",
            ]),
        });
        return dd;
    }

    handle_command(payload: any) {
        // `{"action","code"}` JSON (see command_template), or a bare action; malformed JSON is ignored
        const p = parseJsonOrRaw(payload);
        const act = typeof p == "object" ? p.action : p;
        const code: string | undefined = (typeof p == "object" && p.code) || undefined;
        if (typeof act != "string" || !Object.hasOwn(ACTIONS, act)) return;
        return this.invoke(ACTIONS[act as keyof typeof ACTIONS], [code]);
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties() {
        const code = this.options?.code;
        return {
            ...super.ha_properties(),
            alarm_state: this.state ?? null,
            supported_features: this.options?.supported_features ?? ALL_FEATURES,
            // Like HA's MQTT alarm
            code_format: code == null ? null : code == REMOTE_CODE || /^\d+$/.test(code) ? "number" : "text",
            code_arm_required: this.options?.code_arm_required ?? true,
        };
    }

    protected ws_services(): WsServiceDecoders<AlarmServices> {
        // HA sends no code as absent (None dropped); MQTT's template sends it empty
        const decode = ({ code }: Record<string, any>): [string?] => [code || undefined];
        return {
            arm_home: decode,
            arm_away: decode,
            arm_night: decode,
            arm_vacation: decode,
            arm_custom_bypass: decode,
            disarm: decode,
            trigger: decode,
        };
    }

    // #endregion
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDAlarmControlPanel extends CommandHandlers<AlarmServices> { }
