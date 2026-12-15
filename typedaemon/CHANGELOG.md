## 0.8.1

# 0.8.1: Consistent time and duration strings

The scheduling helpers now share one reader for time and duration strings, so `wait`, `schedule`, `run_at` and friends agree on what a string means. The release also adds more time forms, `nextOccurrence`/`previousOccurrence`, and fixes several schedule bugs. `parseTimeOfDay` changes behavior: see the upgrade notes.

## Highlights

- Sun offsets take durations (`sunset-30m`, `sunrise+1h30m`). `noon`, `midnight`, `dawn`, `dusk` and `solar_noon` are new names.
- `nextOccurrence(time)` and `previousOccurrence(time)` return the occurrence after or before now (or `{ from }`), or `null` when there is none.
- `run_at`, `schedule` and `sleep_until` accept a `Date` or moment. `nowIsBetween` accepts them as bounds.
- `run_in`/`run_every` accept milliseconds, and `wait(time, { timezone, sun })` takes schedule options.

```ts
import { nextOccurrence, nowIsBetween, schedule } from "@td";

const wake = nextOccurrence("sunrise+1h"); // moment | null
if (wake) schedule.run_at(wake)(() => { /* ... */ });

// true from snoozedAt (a Date) until the next 7:00 AM
const snoozed = nowIsBetween(snoozedAt, "7:00 AM");
```

## Upgrade notes

- `parseTimeOfDay` only answers for today. It returns `null` when the time doesn't fall today (for example `"MON 7:00 AM"` on a Tuesday, or no sunset near the poles), where it used to return the next occurrence. Use `nextOccurrence` for that. The return type is now `moment.Moment | null`.
- `parseTimeOfDay` rejects sun offsets (`"sunset+4h"`). Adjust the result instead: `parseTimeOfDay("sunset")?.add(4, "h")`.
- A schedule with both a date and weekdays (`{*}/{*}/{1-15} MON,TUE 4:23 PM`) now runs only on days matching both, as documented. It used to run on days matching either, as cron does. Plain cron expressions are unchanged.
- Invalid `run_in`, `run_every` and `parseDuration` strings throw. They used to fire at once or loop forever.

## Fixes

- `wait("Sunset")` is read as a time, and `schedule()` no longer mistakes `1:00 MST` for a duration.
- `"12:30"` without AM/PM ran at 00:30.
- Sun schedules skip days without the event (polar day or night) instead of crashing.
- `nowIsBetween` honors weekdays and windows that cross midnight (`FRI 10:00 PM` to `SAT 2:00 AM`).
- `td dev_env` updates TypeDaemon's type definitions on every new build, including edge builds that share a version number. Edge users used to keep the types from their first install of that version.
- `td` failed to connect over `.typedaemon/ssh_sock` after the container was killed uncleanly.
- The Docker image was missing the dashboard logo and favicon.

## Changes

- Add-on: when port `7722/tcp` has a host port, `td` connects to the host's LAN IP on that port automatically. Set `TD_SSH_HOST` to override.
