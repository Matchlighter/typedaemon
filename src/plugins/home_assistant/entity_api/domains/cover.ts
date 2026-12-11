import { action, observable } from "mobx";
import { CommandHandlers, EntityClass, EntityOptionsCommon, EntityOptionsCommonW, discoveryPassOptions, parseNumberPayload } from "./base";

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
const ACTIONS = {
    OPEN: { handler: "on_open", state: "open" },
    CLOSE: { handler: "on_close", state: "closed" },
    STOP: { handler: "on_stop", state: "stopped" },
} as const;

/** HA's default `payload_stop_tilt` (sent on the tilt command topic) */
const PAYLOAD_STOP_TILT = "stop";

/**
 * MQTT Cover. Commands from HA call the matching `on_*` handler; when a handler isn't set the command is applied
 * optimistically (state/position updated directly).
 * `position` and `tilt` are published as fields of the JSON state payload, in the raw `position_*`/`tilt_*` ranges.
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

    @action
    handle_command(payload: any, key?: string) {
        if (key == "command") {
            const act = ACTIONS[payload as keyof typeof ACTIONS];
            if (!act) return;
            this.dispatch(this[act.handler], [], () => {
                this.state = act.state;
                if (this.options?.position && act.state != "stopped") {
                    this.position = act.state == "open" ? this.position_open : this.position_closed;
                }
            });
        } else if (key == "set_position") {
            const pos = parseNumberPayload(payload);
            if (pos == null) return;
            this.dispatch(this.on_set_position, [pos], () => {
                this.position = pos;
                this.state = pos == this.position_closed ? "closed" : "open";
            });
        } else if (key == "tilt_command") {
            if (payload == PAYLOAD_STOP_TILT) return this.dispatch(this.on_stop_tilt, []);
            const tilt = parseNumberPayload(payload);
            if (tilt == null) return;
            this.dispatch(this.on_set_tilt, [tilt], () => { this.tilt = tilt });
        }
    }
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDCover extends CommandHandlers<CoverServices> { }
