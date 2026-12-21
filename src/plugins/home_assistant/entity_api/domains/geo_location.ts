import type { EntityBackendKind } from "../backends";
import { EntityClass, EntityOptionsCommon, definedProperties } from "./base";

/** Options of `ha.entity.geo_location` */
export interface GeoLocationOptions extends EntityOptionsCommon {
    /** The source of the event (the feed or integration it comes from, e.g. `"nsw_rural_fire_service_feed"`). HA shows it as an attribute and uses it to group events. */
    source: string;

    /** Unit of `state` (the distance), e.g. `km`. */
    unit_of_measurement?: string;
}

/** What a getter/accessor decorated with `@ha.entity.geo_location` returns: where the event is, and how far away */
export interface GeoLocationValue {
    /** The distance to the event (the entity's state), in `unit_of_measurement`; unknown if left out */
    distance?: number | null;
    latitude: number;
    longitude: number;
}

/**
 * Geolocation event (a point of interest with a location, like an earthquake or incident feed entry). `state` is the
 * distance to the event (HA rounds it to one decimal), `undefined` if unknown. The event's `latitude` and `longitude`
 * come from the matching entries of `state_attrs`. Decorated, a getter/accessor returns all three
 * ({@link GeoLocationValue}).
 *
 * HA's MQTT integration has no geo_location, so this always uses the `integration` entity backend, whatever the HA
 * plugin's `entities` option says.
 */
export class TDGeoLocation extends EntityClass<number | undefined, {}, GeoLocationOptions> {
    /** The HA domain */
    static domain = "geo_location";
    /** @internal HA's MQTT integration has no geo_location */
    static backend: EntityBackendKind = "websocket";

    static { this._defaultAutocleaner(); }

    /** Refuses a missing `source` */
    protected validate_options() {
        super.validate_options();
        if (typeof this.options?.source != "string" || !this.options.source) {
            throw new Error(`geo_location '${this.uuid}' needs a \`source\` option`);
        }
    }

    /** @internal The distance becomes `state`, the coordinates `state_attrs`; `null` or `undefined` clears all three */
    applyDecoratedValue(value: GeoLocationValue | null | undefined) {
        this.setState(value?.distance ?? undefined, value ? { latitude: value.latitude, longitude: value.longitude } : {});
    }

    // #region Websocket (integration) encoding

    protected ha_properties() {
        const attrs = this.getExtraAttributes() ?? {};
        return {
            ...super.ha_properties(),
            ...definedProperties({ unit_of_measurement: this.options?.unit_of_measurement }),
            source: this.options?.source,
            distance: this.getState() ?? null,
            latitude: attrs.latitude ?? null,
            longitude: attrs.longitude ?? null,
        };
    }

    // #endregion
}
