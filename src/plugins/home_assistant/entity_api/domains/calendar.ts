import type { EntityBackendKind } from "../backends";
import { CommandHandlers, EntityClass, EntityOptionsCommon, InvalidServiceCall, WsServiceDecoders } from "./base";
import { dateOrDatetimeText, isDateText } from "./date_text";

/** Status of a calendar event (RFC 5545 `STATUS`, without `CANCELLED`: a calendar doesn't return cancelled events) */
export type CalendarEventStatus = "confirmed" | "tentative";

const STATUSES: readonly CalendarEventStatus[] = ["confirmed", "tentative"];

/** An event of a {@link TDCalendar} */
export interface CalendarEvent {
    summary: string;
    /**
     * When the event starts. Date-only text (`"2026-12-24"`) makes an all-day event (`end` is then date-only text too, and
     * the day after the last day: HA reads `start == end` as one day). Otherwise a datetime with a zone
     * (`"2026-12-24T09:30:00+01:00"`) or a `Date` (a point in time), and `end` is one too. Text, so the event survives a
     * JSON round trip
     */
    start: string | Date;
    /** When the event ends, of the same kind as `start`, and not before it */
    end: string | Date;
    description?: string;
    location?: string;
    /** Identifies the event in HA (`delete_event`, `update_event`). Unique in the calendar; assigned by the app */
    uid?: string;
    /** Identifies one occurrence of a recurring event */
    recurrence_id?: string;
    /** The recurrence rule of a recurring event: an RFC 5545 `RRULE` (`"FREQ=WEEKLY"`) */
    rrule?: string;
    status?: CalendarEventStatus;
}

/** What HA sends to create or change an event */
export type CalendarEventData = Pick<CalendarEvent, "summary" | "start" | "end" | "description" | "location" | "rrule">;

/** Which occurrences of a recurring event HA's change applies to */
export interface RecurrenceTarget {
    /** The occurrence; absent for the event itself */
    recurrence_id?: string;
    /** `"THISANDFUTURE"`: the occurrence and all later ones; absent for the occurrence alone */
    recurrence_range?: string;
}

export interface CalendarOptions extends EntityOptionsCommon { }

export type CalendarServices = {
    /** The events overlapping HA's time range, which is the range's start and end as points in time */
    get_events: [range: { start: Date, end: Date }];
    create_event: [event: CalendarEventData];
    update_event: [uid: string, event: CalendarEventData, recurrence: RecurrenceTarget];
    delete_event: [uid: string, recurrence: RecurrenceTarget];
}

const FIELDS = ["description", "location", "uid", "recurrence_id", "rrule"] as const;

/** The recurrence frequencies HA accepts (none more often than daily) */
const FREQS = ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"];
const RRULE_PARTS = ["FREQ", "UNTIL", "COUNT", "INTERVAL", "BYSECOND", "BYMINUTE", "BYHOUR", "BYDAY", "BYMONTHDAY", "BYYEARDAY", "BYWEEKNO", "BYMONTH", "BYSETPOS", "WKST"];

/** Why HA would refuse `rrule` (`KEY=VALUE` parts joined by `;`, with a `FREQ` HA accepts), or `undefined` */
function rruleProblem(rrule: string): string | undefined {
    const parts = new Map<string, string>();
    for (const part of rrule.split(";")) {
        const [key, value] = part.split("=", 2);
        if (!value || !RRULE_PARTS.includes(key)) return `'${part}' isn't a recurrence rule part (KEY=VALUE, without 'RRULE:')`;
        parts.set(key, value);
    }
    if (!FREQS.includes(parts.get("FREQ")!)) return `FREQ must be one of ${FREQS.join(", ")}`;
}

/**
 * `event` as HA's JSON (dates as text); throws a `TypeError` if it isn't an event. `full` is `false` for what HA sends
 * to create or change an event, which has no `uid`, `recurrence_id` or `status`.
 */
function checkEvent(event: any, full = true): Record<string, string> {
    const bad = (why: string) => new TypeError(`${JSON.stringify(event)} is not a valid calendar event: ${why}`);
    if (event == null || typeof event != "object") throw bad("not an object");
    if (typeof event.summary != "string" || !event.summary) throw bad("summary must be non-empty text");
    const start = dateOrDatetimeText(event.start), end = dateOrDatetimeText(event.end);
    if (start === undefined) throw bad("start must be a date or a datetime with a zone");
    if (end === undefined) throw bad("end must be a date or a datetime with a zone");
    if (isDateText(start) != isDateText(end)) throw bad("start and end must both be dates (an all-day event) or both datetimes");
    if (Date.parse(end) < Date.parse(start)) throw bad("end is before start");
    const out: Record<string, string> = { summary: event.summary, start, end };
    for (const field of FIELDS) {
        if (event[field] == null || (!full && ["uid", "recurrence_id"].includes(field))) continue;
        if (typeof event[field] != "string") throw bad(`${field} must be text`);
        const problem = field == "rrule" ? rruleProblem(event[field]) : undefined;
        if (problem) throw bad(`rrule ${problem}`);
        out[field] = event[field];
    }
    if (full && event.status != null) {
        if (!STATUSES.includes(event.status)) throw bad(`status '${event.status}' isn't one of ${STATUSES.join(", ")}`);
        out.status = event.status;
    }
    return out;
}

/** HA's JSON for `event`, `null` for none; throws a `TypeError` for anything else but a valid event */
const checkEventOrNull = (event: unknown) => event == null ? null : checkEvent(event);

/** HA's JSON for each of `events`; throws a `TypeError` for anything but a list of valid events */
function checkEvents(events: unknown): Record<string, string>[] {
    if (!Array.isArray(events)) throw new TypeError(`${JSON.stringify(events)} is not a list of calendar events`);
    return events.map(e => checkEvent(e));
}

/** Decode an event HA sends: its `dtstart` and `dtend` are our `start` and `end` */
function decodeEvent({ dtstart, dtend, ...rest }: Record<string, any>) {
    try {
        return checkEvent({ ...rest, start: dtstart, end: dtend }, false) as unknown as CalendarEventData;
    } catch (ex) {
        throw new InvalidServiceCall(ex.message);
    }
}

function decodeUid(uid: unknown) {
    if (typeof uid != "string" || !uid) throw new InvalidServiceCall("uid must be non-empty text");
    return uid;
}

function decodeRecurrence({ recurrence_id, recurrence_range }: Record<string, any>): RecurrenceTarget {
    for (const v of [recurrence_id, recurrence_range]) {
        if (v != null && typeof v != "string") throw new InvalidServiceCall("recurrence_id and recurrence_range must be text");
    }
    return { ...(recurrence_id != null && { recurrence_id }), ...(recurrence_range != null && { recurrence_range }) };
}

function decodeTime(data: Record<string, any>, field: string) {
    const text = dateOrDatetimeText(data[field]);
    if (text === undefined || isDateText(text)) throw new InvalidServiceCall(`${field} must be a datetime with a zone`);
    return new Date(text);
}

/**
 * Calendar. `state` is the calendar's current or next event (`CalendarEvent`, `null` for none), which HA shows: HA's
 * own state is `on` while the event is under way and `off` otherwise, and it shows the event's details as attributes.
 * Assign a new event or change it in place: it's observable. The event is validated (a `TypeError` when assigned, or
 * when sent for an event changed in place or provided by a decorated accessor). Persisted state is restored through
 * `state`, so dates may come back as text. HA switches `on` and `off` itself when the event starts and ends; once it's
 * over, assign the next one.
 *
 * Dates make all-day events and `Date`s or datetimes with a zone timed ones: see {@link CalendarEvent.start}.
 *
 * `on_get_events({ start, end })` returns the calendar's events in HA's range (`Date`s), as a list of
 * {@link CalendarEvent}s, which HA asks for when it shows the calendar or an automation reads it. Without a handler
 * HA's request fails.
 *
 * HA's changes go to `on_create_event(event)`, `on_update_event(uid, event, recurrence)` and
 * `on_delete_event(uid, recurrence)`. HA offers a change only if its handler is set when the entity registers.
 * Handlers change the calendar themselves: there are no optimistic updates. The app assigns the `uid` and may refuse or
 * alter a change (it may be a mirror of another service's calendar), and HA reads the result back through `state` and
 * `on_get_events`.
 *
 * Always uses the `integration` entity backend, whatever the HA plugin's `entities` option says: HA's MQTT has no
 * calendar platform.
 */
export class TDCalendar extends EntityClass<CalendarEvent | null, CalendarServices, CalendarOptions> {
    /** The HA domain */
    static domain = "calendar";
    /** @internal HA's MQTT has no calendar platform */
    static backend: EntityBackendKind = "websocket";

    static { this._defaultAutocleaner(); }

    /** Throws a `TypeError` if `value` isn't a valid event (or `null`) */
    protected checkState(value: CalendarEvent | null) {
        checkEventOrNull(value);
        return super.checkState(value);
    }

    // #region Websocket (integration) encoding

    protected ha_properties() {
        const features: string[] = [];
        if (this.on_create_event) features.push("create_event");
        if (this.on_delete_event) features.push("delete_event");
        if (this.on_update_event) features.push("update_event");
        return {
            ...super.ha_properties(),
            // As HA's JSON (dates as text)
            event: checkEventOrNull(this.getState()),
            supported_features: features,
        };
    }

    protected ws_services(): WsServiceDecoders<CalendarServices> {
        return {
            ...super.ws_services(),
            get_events: (data) => [{ start: decodeTime(data, "start_date"), end: decodeTime(data, "end_date") }],
            create_event: (data) => [decodeEvent(data)],
            update_event: (data) => [decodeUid(data.uid), decodeEvent(data.event ?? {}), decodeRecurrence(data)],
            delete_event: (data) => [decodeUid(data.uid), decodeRecurrence(data)],
        };
    }

    protected async ws_handle_service(service: string, data: Record<string, any>): Promise<unknown> {
        if (service != "get_events") return super.ws_handle_service(service, data);
        const args = this.ws_services().get_events!.call(this, data);
        // The handler's events are the answer, as JSON
        return checkEvents(await this.invoke("get_events", args));
    }

    // #endregion
}

/** `on_<service>` handlers, called for commands from HA */
export interface TDCalendar extends CommandHandlers<Omit<CalendarServices, "get_events">>, CommandHandlers<Pick<CalendarServices, "get_events">, CalendarEvent[]> { }
