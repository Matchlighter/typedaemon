import { observable } from "mobx";
import { CommandHandlers, EntityClass, EntityOptionsCommon, EntityOptionsCommonW, InvalidServiceCall, OptimisticUpdates, ServiceValidators, WsServiceDecoders, definedProperties, discoveryPassOptions, parseNumberPayload, pyRound, requireFeature } from "./base";

/** State of a `cover` */
export type CoverState = "open" | "opening" | "closed" | "closing" | "stopped";

export interface CoverOptions extends EntityOptionsCommon, EntityOptionsCommonW {
    /** Device class (e.g. `garage`, `blind`, `shade`); controls icon and open/close arrows */
    device_class?: string;

    /** Enable position reporting (`position`) and `set_position` commands */
    position?: boolean;
    /** Position value meaning fully open. HA default: 100 */
    position_open?: number;
    /** Position value meaning fully closed. HA default: 0 */
    position_closed?: number;

    /** Enable tilt reporting (`tilt`) and tilt commands */
    tilt?: boolean;
    /** Minimum tilt value. HA default: 0 */
    tilt_min?: number;
    /** Maximum tilt value. HA default: 100 */
    tilt_max?: number;
    /** Tilt value HA sends for close-tilt. HA default: 0 */
    tilt_closed_value?: number;
    /** Tilt value HA sends for open-tilt. HA default: 100 */
    tilt_opened_value?: number;
}

type CoverServices = {
    open: [];
    close: [];
    stop: [];
    set_position: [position: number];
    set_tilt: [tilt: number];
    stop_tilt: [];
}

/** HA's default `payload_open`/`payload_close`/`payload_stop` */
const ACTIONS = { OPEN: "open", CLOSE: "close", STOP: "stop" } as const;

/** HA's default `payload_stop_tilt` (sent on the tilt command topic) */
const PAYLOAD_STOP_TILT = "stop";

/**
 * Cover. Commands from HA call the matching `on_*` handler; when a handler isn't set the command is applied
 * optimistically (state/position updated directly). Works with both entity backends.
 * `position` and `tilt` are in the raw `position_*`/`tilt_*` ranges (HA's 0-100 % is scaled to them and back).
 * Over MQTT they are published as fields of the JSON state payload.
 */
export class TDCover extends EntityClass<CoverState, CoverServices, CoverOptions> {
    /** The HA domain */
    static domain = "cover";

    static { this._defaultAutocleaner(); }

    @observable accessor position: number | undefined;
    @observable accessor tilt: number | undefined;

    private get position_open() { return this.options?.position_open ?? 100 }
    private get position_closed() { return this.options?.position_closed ?? 0 }

    protected command_keys(): string[] {
        const keys = [...super.command_keys()];
        if (this.options?.position) keys.push("set_position");
        if (this.options?.tilt) keys.push("tilt_command");
        return keys;
    }

    protected getStateFields() {
        const f: Record<string, any> = {};
        if (this.options?.position) f.position = this.position;
        if (this.options?.tilt) f.tilt = this.tilt;
        return f;
    }

    protected discovery_data() {
        const dd = super.discovery_data();
        Object.assign(dd, discoveryPassOptions(this.options, ["device_class"]));
        if (this.options?.position) {
            Object.assign(dd,
                this.stateField("position_topic", "position_template", "position"),
                discoveryPassOptions(this.options, ["position_open", "position_closed"]));
        }
        if (this.options?.tilt) {
            Object.assign(dd,
                this.stateField("tilt_status_topic", "tilt_status_template", "tilt"),
                discoveryPassOptions(this.options, ["tilt_min", "tilt_max", "tilt_closed_value", "tilt_opened_value"]));
        }
        return dd;
    }

    protected optimistic_updates(): OptimisticUpdates<CoverServices> {
        const move = (state: "open" | "closed" | "stopped") => {
            this.state = state;
            if (this.options?.position && state != "stopped") {
                this.position = state == "open" ? this.position_open : this.position_closed;
            }
        };
        return {
            open: () => move("open"),
            close: () => move("closed"),
            stop: () => move("stopped"),
            set_position: (pos) => {
                this.position = pos;
                this.state = pos == this.position_closed ? "closed" : "open";
            },
            set_tilt: (tilt) => { this.tilt = tilt },
        };
    }

    protected service_validators(): ServiceValidators<CoverServices> {
        const inRange = (what: string, v: number, a: number, b: number) => {
            if (!(v >= Math.min(a, b) && v <= Math.max(a, b))) {
                throw new InvalidServiceCall(`${what} must be in ${Math.min(a, b)}..${Math.max(a, b)}, got ${v}`);
            }
        };
        return {
            ...super.service_validators(),
            set_position: (pos) => {
                requireFeature(this.options?.position, "position");
                inRange("position", pos, this.position_closed, this.position_open);
            },
            set_tilt: (tilt) => {
                requireFeature(this.options?.tilt, "tilt");
                inRange("tilt", tilt, this.tilt_min, this.tilt_max);
            },
            stop_tilt: () => requireFeature(this.options?.tilt, "tilt"),
        };
    }

    private get tilt_min() { return this.options?.tilt_min ?? 0 }
    private get tilt_max() { return this.options?.tilt_max ?? 100 }

    /** Raw value in `[closed, open]` -> HA's 0-100 % (HA's `ranged_value_to_percentage` on `(closed + 1, open)`) */
    private static toPercentage(value: number, closed: number, open: number) {
        return Math.min(100, Math.max(0, Math.floor((value - closed) * 100 / (open - closed))));
    }
    /** HA's 0-100 % -> raw value */
    private static fromPercentage(pct: number, closed: number, open: number) {
        return pyRound(pct * (open - closed) / 100 + closed);
    }

    protected ha_properties() {
        const o = this.options;
        const features = ["open", "close", "stop"];
        const state = this.state;
        const position = o?.position && this.position != null
            ? TDCover.toPercentage(this.position, this.position_closed, this.position_open) : undefined;
        const props: Record<string, any> = {
            ...super.ha_properties(),
            ...definedProperties({ device_class: o?.device_class }),
            is_opening: state == null ? null : state == "opening",
            is_closing: state == null ? null : state == "closing",
            // "stopped" doesn't say which side; go by the position if there is one, else assume partly open
            is_closed: state == null ? null : state == "stopped" ? position == 0 : state == "closed",
        };
        if (o?.position) {
            features.push("set_position");
            props.current_cover_position = position ?? null;
        }
        if (o?.tilt) {
            features.push("open_tilt", "close_tilt", "stop_tilt", "set_tilt_position");
            props.current_cover_tilt_position = this.tilt == null ? null : TDCover.toPercentage(this.tilt, this.tilt_min, this.tilt_max);
        }
        props.supported_features = features;
        return props;
    }

    protected ws_services(): WsServiceDecoders<CoverServices> {
        return {
            open: () => [],
            close: () => [],
            stop: () => [],
            set_position: ({ position }) => [TDCover.fromPercentage(position, this.position_closed, this.position_open)],
            set_tilt: ({ tilt_position }) => [TDCover.fromPercentage(tilt_position, this.tilt_min, this.tilt_max)],
            stop_tilt: () => [],
        };
    }

    protected async ws_handle_service(service: string, data: Record<string, any>) {
        // HA's open/close tilt send the configured tilt value, like its MQTT cover
        if (service == "open_tilt") return this.invoke("set_tilt", [this.options?.tilt_opened_value ?? 100]);
        if (service == "close_tilt") return this.invoke("set_tilt", [this.options?.tilt_closed_value ?? 0]);
        return super.ws_handle_service(service, data);
    }

    handle_command(payload: any, key?: string) {
        if (key == "command") {
            const service = ACTIONS[payload as keyof typeof ACTIONS];
            if (!service) return;
            return this.invoke(service, []);
        } else if (key == "set_position") {
            const pos = parseNumberPayload(payload);
            if (pos == null) return;
            return this.invoke("set_position", [pos]);
        } else if (key == "tilt_command") {
            if (payload == PAYLOAD_STOP_TILT) return this.invoke("stop_tilt", []);
            const tilt = parseNumberPayload(payload);
            if (tilt == null) return;
            return this.invoke("set_tilt", [tilt]);
        }
    }
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDCover extends CommandHandlers<CoverServices> { }
