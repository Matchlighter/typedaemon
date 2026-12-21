// ISO 8601 date and datetime text as HA reads it (Python's `date.fromisoformat`/`datetime.fromisoformat`): one checker
// for every domain that carries dates (date, datetime, todo, calendar, weather forecasts)

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ZONED_DATETIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|([+-])(\d{2})(?::?(\d{2}))?)$/i;

/** Whether the year, month and day exist (not `2026-02-30`): `Date.parse` rolls impossible days over, HA refuses them */
function realDate(y: number, m: number, d: number) {
    const date = new Date(Date.UTC(y, m - 1, d));
    return date.getUTCFullYear() == y && date.getUTCMonth() == m - 1 && date.getUTCDate() == d;
}

/** Whether `text` is a real calendar date as `YYYY-MM-DD` */
export function isISODate(text: string): boolean {
    const m = DATE.exec(text);
    return !!m && realDate(+m[1], +m[2], +m[3]);
}

/**
 * The instant of ISO 8601 datetime text with a UTC offset (`Z`, `±HH:MM`, `±HHMM` or `±HH`; `T` or a space between
 * date and time), or `undefined` if it isn't one or a part is out of range. Built from the parts, not `Date.parse`,
 * which rolls impossible values over and reads non-standard forms differently per runtime.
 */
export function parseZonedDateTime(text: string): Date | undefined {
    const m = ZONED_DATETIME.exec(text);
    if (!m) return undefined;
    const [y, mo, d, hh, mm, ss = 0] = m.slice(1, 7).map(v => v === undefined ? undefined : +v) as number[];
    const [frac, zone, sign, zh = "0", zm = "0"] = m.slice(7);
    if (!realDate(y, mo, d) || hh > 23 || mm > 59 || ss > 59 || +zh > 23 || +zm > 59) return undefined;
    const offset = zone.toUpperCase() == "Z" ? 0 : (sign == "-" ? -1 : 1) * (+zh * 60 + +zm);
    const ms = frac ? Math.floor(Number(frac) * 1000) : 0;
    return new Date(Date.UTC(y, mo - 1, d, hh, mm, ss, ms) - offset * 60_000);
}

/** Whether `text` is ISO 8601 datetime text with a UTC offset (see {@link parseZonedDateTime}) */
export function isZonedDateTime(text: string): boolean {
    return parseZonedDateTime(text) !== undefined;
}

/** Whether `text` is a date (`"2026-12-24"`) as opposed to a datetime, for text {@link dateOrDatetimeText} returned */
export const isDateText = (text: string) => DATE.test(text);

/**
 * `value` as HA's text, or `undefined` if it isn't a date or a datetime with a zone. A date is `"2026-12-24"`; a
 * datetime is ISO 8601 text with a zone (as given), or a `Date` (a point in time, so a datetime), which becomes UTC text.
 */
export function dateOrDatetimeText(value: unknown): string | undefined {
    if (value instanceof Date) return isNaN(value.getTime()) ? undefined : value.toISOString();
    if (typeof value != "string") return undefined;
    if (isISODate(value) || isZonedDateTime(value)) return value;
}
