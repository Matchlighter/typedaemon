import { observable } from "mobx";
import { useStateValueTemplate } from "../general";
import { BooleanEntityClass, CommandHandlers, EntityOptionsCommon, EntityOptionsCommonW, InvalidServiceCall, OptimisticUpdates, ServiceValidators, WsServiceDecoders, discoveryPassOptions, parseNumberPayload, parseOnOff, requireFeature, requireOneOf } from "./base";

/** Direction of a `fan` */
export type FanDirection = "forward" | "reverse";

export interface FanOptions extends EntityOptionsCommon, EntityOptionsCommonW {
    /**
     * Enable speed reporting (`percentage`) and commands. With a speed range, `percentage` counts speed steps
     * (`speed_range_min - 1` is off) and HA shows them scaled to 0-100 %.
     */
    percentage?: boolean;
    /** Lowest speed step (off is the step below it). HA default: 1 */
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

const FAN_DIRECTIONS: readonly FanDirection[] = ["forward", "reverse"];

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
 * Fan. State is boolean (on/off). Commands from HA call the matching `on_*` handler; when a handler isn't set
 * the command is applied optimistically. Works with both entity backends.
 * Over MQTT, `percentage`, `preset_mode`, `oscillating` and `direction` are published as fields of the JSON state payload.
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

    /** `[min, max]` speed steps; `min - 1` is off */
    private get speed_range(): [number, number] {
        return [this.options?.speed_range_min ?? 1, this.options?.speed_range_max ?? 100];
    }
    private get speed_steps() { return this.speed_range[1] - this.speed_range[0] + 1 }

    /** Speed step -> HA percentage (HA's `ranged_value_to_percentage`) */
    private stepToPercentage(step: number) {
        return Math.floor((step - (this.speed_range[0] - 1)) * 100 / this.speed_steps);
    }

    /** HA percentage -> speed step, as HA's MQTT fan converts it (`ceil(percentage_to_ranged_value)`) */
    private percentageToStep(pct: number) {
        return Math.ceil(pct * this.speed_steps / 100 + (this.speed_range[0] - 1));
    }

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
            set_percentage: (step) => {
                this.percentage = step;
                this.state = step > this.speed_range[0] - 1;
            },
            set_preset_mode: (mode) => { this.preset_mode = mode },
            set_oscillating: (osc) => { this.oscillating = osc },
            set_direction: (dir) => { this.direction = dir },
        };
    }

    protected service_validators(): ServiceValidators<FanServices> {
        return {
            ...super.service_validators(),
            set_percentage: (step) => {
                requireFeature(this.options?.percentage, "percentage");
                const [min, max] = this.speed_range;
                if (!Number.isInteger(step) || step < min - 1 || step > max) {
                    throw new InvalidServiceCall(`percentage must be an integer in ${min - 1}..${max}, got ${step}`);
                }
            },
            set_preset_mode: (mode) => requireOneOf(mode, this.options?.preset_modes, "fan's preset modes"),
            set_oscillating: () => requireFeature(this.options?.oscillation, "oscillation"),
            set_direction: (dir) => {
                requireFeature(this.options?.direction, "direction");
                requireOneOf(dir, FAN_DIRECTIONS, "fan directions");
            },
        };
    }

    protected ha_properties() {
        const o = this.options;
        const features = ["turn_on", "turn_off"];
        const props: Record<string, any> = { ...super.ha_properties(), is_on: this.state ?? null };
        if (o?.percentage) {
            features.push("set_speed");
            props.percentage = this.percentage == null ? null : this.stepToPercentage(this.percentage);
            props.speed_count = Math.min(this.speed_steps, 100);
        }
        if (this.has_preset_modes) {
            features.push("preset_mode");
            props.preset_mode = this.preset_mode ?? null;
            props.preset_modes = o!.preset_modes;
        }
        if (o?.oscillation) {
            features.push("oscillate");
            props.oscillating = this.oscillating ?? null;
        }
        if (o?.direction) {
            features.push("direction");
            props.current_direction = this.direction ?? null;
        }
        props.supported_features = features;
        return props;
    }

    protected ws_services(): WsServiceDecoders<FanServices> {
        return {
            turn_on: () => [],
            turn_off: () => [],
            set_percentage: ({ percentage }) => [this.percentageToStep(percentage)],
            set_preset_mode: ({ preset_mode }) => [preset_mode],
            set_oscillating: ({ oscillating }) => [oscillating],
            set_direction: ({ direction }) => [direction],
        };
    }

    protected async ws_handle_service(service: string, data: Record<string, any>) {
        await super.ws_handle_service(service, data);
        // Like HA's MQTT fan: turn on, then set the speed and preset `fan.turn_on` was given
        if (service == "turn_on") {
            if (data.percentage) await super.ws_handle_service("set_percentage", { percentage: data.percentage });
            if (data.preset_mode) await super.ws_handle_service("set_preset_mode", { preset_mode: data.preset_mode });
        }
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
            return this.invoke("set_preset_mode", [payload]);
        } else if (key == "oscillation_command") {
            if (!Object.hasOwn(OSCILLATION, payload)) return;
            return this.invoke("set_oscillating", [OSCILLATION[payload as keyof typeof OSCILLATION]]);
        } else if (key == "direction_command") {
            return this.invoke("set_direction", [payload]);
        }
    }
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDFan extends CommandHandlers<FanServices> { }
