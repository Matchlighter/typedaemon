import type { WebsocketEntityBackend } from "../backends/websocket";
import { action } from "mobx";
import { RawStatePayload } from "..";
import { EntityClass, EntityOptionsCommon, HATemplate, discoveryPassOptions } from "./base";

export interface TagOptions extends EntityOptionsCommon {
    /** MQTT discovery options. The integration entity backend ignores them (and warns) */
    mqtt?: {
        /** Template that extracts the tag ID from the scan payload. Defaults to the raw payload. */
        value_template?: HATemplate;
    };
}

/**
 * Tag Scanner. Works with both entity backends. Fire scans via `scan(tagId)`. Has no state, commands or availability.
 * Over MQTT it's a discovered tag scanner; over the integration it creates nothing in HA, a scan is reported to HA's
 * tag component directly (which fires `tag_scanned`).
 */
export class TDTag extends EntityClass<string, {}, TagOptions> {
    /** The HA domain */
    static domain = "tag";

    static { this._defaultAutocleaner(); }

    protected command_keys(): string[] {
        return [];
    }

    protected discovery_data() {
        const base = super.discovery_data();
        // HA's tag schema only accepts topic, value_template and device
        return {
            topic: base.state_topic,
            ...discoveryPassOptions(this.options?.mqtt, ["value_template"]),
            device: base.device,
        };
    }

    /** Report a scan of `tag_id` to HA */
    @action scan(tag_id: string) {
        const backend = this.backend;
        if (backend.kind == "websocket") {
            (backend as WebsocketEntityBackend).scanTag(this, tag_id);
        } else {
            this.mqttConn.publish(this.mqtt_state_topic, tag_id);
        }
    }

    protected async _register_in_ha() {
        // Nothing to create in HA over the integration
        if (this.backend.kind == "websocket") return;
        await super._register_in_ha();
    }

    async reconfigure() {
        if (this.backend.kind == "websocket") return;
        await super.reconfigure();
    }

    protected _publishState(v: RawStatePayload<string>): void {
        // Not Implemented
    }
}
