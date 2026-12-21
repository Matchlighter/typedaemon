import { flush, recordHandlers, wsRegistered } from "../../../../../test/helpers/entity_api";
import { CalendarEvent, TDCalendar } from "./calendar";

const SERVICES = ["get_events", "create_event", "update_event", "delete_event"] as const;

const TIMED: CalendarEvent = { summary: "Recycling", start: "2026-12-17T07:00:00+00:00", end: "2026-12-17T08:00:00+00:00", uid: "r1" };
const ALL_DAY: CalendarEvent = { summary: "Garden waste", start: "2026-12-19", end: "2026-12-20", location: "Kerb" };

/** Call `service` as HA does; the reply to it */
async function call(ctx: Awaited<ReturnType<typeof wsRegistered>>, service: string, data: Record<string, any> = {}) {
    ctx.subs[0].callback({ call_id: "c1", service, data });
    await flush();
    return ctx.requests.find(r => r.type == "typedaemon/action/response" && r.call_id == "c1");
}

describe("TDCalendar websocket encoding", () => {
    it("is always created through the integration: HA's MQTT has no calendar platform", () => {
        expect(TDCalendar.backend).toBe("websocket");
        expect(TDCalendar.domain).toBe("calendar");
    });

    it("has no event and no features by default", async () => {
        const { subs } = await wsRegistered(new TDCalendar("ent1"));
        expect(subs[0].msg.ha_properties).toEqual({ name: "ent1", extra_state_attributes: {}, event: null, supported_features: [] });
    });

    it("sends the event, timed or all-day, and follows changes to it", async () => {
        const cal = new TDCalendar("ent1");
        cal.state = ALL_DAY;
        const { subs, requests } = await wsRegistered(cal);
        expect(subs[0].msg.ha_properties.event).toEqual(ALL_DAY);

        cal.state = TIMED;
        await flush();
        expect(requests.pop().ha_properties.event).toEqual(TIMED);

        // In place too
        cal.state!.summary = "Recycling (bring bins)";
        await flush();
        expect(requests.pop().ha_properties.event.summary).toBe("Recycling (bring bins)");

        cal.state = null;
        await flush();
        expect(requests.pop().ha_properties.event).toBeNull();
    });

    it("sends dates and datetimes as HA's text: a Date is a point in time, date-only text an all-day event", async () => {
        const cal = new TDCalendar("ent1");
        cal.state = { summary: "Call", start: new Date("2026-12-20T09:30:00Z"), end: new Date("2026-12-20T10:00:00Z") };
        const { subs } = await wsRegistered(cal);
        expect(subs[0].msg.ha_properties.event).toEqual({ summary: "Call", start: "2026-12-20T09:30:00.000Z", end: "2026-12-20T10:00:00.000Z" });
    });

    it("offers each event command only with its handler", async () => {
        const features = async (handlers: readonly string[]) => {
            const cal = new TDCalendar("ent1");
            for (const h of handlers) (cal as any)[`on_${h}`] = () => { };
            return (await wsRegistered(cal)).subs[0].msg.ha_properties.supported_features;
        };
        expect(await features(["get_events"])).toEqual([]);
        expect(await features(["create_event"])).toEqual(["create_event"]);
        expect(await features(["delete_event"])).toEqual(["delete_event"]);
        expect(await features(["update_event"])).toEqual(["update_event"]);
        expect(await features(SERVICES)).toEqual(["create_event", "delete_event", "update_event"]);
    });

    it("sends the event of a decorated accessor, not this.state", async () => {
        const cal = new TDCalendar("ent1");
        (cal as any).getState = () => TIMED;
        const { subs } = await wsRegistered(cal);
        expect(subs[0].msg.ha_properties.event).toEqual(TIMED);
    });

    it("survives a JSON round trip of the event, as a persisted state does", async () => {
        const cal = new TDCalendar("ent1");
        cal.state = { ...TIMED, start: new Date("2026-12-17T07:00:00Z"), end: new Date("2026-12-17T08:00:00Z") };
        const { subs } = await wsRegistered(cal);

        const restored = new TDCalendar("ent1");
        restored.setState(JSON.parse(JSON.stringify(cal.state)));
        expect((await wsRegistered(restored)).subs[0].msg.ha_properties.event).toEqual(subs[0].msg.ha_properties.event);
    });
});

describe("TDCalendar event validation", () => {
    const BAD: [string, any][] = [
        ["a missing summary", { start: "2026-12-19", end: "2026-12-20" }],
        ["a missing end", { summary: "A", start: "2026-12-19" }],
        ["a start that isn't a date", { summary: "A", start: "soon", end: "2026-12-20" }],
        ["an invalid Date", { summary: "A", start: new Date("nope"), end: "2026-12-20T10:00:00Z" }],
        ["a datetime without a zone", { summary: "A", start: "2026-12-19T09:00:00", end: "2026-12-19T10:00:00Z" }],
        ["an all-day start with a timed end", { summary: "A", start: "2026-12-19", end: "2026-12-20T10:00:00Z" }],
        ["an end before the start", { summary: "A", start: "2026-12-20T10:00:00Z", end: "2026-12-20T09:00:00Z" }],
        ["an all-day end before the start", { summary: "A", start: "2026-12-20", end: "2026-12-19" }],
        ["a non-text location", { summary: "A", start: "2026-12-19", end: "2026-12-20", location: 5 }],
        ["an unknown status", { summary: "A", start: "2026-12-19", end: "2026-12-20", status: "maybe" }],
        ["a non-object event", "Bins"],
        ["a day that doesn't exist", { summary: "A", start: "2026-02-30", end: "2026-03-01" }],
        ["hour 24", { summary: "A", start: "2026-12-19T09:00:00Z", end: "2026-12-19T24:00:00Z" }],
        ["an rrule with an 'RRULE:' prefix", { summary: "A", start: "2026-12-19", end: "2026-12-20", rrule: "RRULE:FREQ=WEEKLY" }],
        ["an rrule without FREQ", { summary: "A", start: "2026-12-19", end: "2026-12-20", rrule: "INTERVAL=2" }],
        ["an rrule more often than daily", { summary: "A", start: "2026-12-19", end: "2026-12-20", rrule: "FREQ=HOURLY" }],
        ["an empty rrule", { summary: "A", start: "2026-12-19", end: "2026-12-20", rrule: "" }],
    ];

    it("accepts an rrule HA accepts", () => {
        const cal = new TDCalendar("ent1");
        cal.state = { summary: "A", start: "2026-12-19", end: "2026-12-20", rrule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=SA" };
    });

    it.each(BAD)("refuses %s", (_title, event) => {
        const cal = new TDCalendar("ent1");
        expect(() => { cal.state = event }).toThrow(TypeError);
    });

    it("accepts no event", () => {
        const cal = new TDCalendar("ent1");
        cal.state = null;
        cal.state = undefined as any;
    });

    it("refuses an invalid event of a decorated accessor, keeping the last good one", () => {
        const cal = new TDCalendar("ent1");
        expect(() => cal.applyDecoratedValue({ summary: "A", start: "soon", end: "later" })).toThrow(/not a valid calendar event/);
        expect(cal.state).toBeUndefined();
    });
});

describe("TDCalendar commands over websocket", () => {
    it.each([
        ["create_event", { dtstart: "2026-12-19", dtend: "2026-12-20", summary: "Bins", rrule: "FREQ=WEEKLY" }, [{ summary: "Bins", start: "2026-12-19", end: "2026-12-20", rrule: "FREQ=WEEKLY" }]],
        [
            "update_event",
            { uid: "r1", event: { dtstart: "2026-12-17T07:00:00+00:00", dtend: "2026-12-17T08:00:00+00:00", summary: "Recycling" }, recurrence_id: "x", recurrence_range: "THISANDFUTURE" },
            ["r1", { summary: "Recycling", start: "2026-12-17T07:00:00+00:00", end: "2026-12-17T08:00:00+00:00" }, { recurrence_id: "x", recurrence_range: "THISANDFUTURE" }],
        ],
        ["update_event", { uid: "r1", event: { dtstart: "2026-12-19", dtend: "2026-12-20", summary: "Bins" } }, ["r1", { summary: "Bins", start: "2026-12-19", end: "2026-12-20" }, {}]],
        ["delete_event", { uid: "r1" }, ["r1", {}]],
        ["delete_event", { uid: "r1", recurrence_id: "x" }, ["r1", { recurrence_id: "x" }]],
    ])("%s calls its handler", async (service, data, args) => {
        const cal = new TDCalendar("uuid:ent1");
        const calls = recordHandlers(cal, SERVICES);
        const reply = await call(await wsRegistered(cal), service, data);
        expect(reply).not.toHaveProperty("error");
        expect(calls).toEqual([[service, args]]);
    });

    it("answers get_events with the handler's events as HA's JSON, for HA's range as Dates", async () => {
        const cal = new TDCalendar("uuid:ent1");
        let range: any;
        cal.on_get_events = ({ start, end }) => {
            range = { start, end };
            return [{ ...TIMED, start: new Date("2026-12-17T07:00:00Z"), end: new Date("2026-12-17T08:00:00Z") }, ALL_DAY];
        };
        const reply = await call(await wsRegistered(cal), "get_events", { start_date: "2026-12-16T00:00:00+01:00", end_date: "2026-12-23T00:00:00+01:00" });
        expect(range).toEqual({ start: new Date("2026-12-15T23:00:00Z"), end: new Date("2026-12-22T23:00:00Z") });
        expect(reply.response).toEqual([
            { ...TIMED, start: "2026-12-17T07:00:00.000Z", end: "2026-12-17T08:00:00.000Z" },
            ALL_DAY,
        ]);
    });

    it("fails get_events when the handler's events aren't valid", async () => {
        const cal = new TDCalendar("uuid:ent1");
        cal.on_get_events = () => [{ summary: "No end" } as any];
        const reply = await call(await wsRegistered(cal), "get_events", { start_date: "2026-12-16T00:00:00Z", end_date: "2026-12-23T00:00:00Z" });
        expect(reply.error).toMatch(/not a valid calendar event/);
    });

    it("refuses a range that isn't one", async () => {
        const cal = new TDCalendar("uuid:ent1");
        const calls = recordHandlers(cal, SERVICES);
        const reply = await call(await wsRegistered(cal), "get_events", { start_date: "soon", end_date: "2026-12-23T00:00:00Z" });
        expect(reply.error).toMatch(/start_date/);
        expect(calls).toEqual([]);
    });

    it("doesn't change the event itself: without a handler the call is refused", async () => {
        const cal = new TDCalendar("uuid:ent1");
        cal.state = TIMED;
        const reply = await call(await wsRegistered(cal), "delete_event", { uid: "r1" });
        expect(reply.error).toMatch(/No on_delete_event handler/);
        expect(cal.state).toEqual(TIMED);
    });

    it("refuses an event from HA that isn't one", async () => {
        const cal = new TDCalendar("uuid:ent1");
        const calls = recordHandlers(cal, SERVICES);
        const reply = await call(await wsRegistered(cal), "create_event", { dtstart: "2026-12-19", summary: "Bins" });
        expect(reply.error).toMatch(/not a valid calendar event/);
        expect(calls).toEqual([]);
    });
});
