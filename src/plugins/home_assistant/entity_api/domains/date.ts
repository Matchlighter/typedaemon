
import { isISODate } from "./date_text";
import { TemporalEntityClass, TemporalOptions } from "./temporal";

/** A calendar date as ISO 8601 `YYYY-MM-DD` text, e.g. `"2026-12-18"` */
export type ISODate = string;

/** Options of a {@link TDDate} */
export interface DateOptions extends TemporalOptions { }

/**
 * Date: a calendar date HA shows and sets. Works with both entity backends.
 *
 * `state` is a calendar date as ISO 8601 `YYYY-MM-DD` text ({@link ISODate}), not a JS `Date`: a `Date` is an instant,
 * whose calendar date depends on the time zone it's read in, so the same value could be a different day in HA. Text
 * passes through unchanged, and assigning text that isn't a real `YYYY-MM-DD` date throws a `TypeError`. For an
 * instant's date, convert explicitly with {@link TDDate.localDate} (the TypeDaemon process's time zone) or
 * `date.toISOString().slice(0, 10)` (UTC). `null` is unknown in HA.
 *
 * `on_set_value(date)` is called (with `YYYY-MM-DD`) when HA sets it; without a handler it's applied to `state`.
 */
export class TDDate extends TemporalEntityClass<ISODate, DateOptions> {
    /** The HA domain */
    static domain = "date";

    static { this._defaultAutocleaner(); }

    /**
     * The calendar date of the instant `date` in the TypeDaemon process's local time zone, as `YYYY-MM-DD`:
     * `ha.entity.date.localDate(new Date())` is today
     */
    static localDate(date: Date): ISODate {
        const pad = (n: number, w = 2) => String(n).padStart(w, "0");
        return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    }

    protected parseValue(iso: string): ISODate | undefined {
        return isISODate(iso) ? iso : undefined;
    }

    protected formatValue(value: ISODate): string {
        return value;
    }
}
