import { action, observable } from "mobx";
import type { EntityBackendKind } from "../backends";
import { CommandHandlers, EntityOptionsCommon, EnumEntityClass, WsResultEncoders, WsServiceDecoders, definedProperties } from "./base";
import { isZonedDateTime } from "./date_text";

/** HA's weather conditions */
export type WeatherCondition = "clear-night" | "cloudy" | "exceptional" | "fog" | "hail" | "lightning" | "lightning-rainy"
    | "partlycloudy" | "pouring" | "rainy" | "snowy" | "snowy-rainy" | "sunny" | "windy" | "windy-variant";

const CONDITIONS: readonly WeatherCondition[] = ["clear-night", "cloudy", "exceptional", "fog", "hail", "lightning", "lightning-rainy",
    "partlycloudy", "pouring", "rainy", "snowy", "snowy-rainy", "sunny", "windy", "windy-variant"];

/** A forecast kind HA asks a weather entity for */
export type ForecastType = "daily" | "hourly" | "twice_daily";

/** One entry of a {@link TDWeather}'s forecast. Measurements are in the entity's units (its `*_unit` options) */
export interface Forecast {
    /** When the forecast period starts: a `Date`, or ISO 8601 datetime text with a UTC offset (`"2026-12-21T00:00:00+01:00"`) */
    datetime: string | Date;
    condition?: WeatherCondition | null;
    /** Whether the period is day (`true`) or night. Required in twice-daily forecasts */
    is_daytime?: boolean | null;
    /** Relative humidity, % */
    humidity?: number | null;
    /** Chance of precipitation, % */
    precipitation_probability?: number | null;
    /** Cloud coverage, % */
    cloud_coverage?: number | null;
    native_precipitation?: number | null;
    native_pressure?: number | null;
    /** The (high) temperature */
    native_temperature?: number | null;
    /** The low temperature */
    native_templow?: number | null;
    native_apparent_temperature?: number | null;
    /** Wind direction: degrees or a compass point (`"NW"`) */
    wind_bearing?: number | string | null;
    native_wind_gust_speed?: number | null;
    native_wind_speed?: number | null;
    native_dew_point?: number | null;
    uv_index?: number | null;
}

const FORECAST_FIELDS = new Set(["datetime", "condition", "is_daytime", "humidity", "precipitation_probability", "cloud_coverage",
    "native_precipitation", "native_pressure", "native_temperature", "native_templow", "native_apparent_temperature", "wind_bearing",
    "native_wind_gust_speed", "native_wind_speed", "native_dew_point", "uv_index"]);

const UNITS = {
    temperature_unit: ["C", "F"],
    pressure_unit: ["hPa", "kPa", "mbar", "inHg", "mmHg"],
    wind_speed_unit: ["Beaufort", "ft/s", "km/h", "kn", "m/s", "mph"],
    visibility_unit: ["km", "mi"],
    precipitation_unit: ["mm", "in"],
} as const;

export interface WeatherOptions extends EntityOptionsCommon {
    /** Unit of the temperatures (`temperature`, `apparent_temperature`, `dew_point` and forecasts'). HA default: system unit */
    temperature_unit?: "C" | "F";
    /** Unit of `pressure` (and forecasts'). HA default: system unit's (hPa or inHg) */
    pressure_unit?: "hPa" | "kPa" | "mbar" | "inHg" | "mmHg";
    /** Unit of the wind speeds (and forecasts'). HA default: system unit's (km/h or mph) */
    wind_speed_unit?: "Beaufort" | "ft/s" | "km/h" | "kn" | "m/s" | "mph";
    /** Unit of `visibility`. HA default: system unit's (km or mi) */
    visibility_unit?: "km" | "mi";
    /** Unit of forecasts' precipitation. HA default: system unit's (mm or in) */
    precipitation_unit?: "mm" | "in";
    /** Precision HA shows temperatures with: `0.1`, `0.5` or `1`. HA default: 0.1 (C), 1 (F) */
    precision?: 0.1 | 0.5 | 1;
}

/** HA asks for forecasts through these; each handler returns the forecast (`null` for none) */
type WeatherServices = {
    forecast_daily: [];
    forecast_hourly: [];
    forecast_twice_daily: [];
}

const FORECAST_TYPES: ForecastType[] = ["daily", "hourly", "twice_daily"];

function checkCondition(condition: unknown, what = "condition") {
    if (!CONDITIONS.includes(condition as WeatherCondition)) {
        throw new TypeError(`${what} '${condition}' is not a weather condition (${CONDITIONS.join(", ")})`);
    }
}

/** HA's JSON for a forecast handler's result; throws a `TypeError` for anything but a list of valid forecasts (or `null`) */
function checkForecasts(forecasts: unknown, twice_daily = false): Record<string, any>[] | null {
    if (forecasts == null) return null;
    if (!Array.isArray(forecasts)) throw new TypeError(`${JSON.stringify(forecasts)} is not a list of forecasts`);
    return forecasts.map((f) => {
        const bad = (why: string) => new TypeError(`${JSON.stringify(f)} is not a valid forecast: ${why}`);
        if (f == null || typeof f != "object") throw bad("not an object");
        const unknown = Object.keys(f).filter(k => !FORECAST_FIELDS.has(k));
        if (unknown.length) throw bad(`unknown fields ${unknown.join(", ")}`);
        const valid = f.datetime instanceof Date ? !isNaN(f.datetime.getTime()) : typeof f.datetime == "string" && isZonedDateTime(f.datetime);
        if (!valid) throw bad("datetime must be a Date or ISO 8601 text with a UTC offset");
        if (f.condition != null) checkCondition(f.condition);
        if (twice_daily && typeof f.is_daytime != "boolean") throw bad("is_daytime is required in twice-daily forecasts");
        return { ...f, datetime: f.datetime instanceof Date ? f.datetime.toISOString() : f.datetime };
    });
}

/** The current measurements of a {@link TDWeather}, in the units its options give */
export interface WeatherMeasurements {
    temperature?: number;
    apparent_temperature?: number;
    dew_point?: number;
    /** Relative humidity, % */
    humidity?: number;
    pressure?: number;
    wind_speed?: number;
    /** Wind direction: degrees or a compass point (`"NW"`) */
    wind_bearing?: number | string;
    wind_gust_speed?: number;
    visibility?: number;
    uv_index?: number;
    /** Cloud coverage, % */
    cloud_coverage?: number;
    ozone?: number;
}

const MEASUREMENTS: (keyof WeatherMeasurements)[] = ["temperature", "apparent_temperature", "dew_point", "humidity", "pressure",
    "wind_speed", "wind_bearing", "wind_gust_speed", "visibility", "uv_index", "cloud_coverage", "ozone"];

/** A decorated weather getter/accessor's value: the condition and the measurements (left out: unknown) */
export interface WeatherState extends WeatherMeasurements {
    condition?: WeatherCondition | null;
}

/**
 * Weather. `state` is the current condition (one of HA's {@link WeatherCondition}s; assigning another throws a
 * `TypeError`), the current measurements are observable properties in the units the options give.
 *
 * Decorated, a getter/accessor returns the condition and the measurements together ({@link WeatherState}).
 *
 * Forecasts: `on_forecast_daily()`, `on_forecast_hourly()` and `on_forecast_twice_daily()` return the forecast
 * ({@link Forecast}s, `null` for none) when HA asks for it. HA offers a forecast kind only if its handler is set when the
 * entity registers. HA asks again when something subscribed to the forecasts; call `forecasts_changed()` when they change.
 *
 * Always uses the `integration` entity backend, whatever the HA plugin's `entities` option says: HA's MQTT has no
 * weather platform.
 */
export class TDWeather extends EnumEntityClass<WeatherCondition, WeatherServices, WeatherOptions> {
    /** The HA domain */
    static domain = "weather";
    /** @internal HA's MQTT has no weather platform */
    static backend: EntityBackendKind = "websocket";

    static { this._defaultAutocleaner(); }

    protected get states() { return CONDITIONS }
    protected get stateNoun() { return "condition" }

    /** The condition and every measurement at once; a measurement left out becomes unknown */
    @action applyDecoratedValue(value: WeatherState | null | undefined) {
        this.state = value?.condition ?? undefined;
        for (const key of MEASUREMENTS) (this as WeatherMeasurements)[key] = value?.[key] as any;
    }

    @observable accessor temperature: number | undefined;
    @observable accessor apparent_temperature: number | undefined;
    @observable accessor dew_point: number | undefined;
    /** Relative humidity, % */
    @observable accessor humidity: number | undefined;
    @observable accessor pressure: number | undefined;
    @observable accessor wind_speed: number | undefined;
    /** Wind direction: degrees or a compass point (`"NW"`) */
    @observable accessor wind_bearing: number | string | undefined;
    @observable accessor wind_gust_speed: number | undefined;
    @observable accessor visibility: number | undefined;
    @observable accessor uv_index: number | undefined;
    /** Cloud coverage, % */
    @observable accessor cloud_coverage: number | undefined;
    @observable accessor ozone: number | undefined;

    /** Have HA fetch the forecasts of `types` (all if none given) again, for what subscribed to them (e.g. a dashboard card) */
    forecasts_changed(...types: ForecastType[]) {
        this.fire_in_ha(types.length ? { forecast_types: types } : {});
    }

    protected validate_options() {
        super.validate_options();
        const o = this.options;
        for (const [option, units] of Object.entries(UNITS)) {
            const unit = o?.[option as keyof typeof UNITS];
            if (unit != null && !(units as readonly string[]).includes(unit)) {
                throw new TypeError(`${option} '${unit}' is not one of ${units.join(", ")}`);
            }
        }
        if (o?.precision != null && ![0.1, 0.5, 1].includes(o.precision)) throw new TypeError(`precision must be 0.1, 0.5 or 1, got ${o.precision}`);
    }

    // #region Websocket (integration) encoding

    protected ha_properties() {
        const o = this.options;
        return {
            ...super.ha_properties(),
            condition: this.getState() ?? null,
            native_temperature: this.temperature ?? null,
            native_apparent_temperature: this.apparent_temperature ?? null,
            native_dew_point: this.dew_point ?? null,
            humidity: this.humidity ?? null,
            native_pressure: this.pressure ?? null,
            native_wind_speed: this.wind_speed ?? null,
            wind_bearing: this.wind_bearing ?? null,
            native_wind_gust_speed: this.wind_gust_speed ?? null,
            native_visibility: this.visibility ?? null,
            uv_index: this.uv_index ?? null,
            cloud_coverage: this.cloud_coverage ?? null,
            ozone: this.ozone ?? null,
            ...definedProperties({
                native_temperature_unit: o?.temperature_unit,
                native_pressure_unit: o?.pressure_unit,
                native_wind_speed_unit: o?.wind_speed_unit,
                native_visibility_unit: o?.visibility_unit,
                native_precipitation_unit: o?.precipitation_unit,
                precision: o?.precision,
            }),
            supported_features: FORECAST_TYPES.filter(t => this[`on_forecast_${t}`]).map(t => `forecast_${t}`),
        };
    }

    protected ws_services(): WsServiceDecoders<WeatherServices> {
        return {
            ...super.ws_services(),
            forecast_daily: () => [],
            forecast_hourly: () => [],
            forecast_twice_daily: () => [],
        };
    }

    protected ws_results(): WsResultEncoders<WeatherServices> {
        return {
            ...super.ws_results(),
            forecast_daily: (r) => checkForecasts(r),
            forecast_hourly: (r) => checkForecasts(r),
            forecast_twice_daily: (r) => checkForecasts(r, true),
        };
    }

    // #endregion
}

/** `on_forecast_*` handlers, called when HA asks for a forecast */
export interface TDWeather extends CommandHandlers<WeatherServices, Forecast[] | null> { }
