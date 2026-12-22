# Dates and times

A `date`'s state is a calendar date as `YYYY-MM-DD` text (`"2026-12-18"`), and `on_set_value` receives the same. It isn't a JS `Date`, which is an instant: its calendar date depends on the time zone it's read in, so it could land on a different day in HA. To show an instant's date, convert it yourself: `ha.entity.date.localDate(new Date())` for TypeDaemon's time zone, or `new Date().toISOString().slice(0, 10)` for UTC. `null` shows as unknown.

A `time`'s state is a time of day as `HH:MM:SS` text (`"07:30:00"`), and `on_set_value` receives the same. `HH:MM` is accepted too, in the state and from HA, with seconds filled in as `00`. Fractions of a second and time zones aren't supported. `null` shows as unknown.

A `datetime`'s state is a JS `Date` (an instant), and `on_set_value` receives a `Date`. It reaches HA as ISO 8601 in UTC (`"2026-12-16T07:30:00.000Z"`), the zone HA stores datetimes in; HA shows it in the viewer's own zone, so there's no time zone option. A datetime that HA sends without a UTC offset is refused. `null` shows as unknown.

A state that isn't a valid value for its domain (`"tomorrow"`, `"7:30"`, an invalid `Date`) throws a `TypeError` when assigned to `state`; from a decorated accessor or getter, it's logged as the app's error and not sent. A `datetime` also accepts ISO 8601 text with a UTC offset, converted to a `Date`, so `persist_state` (which stores JSON) restores it.
