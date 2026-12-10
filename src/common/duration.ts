import parse_duration from "parse-duration";

/** A length of time: milliseconds, or a duration string such as `"30s"`, `"5m"` or `"1h 30m"` (the `parse-duration` package) */
export type Duration = number | string;

/** Milliseconds in `d`. Throws on a string that isn't a duration */
export function toMs(d: Duration): number;
export function toMs<U extends null | undefined>(d: Duration | U): number | U;
export function toMs(d: Duration | null | undefined) {
    if (typeof d != "string") return d;
    const ms = parse_duration(d);
    if (ms == null || Number.isNaN(ms)) throw new Error(`Invalid duration: ${JSON.stringify(d)}`);
    return ms;
}
