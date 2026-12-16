import { observable } from "mobx";
import { useStateValueTemplate } from "../general";
import { CommandHandlers, BooleanEntityClass, EntityOptionsCommon, EntityOptionsCommonW, OptimisticUpdates, discoveryPassOptions, parseNumberPayload, parseOnOff } from "./base";

/** Direction of a `fan` */
export type FanDirection = "forward" | "reverse";

export interface FanOptions extends EntityOptionsCommon, EntityOptionsCommonW {
    /** Enable speed percentage reporting (`percentage`) and commands */
    percentage?: boolean;
    /** Lowest speed step (represents 0 %; off is not included). HA default: 1 */
    speed_range_min?: number;
    /** Highest speed step (100 %). HA default: 100 */
    speed_range_max?: number;

    /** Supported preset modes (e.g. `auto`, `eco`). Enables preset mode reporting and commands */
    preset_modes?: string[];

    /** Enable oscillation reporting (`oscillating`) and commands */
    oscillation?: boolean;

    /** Enable direction (`forward`/`reverse`) reporting and commands */
    direction?: boolean;
}

type FanServices = {
    turn_on: [];
    turn_off: [];
    set_percentage: [percentage: number];
    set_preset_mode: [preset_mode: string];
    set_oscillating: [oscillating: boolean];
    set_direction: [direction: FanDirection];
}

/** HA's default `payload_oscillation_on`/`payload_oscillation_off` */
const OSCILLATION = { oscillate_on: true, oscillate_off: false } as const;

/**
 * MQTT Fan. State is boolean (on/off). Commands from HA call the matching `on_*` handler; when a handler isn't set
 * the command is applied optimistically.
 * `percentage`, `preset_mode`, `oscillating` and `direction` are published as fields of the JSON state payload.
 */
export class TDFan extends BooleanEntityClass<FanServices, FanOptions> {
    /** The HA domain */
    static domain = "fan";

    static { this._defaultAutocleaner(); }

    @observable accessor percentage: number | undefined;
    @observable accessor preset_mode: string | undefined;
    @observable accessor oscillating: boolean | undefined;
    @observable accessor direction: FanDirection | undefined;

    private get has_preset_modes() { return !!this.options?.preset_modes?.length }

    protected command_keys(): string[] {
        const keys = [...super.command_keys()];
        if (this.options?.percentage) keys.push("percentage_command");
        if (this.has_preset_modes) keys.push("preset_mode_command");
        if (this.options?.oscillation) keys.push("oscillation_command");
        if (this.options?.direction) keys.push("direction_command");
        return keys;
    }

    protected getStateFields() {
        const f: Record<string, any> = {};
        if (this.options?.percentage) f.percentage = this.percentage;
        if (this.has_preset_modes) f.preset_mode = this.preset_mode;
        if (this.options?.oscillation) f.oscillating = this.oscillating;
        if (this.options?.direction) f.direction = this.direction;
        return f;
    }

    protected discovery_data() {
        const dd = super.discovery_data();
        useStateValueTemplate(dd);
        if (this.options?.percentage) {
            Object.assign(dd,
                this.stateField("percentage_state_topic", "percentage_value_template", "percentage"),
                discoveryPassOptions(this.options, ["speed_range_min", "speed_range_max"]));
        }
        if (this.has_preset_modes) {
            Object.assign(dd, { preset_modes: this.options!.preset_modes },
                this.stateField("preset_mode_state_topic", "preset_mode_value_template", "preset_mode"));
        }
        if (this.options?.oscillation) {
            Object.assign(dd, this.stateField("oscillation_state_topic", "oscillation_value_template", "oscillating",
                "{{ 'oscillate_on' if value_json.oscillating else 'oscillate_off' }}"));
        }
        if (this.options?.direction) {
            Object.assign(dd, this.stateField("direction_state_topic", "direction_value_template", "direction"));
        }
        return dd;
    }

    protected optimistic_updates(): OptimisticUpdates<FanServices> {
        return {
            turn_on: () => { this.state = true },
            turn_off: () => { this.state = false },
            set_percentage: (pct) => {
                this.percentage = pct;
                this.state = pct > 0;
            },
            set_preset_mode: (mode) => { this.preset_mode = mode },
            set_oscillating: (osc) => { this.oscillating = osc },
            set_direction: (dir) => { this.direction = dir },
        };
    }

    handle_command(payload: any, key?: string) {
        if (key == "command") {
            const on = parseOnOff(payload);
            if (on == null) return;
            return this.invoke(on ? "turn_on" : "turn_off", []);
        } else if (key == "percentage_command") {
            const pct = parseNumberPayload(payload);
            if (pct == null) return;
            return this.invoke("set_percentage", [pct]);
        } else if (key == "preset_mode_command") {
            if (!this.options?.preset_modes?.includes(payload)) return;
            return this.invoke("set_preset_mode", [payload]);
        } else if (key == "oscillation_command") {
            if (!Object.hasOwn(OSCILLATION, payload)) return;
            return this.invoke("set_oscillating", [OSCILLATION[payload as keyof typeof OSCILLATION]]);
        } else if (key == "direction_command") {
            if (payload != "forward" && payload != "reverse") return;
            return this.invoke("set_direction", [payload]);
        }
    }
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDFan extends CommandHandlers<FanServices> { }
