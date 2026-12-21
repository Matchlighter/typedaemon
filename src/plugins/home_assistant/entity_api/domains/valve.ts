import { observable } from "mobx";
import { CommandHandlers, EntityOptionsCommon, EnumEntityClass, MqttEntityOptions, MqttOptionsCommonW, OptimisticUpdates, ServiceValidators, WsServiceDecoders, definedProperties, discoveryPassOptions, openCloseStopService, parseNumberPayload, requireFeature, requireInRange } from "./base";

/** State of a `valve` */
export type ValveState = "open" | "opening" | "closed" | "closing";

const STATES: readonly ValveState[] = ["open", "opening", "closed", "closing"];

export interface ValveOptions extends EntityOptionsCommon, MqttEntityOptions<MqttOptionsCommonW> {
    /** Device class: `water` or `gas` */
    device_class?: "water" | "gas";

    /**
     * Whether the valve reports a `position` (0 closed .. 100 open) and HA may set it. HA then opens and closes the valve
     * with `set_position` (100 and 0) instead of `open` and `close`. Default: false
     */
    reports_position?: boolean;
}

type ValveServices = {
    open: [];
    close: [];
    stop: [];
    set_position: [position: number];
}

/** What HA's MQTT valve reads as an unknown state or position */
const PAYLOAD_NONE = "None";

/**
 * Valve. Commands from HA call the matching `on_*` handler; when a handler isn't set the command is applied
 * optimistically (state/position updated directly). HA offers `stop` only if `on_stop` is set when the entity
 * registers (it has no optimistic update), and `set_position` only with `reports_position`. Works with both entity
 * backends. `position` is HA's 0-100 %. Over MQTT it is published as a field of the JSON state payload.
 *
 * With `reports_position`, HA derives open/closed from the `position` (0 is closed); `state` then only matters for
 * `opening` and `closing`.
 */
export class TDValve extends EnumEntityClass<ValveState, ValveServices, ValveOptions> {
    /** The HA domain */
    static domain = "valve";

    static { this._defaultAutocleaner(); }

    @observable accessor position: number | undefined;

    protected get states() { return STATES }

    /** The position, or `undefined` when unset; throws a `RangeError` outside 0..100, which HA's backends would treat differently */
    private checkedPosition(): number | undefined {
        const p = this.position;
        if (p == null) return undefined;
        if (typeof p != "number" || !(p >= 0 && p <= 100)) {
            throw new RangeError(`valve position must be in 0..100, got ${p} (entity '${this.uuid}')`);
        }
        return p;
    }

    private get reports_position() { return !!this.options?.reports_position }

    protected optimistic_updates(): OptimisticUpdates<ValveServices> {
        const move = (state: "open" | "closed") => {
            this.state = state;
            if (this.reports_position) this.position = state == "open" ? 100 : 0;
        };
        return {
            ...super.optimistic_updates(),
            open: () => move("open"),
            close: () => move("closed"),
            set_position: (pos) => {
                this.position = pos;
                this.state = pos == 0 ? "closed" : "open";
            },
        };
    }

    protected service_validators(): ServiceValidators<ValveServices> {
        return {
            ...super.service_validators(),
            set_position: (pos) => {
                requireFeature(this.reports_position, "reports_position");
                requireInRange(pos, "position", 0, 100);
            },
        };
    }

    // #region MQTT encoding

    protected getStateFields() {
        return this.reports_position ? { position: this.checkedPosition() ?? PAYLOAD_NONE } : {};
    }

    protected discovery_data() {
        const dd = super.discovery_data();
        // HA reads `{state, position}` from the JSON itself, and refuses a template with the position
        delete dd.value_template;
        Object.assign(dd, { reports_position: this.reports_position }, discoveryPassOptions(this.options, ["device_class"]));
        if (this.hasHandler("stop")) dd.payload_stop = "STOP";
        return dd;
    }

    protected _serializeState(state: ValveState) {
        if (!this.reports_position) return state ?? PAYLOAD_NONE;
        // With a position, opening/closing is all HA reads from `state`, and its `None` would clear the position:
        // otherwise send the state the position implies (HA's unknown when unset), as the websocket encoding does
        if (state == "opening" || state == "closing") return state;
        const position = this.checkedPosition();
        return position == null ? PAYLOAD_NONE : position == 0 ? "closed" : "open";
    }

    handle_command(payload: any) {
        const service = openCloseStopService(payload);
        // HA sends `STOP` either way; with a position it sends the position for open, close and set_position
        if (service == "stop" || (service && !this.reports_position)) return this.invoke(service, []);
        if (!this.reports_position) return;
        const pos = parseNumberPayload(payload);
        if (pos == null) return;
        return this.invoke("set_position", [pos]);
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties() {
        const state = this.getState();
        const position = this.checkedPosition();
        const features = ["open", "close"];
        if (this.hasHandler("stop")) features.push("stop");
        if (this.reports_position) features.push("set_position");
        const props: Record<string, any> = {
            ...super.ha_properties(),
            ...definedProperties({ device_class: this.options?.device_class }),
            // HA's `reports_position` has no default
            reports_position: this.reports_position,
            is_opening: state == null ? null : state == "opening",
            is_closing: state == null ? null : state == "closing",
            is_closed: this.reports_position
                ? (position == null ? null : position == 0)
                : (state == null ? null : state == "closed"),
        };
        if (this.reports_position) props.current_valve_position = position ?? null;
        props.supported_features = features;
        return props;
    }

    protected ws_services(): WsServiceDecoders<ValveServices> {
        return {
            ...super.ws_services(),
            open: () => [],
            close: () => [],
            stop: () => [],
            set_position: ({ position }) => [position],
        };
    }

    // #endregion
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDValve extends CommandHandlers<ValveServices> { }
