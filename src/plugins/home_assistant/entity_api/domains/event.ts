
import type { WebsocketEntityBackend } from "../backends/websocket";
import { action } from "mobx";
import { RawStatePayload } from "..";
import { EntityClass, EntityOptionsCommon, definedProperties, discoveryPassOptions, requireOneOf } from "./base";

type EventDeviceClass = string;

export interface EventOptions extends EntityOptionsCommon {
    /** The type/class of the event to set the icon in the frontend. The device_class can be null. */
    device_class?: EventDeviceClass;

    /** A list of valid event_type strings. */
    event_types: string[];
}

/**
 * Event. Works with both entity backends. Has no state: `fire(type)` records an event in HA (the entity's state is the
 * time of the last one, with the type in its attributes).
 */
export class TDEvent extends EntityClass<boolean, {}, EventOptions> {
    /** The HA domain */
    static domain = "event"; // TODO Not sure if Events work via Discovery

    static { this._defaultAutocleaner(); }

    /** Fire an event of type `event` (one of `event_types`) in HA, with extra `attributes` on the entity's state */
    @action fire(event: string, attributes?: Record<string, any>) {
        requireOneOf(event, this.options?.event_types, "event types");
        const backend = this.backend;
        if (backend.kind == "websocket") {
            (backend as WebsocketEntityBackend).fire(this, { event_type: event, event_attributes: attributes });
        } else {
            // HA's MQTT event takes only a JSON object: `event_type` plus the attributes
            this.mqttConn.publish(this.mqtt_state_topic, JSON.stringify({ ...attributes, event_type: event }));
        }
    }

    // #region MQTT encoding

    protected discovery_data() {
        const dd = super.discovery_data();
        Object.assign(dd, {
            ...discoveryPassOptions(this.options, [
                "device_class",
                "event_types",
            ]),
        })
        return dd;
    }

    protected _publishState(v: RawStatePayload<boolean>): void {
        // Not Implemented
    }

    // #endregion

    // #region Websocket (integration) encoding

    protected ha_properties() {
        return {
            ...super.ha_properties(),
            ...definedProperties({ device_class: this.options?.device_class }),
            event_types: this.options?.event_types ?? [],
        };
    }

    // #endregion
}
