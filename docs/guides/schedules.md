# Schedules & timers

The [`schedule`](/api/modules/_td.schedule) module runs code at set times. [`sleep`](/api/functions/_td.sleep) and [`wait`](/api/functions/_td.wait) pause inside async code, and [`nowIsBetween`](/api/functions/_td.schedule.nowIsBetween) checks time windows.

```ts
import { Application, ha, lifecycle, schedule, nowIsBetween, parseTimeOfDay } from "@td";

export default class Routines extends Application {
    @schedule.schedule("6:45 AM")
    wakeup() { }

    @schedule.schedule("MON-FRI 7:30 AM")
    open_blinds() {
        ha.callService("cover.open_cover", {}, { area_id: "bedroom" });
    }

    @schedule.schedule("sunset-0:30")
    porch_light_on() {
        ha.callService("light.turn_on", {}, { entity_id: "light.porch" });
    }

    // Cron syntax works too
    @schedule.schedule("*/15 * * * *")
    every_quarter_hour() { }
}
```

## Schedule formats

[`schedule.schedule`](/api/variables/_td.schedule.schedule) accepts a time-of-day format, a cron expression or a `Date` (which runs once). Some time-of-day examples:

| Schedule | Runs |
| --- | --- |
| `4:30 PM` or `16:30` | Every day at 16:30 |
| `noon`, `midnight` | Every day at 12:00, 00:00 |
| `MON-FRI 7:00 AM`, `SAT,SUN 9:00 AM` | On those weekdays |
| `2026/12/24 6:00 PM` | Once, on that date |
| `*/*/1 9:00 AM` | On the 1st of every month (`year/month/day`; `*` matches anything) |
| `{*}/{6-8}/{1,15} 7:00 AM` | Cron-like patterns in braces: the 1st and 15th of June to August |
| `sunrise`, `sunset+1:00`, `sunrise-0:45:30`, `sunset-30m`, `sunrise+1h30m` | Relative to the sun. Also `dawn`, `dusk`, `solar_noon`. A day without the event (polar day or night) is skipped |
| `7:00 AM America/Denver`, `7:00 AM -07:00` | In a specific timezone |

The JSDoc on `schedule.schedule` has the full list. Cron expressions are limited to numbers, `*` and `*/n` in each field. For ranges and lists, use the brace syntax above.

Duration strings like `"5m"` are rejected because they are ambiguous here. Use `run_in` or `run_every` instead.

### Timezone and location

Times use `location.timezone` from the TypeDaemon config when it is set, else Home Assistant's timezone. Sun positions likewise use `location.latitude`/`longitude` when set, else Home Assistant's location. A timezone written in the schedule string, such as `"7:00 AM America/Denver"`, always wins. `parseTimeOfDay` and `nowIsBetween` decide which day is today in the same timezone the time is read in. Most of these functions take `{ timezone, sun }` options to override this per call. If no timezone can be found, TypeDaemon guesses one and logs a warning.

## One-off and repeating timers

```ts
@lifecycle.on_started
started() {
    // Imperative forms return a function that cancels the timer
    const cancel = schedule.schedule("11:00 PM")(() => console.log("Bedtime"));

    schedule.run_in("10m")(() => console.log("Ten minutes later"));
    schedule.run_every("1h")(() => console.log("Hourly"));
    schedule.run_at("sunrise+1:00")(() => console.log("An hour after sunrise"));
}
```

- [`run_in(duration)`](/api/functions/_td.schedule.run_in) runs once after a [duration](#durations) such as `"90s"`, `"10m"` or `"1h30m"`.
- [`run_at(time)`](/api/functions/_td.schedule.run_at) runs once at the next occurrence of a time, or at a `Date` or moment (at once if it has passed).
- [`run_every(duration)`](/api/functions/_td.schedule.run_every) repeats. The next run is scheduled when the previous one finishes, so runs drift by however long the callback takes.

Timers and schedules belong to the app. They are cancelled when it stops, and they show up on the app's **Schedules** tab in the [dashboard](./dashboard) with their next run time.

### Timers that survive a restart

Plain timers are lost when the app restarts. `run_in(...).persisted(method)` and `run_at(...).persisted(method)` save the timer instead, and call the named method on your app when it fires, even if the app was restarted in between:

```ts
// Calls this.porch_light_on() in two hours, across restarts
const cancel = schedule.run_in("2h").persisted("porch_light_on");
```

For anything longer than one call, write a [`@resumable`](./resumable) method that uses `sleep`.

## Durations

Every TypeDaemon option that takes a length of time (`run_in`, `run_every`, `wait`'s `for`/`timeout`, `when`'s `for`/`repeat`/`resume.max`, `@persistent`'s `min_time_to_disk`/`max_time_to_disk`) accepts either milliseconds or a duration string such as `"30s"`, `"5m"` or `"1h 30m"`. So do `setTimeout` and `setInterval` inside apps: `setTimeout(check, "5m")`. An invalid string throws instead of firing immediately.

## Sleeping and waiting

In async code, [`sleep(ms)`](/api/functions/_td.sleep) and [`sleep_until(date)`](/api/functions/_td.sleep_until) (a `Date` or moment) pause for a while. [`wait`](/api/functions/_td.wait) is more flexible. It takes:

- milliseconds: `wait(30_000)`
- a duration: `wait("5m")`
- a time of day: `wait("10:00 PM")`, `wait("sunset")`, with optional `{ timezone, sun }`. A string is read as a time if the format above accepts it, else as a duration; one that is neither, or a time with no future occurrence, throws
- a condition: `wait(() => ha.states["binary_sensor.front_door"]?.state == "off", { timeout: "10m" })`. This resolves `true` once the condition is true. With `timeout`, it rejects if the condition doesn't come true in time. With `for`, the condition must stay true for that long before it resolves; if it turns false in the meantime, the hold starts over. `timeout` still applies to the whole wait.

To branch on a timeout instead of catching an error, use [`wait.within(condition, timeout, { for })`](/api/functions/_td.wait). It resolves `true` if the condition came true in time and `false` if not:

```ts
if (!await wait.within(() => ha.states["binary_sensor.front_door"]?.state == "off", "10m")) {
    await ha.callService("notify.notify", { message: "The front door has been open for 10 minutes" });
}
```

```ts
import { Application, ha, resumable, sleep, wait } from "@td";

export default class Doorbell extends Application {
    @resumable
    async flash_porch() {
        for (let i = 0; i < 3; i++) {
            await ha.callService("light.toggle", {}, { entity_id: "light.porch" });
            await sleep(1000);
        }
        await wait("5m");
        await wait(() => ha.states["binary_sensor.front_door"]?.state == "off", { timeout: "10m" });
    }
}
```

All of these return resumable promises. Inside a `@resumable` method they are saved at shutdown and continue after a restart. See [@resumable & persistence](./resumable).

## Time windows

[`nowIsBetween(start, end)`](/api/functions/_td.schedule.nowIsBetween) checks whether the current time falls within a window. The bounds use the same time format, including weekdays and sun times. It is true when the last `start` is more recent than the last `end`, so if `end` is earlier than `start` the window wraps past midnight, and `nowIsBetween("FRI 10:00 PM", "SAT 2:00 AM")` covers Friday night. A bound can also be a `Date` or moment, which occurs once: `nowIsBetween(snoozedAt, "7:00 AM")` is true from `snoozedAt` until the next 7:00 AM.

It is MobX-aware: inside a derivation it triggers a re-run when the window opens or closes. That makes it work in entity getters and [`when`](./home-assistant#when) conditions:

```ts
// Turns on at 22:00 and off at 06:00
@ha.entity.binary_sensor({ id: "quiet_hours", name: "Quiet hours" })
get quiet_hours() {
    return nowIsBetween("10:00 PM", "6:00 AM");
}
```

[`parseTimeOfDay("sunset")`](/api/functions/_td.schedule.parseTimeOfDay) returns when a time falls today, or `null` if it doesn't fall today (`"MON 7:00 AM"` on a Tuesday, or no sunset near the poles). It doesn't take a sun offset, since `"sunset+4h"` could mean tonight's sunset or a time falling today. Adjust the result instead: `parseTimeOfDay("sunset")?.add(4, "h")`.

[`nextOccurrence("sunset+4h")`](/api/functions/_td.schedule.nextOccurrence) returns the next time it comes round from now, offsets included, or `null` if it never does (a date that has passed). [`previousOccurrence`](/api/functions/_td.schedule.previousOccurrence) returns the most recent one at or before now. Both take `{ from }` to search from another instant: `nextOccurrence("sunrise", { from: sunset })`.
