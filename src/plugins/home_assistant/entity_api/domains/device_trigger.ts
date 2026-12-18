import type { WebsocketEntityBackend } from "../backends/websocket";
import { action } from "mobx";
import { EntityClass, EntityOptionsCommon, EntityOptionsCommonW, HATemplate, discoveryPassOptions } from "./base";
import { RawStatePayload } from "..";

export interface DeviceTriggerOptions extends EntityOptionsCommon, EntityOptionsCommonW {
    /** The type of the trigger, e.g. button_short_press. Entries supported by the frontend: button_short_press, button_short_release, button_long_press, button_long_release, button_double_press, button_triple_press, button_quadruple_press, button_quintuple_press. If set to an unsupported value, will render as subtype type, e.g. button_1 spammed with type set to spammed and subtype set to button_1 */
    type: string;

    /** The subtype of the trigger, e.g. button_1. Entries supported by the frontend: turn_on, turn_off, button_1, button_2, button_3, button_4, button_5, button_6. If set to an unsupported value, will render as subtype type, e.g. left_button pressed with type set to button_short_press and subtype set to left_button */
    subtype: string;
}

/** Works with both entity backends. Over the integration it shows up in HA's automation editor on the app's device */
export class TDDeviceTrigger extends EntityClass<boolean, {}, DeviceTriggerOptions> {
    /** The HA domain */
    static domain = "device_automation";

    static { this._defaultAutocleaner(); }

    // TODO Could we have a single topic per app and use payload: param? Would there be ay point?

    /** Fire the trigger in HA */
    @action trigger() {
        const backend = this.backend;
        if (backend.kind == "websocket") {
            (backend as WebsocketEntityBackend).fire(this);
        } else {
            this.mqttConn.publish(this.mqtt_state_topic, "TRIGGER");
        }
    }

    /**
     * HA can't tell apart the triggers of one device that share type and subtype (automations reference only that pair,
     * so both would fire together), over MQTT as over the integration. Refuse the second one here so the clash is
     * reported to the app instead of surfacing as a log line in HA (MQTT) or as a double fire.
     */
    protected async _register_in_ha() {
        const other = this.clashingTrigger();
        if (other) {
            throw new Error(`Device trigger '${this.uuid}' clashes with '${other.uuid}': both are '${this.options.type}'${this.options.subtype != null ? ` '${this.options.subtype}'` : ""} on the same device. HA can't tell them apart, so give each a distinct type/subtype`);
        }
        await super._register_in_ha();
    }

    private clashingTrigger() {
        const mine = deviceKeys(this.device);
        for (const ent of this._bound_store?.tracked_entities ?? []) {
            if (ent === this || !(ent instanceof TDDeviceTrigger)) continue;
            if (ent.options.type !== this.options.type || (ent.options.subtype ?? null) !== (this.options.subtype ?? null)) continue;
            if (deviceKeys(ent.device).some(k => mine.includes(k))) return ent;
        }
        return null;
    }

    // #region MQTT encoding

    protected discovery_data() {
        const dd = super.discovery_data();
        Object.assign(dd, {
            automation_type: "trigger",
            ...discoveryPassOptions(this.options, [
                "type",
                "subtype",
            ]),
            topic: dd.state_topic,
            payload: "TRIGGER",
        })
        delete dd.state_topic;
        return dd;
    }

    protected _publishState(v: RawStatePayload<boolean>): void {
        // Not Implemented
    }

    // #endregion

    // #region Websocket (integration) encoding

    /** Websocket encoding: the integration lists the trigger on the device by its type/subtype */
    protected ha_properties() {
        return {
            type: this.options.type,
            ...(this.options.subtype != null ? { subtype: this.options.subtype } : {}),
        };
    }

    // #endregion
}

/** Identity keys of a device (an overlap in any means the same HA device) */
function deviceKeys(device: Readonly<{ identifiers?: string | string[], connections?: [string, string][] }>) {
    const ids = [device.identifiers ?? []].flat().map(i => `id:${i}`);
    const conns = (device.connections ?? []).map(c => `conn:${c[0]}:${c[1]}`);
    return [...ids, ...conns];
}
