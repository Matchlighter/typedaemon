
import * as cron from "cron-parser";
import * as ne from "nearley";
import * as SunCalc from "suncalc";
import moment from "moment-timezone";
import { _getGlobalState, createAtom } from "mobx";

import { current } from "../../hypervisor/current";
import { callbackName } from "../../common/util";
import { callback_or_decorator2 } from "../../plugins/util";

import { sleep } from "../sleep";
import { logPluginClientMessage } from "../../hypervisor/logging";
import { bind_callback_env, get_plugin, handle_client_error } from "../../plugins/base";
import type { HomeAssistantPlugin } from "../../plugins/home_assistant/plugin";
import { ResumableCallbackPromise } from "../resumable/resumable_method";
import { sleep_until } from "../sleep";
import { toMs, type Duration } from "../../common/duration";

import grammar_cmp from "./schedule2_grammar";
import type { ScheduleDefinition, ScheduleTracker } from "./registry";

const grammar = ne.Grammar.fromCompiled(grammar_cmp)

function isCronValid(freq) {
    var cronregex = new RegExp(/^(\*|([0-9]|1[0-9]|2[0-9]|3[0-9]|4[0-9]|5[0-9])|\*\/([0-9]|1[0-9]|2[0-9]|3[0-9]|4[0-9]|5[0-9])) (\*|([0-9]|1[0-9]|2[0-3])|\*\/([0-9]|1[0-9]|2[0-3])) (\*|([1-9]|1[0-9]|2[0-9]|3[0-1])|\*\/([1-9]|1[0-9]|2[0-9]|3[0-1])) (\*|([1-9]|1[0-2])|\*\/([1-9]|1[0-2])) (\*|([0-6])|\*\/([0-6]))$/);
    return cronregex.test(freq);
}

/** What {@link schedule} accepts: a schedule string, or a `Date` to run once at */
export type Schedule = TimeBound;

/** A fixed point in time */
export type Instant = Date | moment.Moment;

/** A time in the {@link schedule} format, or a fixed instant */
export type TimeBound = string | Instant;

/** A scheduled callback */
export interface SchedulerHandler {
    (): void;
}

/** A location for sun-relative times */
export type SunConfig = {
    /** Degrees */
    lat,
    /** Degrees */
    long,
    /** Meters */
    elev?,
}

/**
 * Where a location comes from:
 * - `"ha:default"`: Home Assistant (the `home_assistant` plugin); `"ha:<plugin id>"` for another HA plugin instance
 * - `"td"`: `location` in the TypeDaemon config
 * - a {@link SunConfig}
 *
 * An `ha:` source that gives nothing (no such plugin configured) falls back to `"td"`.
 * Unset: `"td"` when `location.latitude`/`location.longitude` are set in the TypeDaemon config, else `"ha:default"`.
 */
export type SunOptions = "td" | `ha:${string}` | SunConfig

/** Timezone and location options of the schedule helpers */
export interface ScheduleOpts {
    /** Location for sun-relative times; see {@link SunOptions} */
    sun?: SunOptions;
    /**
     * Timezone of the times. An IANA name (`"America/Denver"`), `"td"` for `location.timezone` in the TypeDaemon config,
     * or `"ha:default"`/`"ha:<plugin id>"` for Home Assistant's. Unset: `"td"` when `location.timezone` is set in the
     * TypeDaemon config, else `"ha:default"` (which itself falls back to `"td"` when there is no HA plugin).
     * A timezone written in the schedule string wins. If none is found, one is guessed and a warning logged.
     */
    timezone?: string;
}

/**
 * Run a callback on a recurring schedule, or once at a `Date`.
 *
 * Use as a method decorator (`@schedule.schedule("7:00 AM")`) or call it: `schedule.schedule("7:00 AM")(fn)`
 * returns a function that cancels the schedule. Schedules end when the app stops; they are not saved.
 *
 * Accepts a 5-field cron string (`minute hour day month weekday`) where each field is a number, `*` or `*` + `/n`
 * (no ranges, lists or names; use the format below for those), or a string in one of the following formats:
 * - `2023/05/30 4:23:00 PM`
 * - `2023/05/30 16:23:00`
 * - `4:23:00 PM`
 * 
 * Any numeric component can be replaced with a `*` or a cron-like pattern in curly braces, like so:
 * - `{*}/{9-12/2}/{1,15} *:30:00 PM` (Runs half-past each hour on the 1st and 15th of October and December)
 * 
 * Specific weekdays may be specified before the time part:
 * - `MON 4:23:00 PM`
 * - `MON-FRI 4:23:00 PM`
 * - `{*}/{*}/{1-15} MON,TUE 4:23:00 PM` (Runs every Monday and Tuesday during the first half of the month: unlike cron, a day must match both the date and the weekday)
 * 
 * A timezone may be suffixed to the time, like so:
 * - `4:23:00 PM America/Denver`
 * - `4:23:00 PM -07:00`
 * 
 * Schedules can also be created relative to sunrise or sunset:
 * - `2023/05/30 sunset+1:00`
 * - `2023/05/30 sunrise-1:00:30`
 * - `sunrise-1:00:30`
 * - `sunset-30m`, `sunrise+1h30m` (offset as a duration, as in {@link run_in}, without spaces)
 * - `dawn`, `dusk`, `solar_noon`, with the same offsets
 *
 * `noon` and `midnight` stand for `12:00` and `0:00`.
 *
 * A string is read as a time if this format accepts it, else as a duration. Durations such as `"5m"` are rejected:
 * use {@link run_every} or {@link run_in}.
 * Times use TypeDaemon's `location` when configured, else Home Assistant's; see {@link ScheduleOpts}.
 */
export const schedule = callback_or_decorator2((func: SchedulerHandler, sched: Schedule, options?: ScheduleOpts) => {
    if (typeof sched == "string") {
        if (isCronValid(sched)) {
            // https://www.npmjs.com/package/cron-parser
            const tz = resolveTimezone({
                // parsed: , // TODO Support cron with TZ appended
                passed: options?.timezone,
            });
            const parsed = cron.parseExpression(sched, { tz });

            return scheduleRecurring(() => {
                parsed.reset(Date.now());
                return parsed.next().toDate();
            }, func, { expression: sched, kind: 'cron', method: callbackName(func) })
        } else {
            const when = _parseTimeOrDuration(sched, options);
            if (when.kind == 'duration') {
                throw new Error(`Schedule string ${JSON.stringify(sched)} is ambiguous. Did you mean to use run_every or run_in?`);
            }
            const time = when.time;

            return scheduleRecurring(() => time.nextAfter(Date.now())?.toDate(), func, { expression: sched, kind: time.sunRelative ? 'sun' : 'cron', method: callbackName(func) })
        }
    }

    // Run once at the date
    if (sched instanceof Date || moment.isMoment(sched)) {
        const at = moment(sched).toDate();
        return scheduleOnce(at, func, { expression: at.toISOString(), kind: 'at', method: callbackName(func) });
    }
})

const isHASource = (token: any): token is `ha:${string}` => typeof token == 'string' && token.startsWith('ha:');

function getHAConfig(token: any) {
    if (isHASource(token)) {
        let plg_name = token.substring(3);

        const plg = get_plugin(plg_name == "default" ? "home_assistant" : plg_name) as HomeAssistantPlugin;
        if (!plg && plg_name != "default") throw new Error(`Tried to load location info from HA '${plg_name}', but no such plugin exists!`);

        return plg?.ha_config;
    }
    return null;
}

/** Resolution order: written in the schedule string, then passed, then the TypeDaemon config, then Home Assistant */
function resolveTimezone(opts: { parsed?: any, passed?: string }) {
    const tdcfg = current.hypervisor?.currentConfig;

    let tz = opts.parsed;

    if (!tz) {
        const source = opts.passed ?? (tdcfg?.location?.timezone ? "td" : "ha:default");
        const hacfg = getHAConfig(source);
        // An `ha:` source that gives nothing (e.g. no home_assistant plugin) falls back to the TypeDaemon location
        tz = hacfg ? hacfg.time_zone : isHASource(source) ? undefined : source;
    }

    if (!tz || tz == "td") {
        tz = tdcfg?.location?.timezone;
    }

    if (typeof tz == "object" && "dir" in (tz || {})) {
        return `${tz.dir}${tz.hour.toString().padStart(2, '0')}:${(tz.minute || 0).toString().padStart(2, '0')}`;
    }

    if (!tz) {
        tz = moment.tz.guess();
        // TODO Only log once per app
        logPluginClientMessage("Scheduler", "warn", `Scheduling based on a time, but no timezone set. Guessing ${tz}`);
    }

    return tz;
}

/** Resolution order: passed, then the TypeDaemon config, then Home Assistant */
function resolveSunConfig(sun_options: SunOptions | undefined): SunConfig {
    const tdcfg = current.hypervisor?.currentConfig;
    sun_options ??= tdcfg?.location?.latitude != null && tdcfg?.location?.longitude != null ? "td" : "ha:default";

    const hacfg = getHAConfig(sun_options);
    if (hacfg) {
        sun_options = {
            lat: hacfg.latitude,
            long: hacfg.longitude,
            elev: hacfg.elevation,
        }
    }

    // An `ha:` source that gives nothing (e.g. no home_assistant plugin) falls back to the TypeDaemon location
    if (sun_options == "td" || isHASource(sun_options)) {
        sun_options = {
            lat: tdcfg?.location?.latitude,
            long: tdcfg?.location?.longitude,
            elev: tdcfg?.location?.elevation,
        }
    }

    if (!sun_options || typeof sun_options != "object") {
        throw new Error(`Tried to schedule something in relation to the sun, but could not determine location. You need to configure HA or TypeDaemon appropriately.`);
    }

    return sun_options;
}

/**
 * The time `sched` (same format as {@link schedule}, eg `"7:00 AM"`, `"sunset"`) falls at today, as a moment;
 * null if it doesn't fall today (eg `"MON 7:00 AM"` on a Tuesday, or no sunset near the poles).
 *
 * A sun offset (`"sunset-30m"`) is rejected: whether it means today's sunset or a time falling today is ambiguous.
 * Adjust the result instead: `parseTimeOfDay("sunset")?.subtract(30, "m")`. See {@link nextOccurrence}, which takes one.
 *
 * "Today" is taken in the same timezone the time is read in: one written in `sched`, else the one described in
 * {@link ScheduleOpts}.
 */
export const parseTimeOfDay = (sched: string, options?: ScheduleOpts): moment.Moment | null => {
    const parsed = _parseTDFormatInternal(sched, options);
    if (parsed.sunOffset) {
        throw new Error(`parseTimeOfDay doesn't take a sun offset (${JSON.stringify(sched)}); adjust the result instead, eg parseTimeOfDay("sunset")?.subtract(30, "m")`);
    }
    const today = nowIn(parsed.tz).startOf('day');
    // nextAfter excludes its argument; step back so a time at exactly midnight counts
    const at = parsed.nextAfter(today.valueOf() - 1);
    return at && at.isBefore(today.clone().add(1, 'day')) ? at : null;
}

/** Options of {@link nextOccurrence} and {@link previousOccurrence} */
export interface OccurrenceOpts extends ScheduleOpts {
    /** Search from this instant instead of now, eg the first sunrise after a given sunset */
    from?: Instant;
}

/**
 * The next occurrence of `sched` (same format as {@link schedule}, eg `"7:00 AM"`, `"sunset-30m"`) after now (or
 * `options.from`), as a moment; null if there is none (eg a date that has passed). Same timezone rules as {@link schedule}.
 */
export const nextOccurrence = (sched: string, options?: OccurrenceOpts): moment.Moment | null => {
    const from = options?.from != null ? moment(options.from).valueOf() : Date.now();
    return _parseTDFormatInternal(sched, options).nextAfter(from);
}

/**
 * The most recent occurrence of `sched` (same format as {@link schedule}, eg `"7:00 AM"`, `"sunset-30m"`) at or
 * before now (or `options.from`), as a moment; null if there is none (eg a date still to come). Same timezone rules
 * as {@link schedule}.
 */
export const previousOccurrence = (sched: string, options?: OccurrenceOpts): moment.Moment | null => {
    const from = options?.from != null ? moment(options.from).valueOf() : Date.now();
    // prevBefore excludes its argument; step forward so an occurrence at exactly `from` counts
    return _parseTDFormatInternal(sched, options).prevBefore(from + 1);
}

/** `bound` as occurrences: a parsed time, or a fixed instant that occurs once */
const boundOccurrences = (bound: TimeBound, options?: ScheduleOpts) => {
    if (typeof bound == "string") return { ..._parseTDFormatInternal(bound, options), fixed: false };
    const at = moment(bound);
    return {
        fixed: true,
        nextAfter: (date: number) => at.valueOf() > date ? at : null,
        prevBefore: (date: number) => at.valueOf() < date ? at : null,
    };
}

/**
 * True if the current time is within [start, end): the last occurrence of `start` is no older than the last
 * occurrence of `end`. String bounds use the {@link schedule} time format (incl. weekdays, sun-relative and tz), with
 * the same timezone rules. If end <= start, the range wraps past midnight; `"FRI 10:00 PM"`–`"SAT 2:00 AM"` spans the night.
 *
 * A `Date` or moment bound is a fixed instant, occurring once: `nowIsBetween(snoozedAt, "7:00 AM")` is true from
 * `snoozedAt` until the next 7:00 AM. With two fixed instants, it is plainly `start <= now < end`.
 *
 * Observable: inside a MobX derivation (computed/autorun/reaction), dependents re-evaluate at the next start/end boundary.
 */
export const nowIsBetween = (start: TimeBound, end: TimeBound, options?: ScheduleOpts) => {
    const now = Date.now();
    const startTime = boundOccurrences(start, options);
    const endTime = boundOccurrences(end, options);
    if (_getGlobalState().trackingDerivation) {
        // Invalidate at the next boundary; timer only lives while observed
        const flips = [startTime.nextAfter(now), endTime.nextAfter(now)].filter(m => m).map(m => m.valueOf());
        if (flips.length) {
            const nextFlip = Math.min(...flips);
            let timer: ReturnType<typeof setTimeout>;
            const atom = createAtom("nowIsBetween",
                () => { timer = setTimeout(() => atom.reportChanged(), Math.min(Math.max(nextFlip - Date.now(), 0), 2 ** 31 - 1)) },
                () => clearTimeout(timer),
            );
            atom.reportObserved();
        }
    }
    // prevBefore excludes its argument; step forward so a bound at exactly now counts
    const lastStart = startTime.prevBefore(now + 1);
    const lastEnd = endTime.prevBefore(now + 1);
    // Two instants can't wrap: start <= now < end
    if (startTime.fixed && endTime.fixed) return !!lastStart && !lastEnd;
    return !!lastStart && (!lastEnd || lastStart.valueOf() >= lastEnd.valueOf());
}

/** Milliseconds in `dur`: milliseconds, or a duration string such as `"5m"` or `"1h 30m"`. Throws on a string that isn't a duration */
export const parseDuration = (dur: Duration) => toMs(dur);

/** @internal A parsed time in the {@link schedule} format */
export type TDTime = ReturnType<typeof buildTDTime>;

/**
 * @internal Read `str` as a time in the {@link schedule} format, else as a duration. Throws if it is neither.
 * The one place that decides which of the two a string is.
 */
export const _parseTimeOrDuration = (str: string, options?: ScheduleOpts): { kind: 'time', time: TDTime } | { kind: 'duration', ms: number } => {
    const syntax = parseTDSyntax(str);
    if (syntax) return { kind: 'time', time: buildTDTime(str, syntax, options) };
    let ms: number;
    try {
        ms = toMs(str);
    } catch {
        throw new Error(`${JSON.stringify(str)} is neither a time (eg "7:00 AM", "sunset-30m") nor a duration (eg "5m")`);
    }
    return { kind: 'duration', ms };
}

/** @internal Read `sched` as a time in the {@link schedule} format. Throws if it isn't one */
export const _parseTDFormatInternal = (sched: string, options?: ScheduleOpts) => {
    const syntax = parseTDSyntax(sched);
    if (!syntax) throw new Error(`Invalid time: ${JSON.stringify(sched)}`);
    return buildTDTime(sched, syntax, options);
}

/** @internal The next occurrence of `time` from now, as a Date. Throws if there is none */
export const _requireNextDate = (time: TDTime, expression: string) => {
    const at = time.nextAfter(Date.now());
    if (!at) throw new Error(`${JSON.stringify(expression)} has no future occurrence`);
    return at.toDate();
}

/** The grammar's reading of `sched`, or null if it doesn't parse */
const parseTDSyntax = (sched: string) => {
    const parser = new ne.Parser(grammar);
    try {
        parser.feed(sched.trim().toUpperCase());
    } catch {
        return null;
    }
    return parser.results[0] ?? null;
}

const buildTDTime = (sched: string, parsed: any, options?: ScheduleOpts) => {
    // 2023/05/30 4:23:00 PM
    // 16:23:00
    // 4:23:00 PM
    // 4:23 PM
    // */*/{15,30} 4:23:00 PM
    // */{5-8}/10 4:23:00 PM
    // */{*/3}/10 4:23:00 PM
    // */{*}/10 4:23:00 PM
    // */{*}/10 MON 4:23:00 PM
    // */{*}/10 MON-FRI 4:23:00 PM
    // */{*}/10 MON,THU 4:23:00 PM
    // */{*}/10 MON,THU 4:23:00 PM America/Denver
    // */{*}/10 MON,THU 4:23:00 PM -07:00
    // */{*}/10 sunset+4:23:00

    parsed.date ||= { year: '*', month: '*', day: '*' };
    parsed.day_of_week ||= '*';

    const tz = resolveTimezone({ parsed: parsed.time?.tz, passed: options?.timezone });

    // Sun-relative time
    if (parsed.time?.ref) {
        const srel_cron = parseTDCron([
            "59",
            "59",
            "23",
            parsed.date.day,
            parsed.date.month,
            parsed.day_of_week,
            parsed.date.year,
        ], tz);

        const offsetMs = sunOffsetMs(parsed.time.offset);
        const slack = Math.abs(offsetMs) + 2 * 86_400_000;

        const ref: keyof SunCalc.GetTimesResult = parsed.time.ref;

        /** The sun event (plus offset) on `dt`'s day, or null if it doesn't happen that day (polar day/night) */
        const sunTimeOn = (dt: moment.Moment) => {
            const mdt = dt.clone().tz(tz);
            const dtStart = mdt.clone().startOf('day');
            const dtEnd = mdt.clone().endOf('day');
            const sun_config = resolveSunConfig(options?.sun);

            let chosen: moment.Moment | null = null;

            // suncalc is affected by the time-part of the passed Date and I'm not sure how to fix that cleanly
            const dateTrials = [0, -1, 1];
            for (let dto of dateTrials) {
                const mdto = mdt.clone();
                mdto.add(dto, 'days');

                const suntimes = SunCalc.getTimes(mdto.toDate(), sun_config.lat, sun_config.long, sun_config.elev);
                const refdt = suntimes[ref];
                if (dtStart.isBefore(refdt) && dtEnd.isAfter(refdt)) {
                    chosen = toMoment(refdt);
                    break;
                }
            }

            return chosen && chosen.add(offsetMs, 'ms');
        }

        return {
            tz,
            sunRelative: true,
            /** Whether an offset was written (`sunset-30m`) */
            sunOffset: !!parsed.time.offset,
            // Walk matching days until one has the event at or past `date`. Starts `slack` early, since the offset can
            // move a day's event into a neighbouring day. Ends: srel_cron gives null past its range
            nextAfter(date: number) {
                for (let day = srel_cron.nextAfter(date - slack); day; day = srel_cron.nextAfter(day.getTime())) {
                    const at = sunTimeOn(toMoment(day));
                    if (at && !at.isBefore(date)) return at;
                }
                return null;
            },
            prevBefore(date: number) {
                for (let day = srel_cron.prevBefore(date + slack); day; day = srel_cron.prevBefore(day.getTime())) {
                    const at = sunTimeOn(toMoment(day));
                    if (at && !at.isAfter(date)) return at;
                }
                return null;
            }
        }

    } else {
        const cron_time = parseTDCron([
            parsed.time.second || '0',
            parsed.time.minute,
            applyMeridian(parsed.time.hour, parsed.time.meridian),
            parsed.date.day,
            parsed.date.month,
            parsed.day_of_week,
            parsed.date.year,
        ], tz);

        return {
            tz,
            sunRelative: false,
            sunOffset: false,
            nextAfter(date: number) {
                const next_time = cron_time.nextAfter(date);
                return next_time && toMoment(next_time);
            },
            prevBefore(date: number) {
                const prev_time = cron_time.prevBefore(date);
                return prev_time && toMoment(prev_time);
            }
        }
    }
}

/** Signed milliseconds of a sun offset: a clock form (`-0:30`) or a duration (`-30m`) */
const sunOffsetMs = (off: { dir: '+' | '-', duration?: string, hour?: any, minute?: any, second?: any } | null) => {
    if (!off) return 0;
    const ms = off.duration != null
        ? toMs(off.duration.toLowerCase())
        : ((Number(off.hour) || 0) * 3600 + (Number(off.minute) || 0) * 60 + (Number(off.second) || 0)) * 1000;
    return off.dir == '-' ? -ms : ms;
}

/** The current time in `tz`: an IANA name or a `±HH:MM` offset, as `resolveTimezone` returns */
const nowIn = (tz: string) => /^[+-]\d{2}:\d{2}$/.test(tz) ? moment().utcOffset(tz) : moment().tz(tz);

const toMoment = (date: cron.CronDate | Date) => {
    if (date instanceof Date) {
        return moment(date)
    } else {
        return moment(date.toDate());
    }
}

const applyMeridian = (hour: any, meridian: 'AM' | 'PM') => {
    if (hour == '*') {
        if (meridian == 'AM') return { type: 'range', left: 0, right: 11 };
        if (meridian == 'PM') return { type: 'range', left: 12, right: 23 };
        return "*"
    };

    if (!meridian) return hour;
    const diff = meridian == "PM" ? 12 : 0;
    if (typeof hour == 'string') hour = parseInt(hour);
    if (hour == 12) hour = 0;
    if (typeof hour == 'number') return hour + diff;
    if (Array.isArray(hour)) return hour.map(h => applyMeridian(h, meridian));
    if (hour.type == "range") return {
        ...hour,
        left: applyMeridian(hour.left, meridian),
        right: applyMeridian(hour.right, meridian),
    };
    if (hour.type == "modulo") return {
        ...hour,
        left: applyMeridian(hour.left, meridian),
    };
}

const cronifyBit = (bit) => {
    if (typeof bit == 'string') return bit;
    if (typeof bit == 'number') return String(bit);
    if (Array.isArray(bit)) return bit.join(',')
    if (bit.type == "range") return `${bit.left}-${bit.right}`;
    if (bit.type == "modulo") return `${cronifyBit(bit.left)}/${bit.right}`;
}

const cronifyBits = (bits: any[]) => {
    return bits.map(cronifyBit).join(' ')
}

/**
 * Parse TD-format cron `bits` (second, minute, hour, day, month, weekday, year). Unlike plain cron, which runs on days
 * matching EITHER a restricted day-of-month or a restricted weekday, days must match BOTH.
 * `nextAfter`/`prevBefore` return null when nothing matches within 5 years of parsing.
 */
const parseTDCron = (bits: any[], tz: string) => {
    const options: cron.ParserOptions = {
        tz,
        startDate: moment().subtract(5, 'year').toDate(),
        endDate: moment().add(5, 'year').toDate(),
    };
    const weekdays = new Set(cron.parseExpression(cronifyBits(bits), options).fields.dayOfWeek.map(d => d % 7));
    // Days matching the date part; the weekday part is checked below
    const days = cron.parseExpression(cronifyBits(bits.with(5, '*')), options);

    const step = (from: number, reverse: boolean) => {
        try {
            while (true) {
                days.reset(new Date(from));
                const found = reverse ? days.prev() : days.next();
                if (weekdays.has(found.getDay())) return found;
                // Skip the rest of the day, just past its edge since the search excludes `from`
                if (reverse) {
                    found.subtractDay();
                    from = found.getTime() + 1;
                } else {
                    found.addDay();
                    from = found.getTime() - 1;
                }
            }
        } catch (e) {
            // Out of the timespan range
            return null;
        }
    }

    return {
        nextAfter: (date: number) => step(date, false),
        prevBefore: (date: number) => step(date, true),
    }
}

/** A duration as written in a call, for the dashboard: `'5m'` or `300000` */
const quoteDuration = (d: Duration) => typeof d == "string" ? `'${d}'` : String(d);

const schedule_cleanups = () => current.application.cleanups.unorderedGroup("schedules");

function runAtDate(date: Date, func: () => any) {
    const now = (new Date()).getTime();
    const then = date.getTime();
    const diff = Math.max((then - now), 0);
    if (diff > 0x7FFFFFFF) // setTimeout limit is MAX_INT32=(2^31-1)
        return setTimeout(function () { runAtDate(date, func); }, 0x7FFFFFFF);
    else
        return setTimeout(func, diff);
}

const trackSchedule = (def: ScheduleDefinition) => current.application.schedules.add(def);

/**
 * Arm a timer for `callback`. A `track`ed timer reports when it is waiting for, and how the callback went.
 * `after` continues once the callback has run, successfully or not.
 */
function scheduleTimer(when: Date, callback: () => any, track?: ScheduleTracker, after?: () => void) {
    const bound = bind_callback_env(callback);

    track?.armed(when);
    const handle = runAtDate(when, async () => {
        track?.armed(undefined);
        let result: 'ok' | 'error' = 'ok';
        const startedAt = Date.now();
        try {
            await bound();
        } catch (e) {
            // Logged for the app instead of escaping as an unhandled rejection that would end a recurring schedule
            result = 'error';
            handle_client_error(e);
        }
        track?.fired(result, Date.now() - startedAt);
        after?.();
    });
    return schedule_cleanups().addExposed(() => {
        clearTimeout(handle);
    })
}

function scheduleOnce(when: Date, callback: () => any, def: ScheduleDefinition) {
    const track = trackSchedule(def);
    const dispose = scheduleTimer(when, callback, track);
    return () => {
        dispose();
        track.remove();
    }
}

function scheduleRecurring(computeNext: () => Date, callback: () => any, def: ScheduleDefinition) {
    const track = trackSchedule(def);
    let cancelled = false;
    let currentDisposer: () => void;

    const schedule_next = () => {
        if (cancelled) return;

        const nextTime = computeNext();

        if (!nextTime) {
            currentDisposer = null;
            track.armed(undefined);
            return
        }

        // ctx.logMessage('debug', `Scheduling recurring callback at ${nextTime.toISOString()}`)

        currentDisposer = scheduleTimer(nextTime, callback, track, schedule_next);
    }

    schedule_next();

    return () => {
        cancelled = true;
        currentDisposer?.();
        track.remove();
    }
}

/**
 * Run a function once after `period` (milliseconds, or a duration such as `"10m"`): `run_in("10m")(fn)`. Returns a function that cancels it.
 *
 * `run_in(period).persisted("method_name")` instead saves the timer, so it survives restarts, and then calls that
 * method of the app. It returns a function that cancels it.
 */
export function run_in(period: Duration) {
    const parsed = toMs(period);

    const func = (cb) => scheduleOnce(new Date(Date.now() + parsed), cb, { expression: `run_in(${quoteDuration(period)})`, kind: 'at', method: callbackName(cb) })

    /** Save the timer so it survives restarts, and call the app's method named `action` when it fires. Returns a function that cancels it */
    func.persisted = (action: string) => {
        const sleep_prom = sleep(parsed);
        new ResumableCallbackPromise(sleep_prom, action);
        return () => sleep_prom.cancel();
    }

    return func
}

/**
 * Run a function once at the next occurrence of `time` (the {@link schedule} format, eg `"7:00 AM"`), or at an
 * instant (a `Date` or moment; at once if it has passed): `run_at("7:00 AM")(fn)`. Returns a function that cancels it.
 *
 * `run_at(time).persisted("method_name")` instead saves the timer, so it survives restarts, and then calls that
 * method of the app. It returns a function that cancels it.
 */
export function run_at(time: TimeBound, options?: ScheduleOpts) {
    let run_time: Date;
    let def: Omit<ScheduleDefinition, 'method'>;
    if (typeof time == 'string') {
        const when = _parseTimeOrDuration(time, options);
        if (when.kind == 'duration') throw new Error(`run_at needs a time, not a duration (${JSON.stringify(time)}). Did you mean to use run_in?`);
        run_time = _requireNextDate(when.time, time);
        def = { expression: time, kind: when.time.sunRelative ? 'sun' : 'at' };
    } else {
        run_time = moment(time).toDate();
        def = { expression: run_time.toISOString(), kind: 'at' };
    }
    const func = (cb) => scheduleOnce(run_time, cb, { ...def, method: callbackName(cb) });

    /** Save the timer so it survives restarts, and call the app's method named `action` when it fires. Returns a function that cancels it */
    func.persisted = (action: string) => {
        const sleep_prom = sleep_until(run_time);
        new ResumableCallbackPromise(sleep_prom, action);
        return () => sleep_prom.cancel();
    }

    return func
}

/**
 * Run a function every `period` (milliseconds, or a duration such as `"10m"`): `run_every("10m")(fn)`. Returns a function that cancels it.
 * 
 * Note that runs will not be exactly `period` apart - the logic waits for the function to complete before scheduling the next run.
 */
export function run_every(period: Duration) {
    const parsed = toMs(period);
    if (parsed <= 0) throw new Error(`run_every needs a positive period, got ${JSON.stringify(period)}`);

    const func = (cb) => {
        return scheduleRecurring(() => new Date(Date.now() + parsed), cb, { expression: `run_every(${quoteDuration(period)})`, kind: 'interval', method: callbackName(cb) })
    }

    return func;
}
