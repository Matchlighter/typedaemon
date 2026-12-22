# Calendars

`ha.entity.calendar` shows a calendar in HA. Its `state` is the calendar's current or next event (`{ summary, start, end, description?, location?, uid?, recurrence_id?, rrule?, status? }`), or `null` for none. HA's own state is `on` while that event is under way and `off` otherwise, and it shows the event's details as attributes. HA switches between them itself when the event starts and ends. Once the event is over, assign the next one. The event is observable and checked: a missing `summary`, `start` or `end`, an `end` before the `start`, a `start` and `end` of different kinds, or an unknown `status` throws a `TypeError`.

`start` and `end` are either dates or datetimes. Date-only text (`"2026-12-24"`) makes an all-day event, and `end` is then the day after its last day. Text with a zone (`"2026-12-24T09:30:00+01:00"`) or a `Date` (a point in time) makes a timed event. Both are sent as text, so events survive a JSON round trip, such as `persist_state`.

HA asks for a calendar's events in a time range when it shows the calendar or an automation reads it: `on_get_events({ start, end })` returns them as a list of events (the range is `Date`s). Without the handler HA's request fails. HA's changes go to `on_create_event(event)`, `on_update_event(uid, event, recurrence)` and `on_delete_event(uid, recurrence)`, where `recurrence` is `{ recurrence_id?, recurrence_range? }`. HA offers a change only if its handler is set when the entity registers.

There are no optimistic updates: a handler changes the app's calendar itself, and HA reads the result back from `state` and `on_get_events`.

```ts
const bins = new ha.entity.calendar("bins");
bins.state = { summary: "Recycling", start: "2026-12-17", end: "2026-12-18" };
bins.on_get_events = ({ start, end }) => events.filter(e => new Date(e.start) < end && new Date(e.end) > start);
bins.on_delete_event = (uid) => { events = events.filter(e => e.uid != uid); };
await ha.registerEntity(bins);
```
