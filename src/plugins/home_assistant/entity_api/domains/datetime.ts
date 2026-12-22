import { parseZonedDateTime } from "./date_text";
import { TemporalEntityClass, TemporalOptions } from "./temporal";

/** Options of a {@link TDDateTime} */
export interface DateTimeOptions extends TemporalOptions { }

/**
 * Datetime: an instant HA shows and sets. Works with both entity backends.
 *
 * `state` is a JS `Date` (an instant). It's sent to HA as ISO 8601 in UTC (`2026-12-16T07:30:00.000Z`), which is how
 * HA stores and compares datetimes, so there's no time zone option: HA displays it in the user's own zone.
 * `null` is unknown in HA. ISO 8601 text with an offset assigned to `state` is converted to a `Date`; an invalid `Date`
 * or other text throws a `TypeError`.
 *
 * `on_set_value(date)` is called with a `Date` when HA sets it; without a handler it's applied to `state`. HA always
 * sends the offset, and a datetime without one (`2026-12-16T07:30:00`) is refused instead of guessed at.
 */
export class TDDateTime extends TemporalEntityClass<Date, DateTimeOptions> {
    /** The HA domain */
    static domain = "datetime";

    static { this._defaultAutocleaner(); }

    protected parseValue(iso: string): Date | undefined {
        return parseZonedDateTime(iso);
    }

    /** A valid `Date`, or ISO 8601 text with an offset (as `persist_state` restores it: JSON has no `Date`) */
    protected coerceState(value: unknown): Date | undefined {
        if (value instanceof Date) return isNaN(value.getTime()) ? undefined : value;
        return super.coerceState(value);
    }

    protected formatValue(value: Date): string {
        return value.toISOString();
    }
}
