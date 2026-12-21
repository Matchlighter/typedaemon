
import { TemporalEntityClass, TemporalOptions } from "./temporal";

/** A time of day as `HH:MM:SS` text, e.g. `"07:30:00"` (`HH:MM` is accepted wherever one is read) */
export type ISOTime = string;

/** Options of a {@link TDTime} */
export interface TimeOptions extends TemporalOptions { }

const ISO_TIME = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

/** Whether `value` is a time of day as `HH:MM` or `HH:MM:SS` */
export function isISOTime(value: string): boolean {
    return ISO_TIME.test(value);
}

/** `HH:MM` or `HH:MM:SS` as `HH:MM:SS` */
export function normalizeTime(value: string): ISOTime {
    return value.length == 5 ? `${value}:00` : value;
}

/**
 * Time: a time of day HA shows and sets. Works with both entity backends.
 *
 * `state` is a time of day as `HH:MM:SS` text ({@link ISOTime}), not a JS `Date` (an instant). `HH:MM` is accepted
 * too, in `state` and from HA, and normalized to `HH:MM:SS` (seconds `00`); fractions of a second and time zones
 * aren't supported, and other text throws a `TypeError` when assigned. `null` is unknown in HA.
 *
 * `on_set_value(time)` is called (with `HH:MM:SS`) when HA sets it; without a handler it's applied to `state`.
 */
export class TDTime extends TemporalEntityClass<ISOTime, TimeOptions> {
    /** The HA domain */
    static domain = "time";

    static { this._defaultAutocleaner(); }

    protected parseValue(iso: string): ISOTime | undefined {
        return isISOTime(iso) ? normalizeTime(iso) : undefined;
    }

    /** `value` is already `HH:MM:SS`: `state` normalizes it when set */
    protected formatValue(value: ISOTime): string {
        return value;
    }
}
