# @resumable & persistence

Apps restart often: when you save a file, change the config, update TypeDaemon or reboot Home Assistant. TypeDaemon has two tools for keeping state across restarts. **Persistence** saves values. **`@resumable`** saves running code: an async method that is halfway through its work continues where it left off.

## What survives a restart

| Survives | Doesn't survive |
| --- | --- |
| `@persistence.property` fields and `persistence.set` values | Ordinary class fields and MobX observables |
| Entities registered with `persist_state: true` | Plain `async` functions in progress |
| `@resumable` methods in progress, with their pending `sleep`/`wait` | Timers from `run_in`, `run_at`, `run_every`, `schedule` |
| `@script({ shutdown: "suspend" })` runs, running or queued | Other `@script` runs |
| `when(..., { resume })` timers | `when` timers without `resume` |
| `run_in(...).persisted()` and `run_at(...).persisted()` | |

Subscriptions, schedules and entities created by decorators don't need saving: they are set up again on every start.

## Persistence

```ts
import { Application, persistence } from "@td";

export default class Laundry extends Application {
    @persistence.property
    accessor loads_today = 0;

    @persistence.property({ id: "last-finished" })
    accessor last_finished: number = null;
}
```

A [`@persistence.property`](/api/variables/_td.persistence) accessor starts with its saved value if there is one, and is saved whenever you assign to it. It is also a MobX observable. The key defaults to the field name; set `id` to keep the saved value when you rename the field.

Values must be JSON-serializable. Writes are batched and reach disk within a few seconds.

For values without a field, use the key/value API:

```ts
persistence.set("history", [1, 2, 3]);
const history = persistence.get("history");
if (persistence.has("history")) persistence.delete("history");

// Shared between apps
persistence.shared.set("vacation", true);
const ns = await persistence.load_namespace("laundry");
ns.set("detergent_left", 12);
```

Each app's values are stored in `.typedaemon/app_environments/<app id>/.persistence.jkv`. The app's **Storage** tab in the [dashboard](./dashboard) shows them and can delete keys. The dashboard's **Storage** page shows every app's store and the shared stores.

## `@resumable`

```ts
import { Application, ha, resumable, wait } from "@td";

export default class Laundry extends Application {
    @ha.subscribe_state("sensor.washer_power")
    power_changed(new_state) {
        if (Number(new_state?.state) > 5) this.watch_cycle("washer");
    }

    @resumable
    async watch_cycle(machine: string) {
        await wait(() => Number(ha.states[`sensor.${machine}_power`]?.state) < 2);
        await this.remind(machine, 0);
    }

    @resumable
    async remind(machine: string, attempt: number) {
        for (; attempt < 3; attempt++) {
            await ha.callService("notify.notify", { message: `The ${machine} is done` });
            // Done once the door opens; otherwise remind again in 30 minutes
            if (await wait.within(() => ha.states["binary_sensor.laundry_door"]?.state == "on", "30m")) return;
        }
    }
}
```

Mark an async method of your app class with [`@resumable`](/api/functions/_td.resumable). TypeDaemon compiles it so that its whole execution state (parameters, local variables, the position in the code, and the resumable promises it waits on) can be saved. When the app stops, each running resumable is saved. When the app starts again, it resumes. If a `sleep` was due while the app was down, it finishes straight away; the delay is passed to your code as its result.

Things to know:

- **Await resumable things.** A resumable can only be saved while it waits on something resumable: `sleep`, `sleep_until`, `wait`, or another `@resumable` method (including one on another app via [`get_app`](/api/functions/_td.get_app)`(id).callMethod(...)`). While it waits on an ordinary promise, such as `ha.callService`, it keeps running until it reaches such a point. At shutdown, TypeDaemon waits up to 5 seconds for that.
- **Keep the state serializable.** Everything the method can reach must be JSON-serializable when it is saved. Errors are kept as their name, message and stack. A resumable that holds anything else at shutdown, such as a function or a class instance, can't be saved. It is given up on: the shutdown log says why, and the dashboard lists it as failed.
  - Home Assistant objects from the plugin's store, such as `ha.states["light.kitchen"]` or a device, are the exception: they are saved as a reference and come back as the live object after the restart. If it no longer exists then, the resume fails (and is retried at the next start).
  - An object with getters is saved as the values its getters return at shutdown, and comes back as a plain object without them.
- **`wait` conditions are saved as source code.** `wait(() => ...)` inside a resumable is saved as the text of the function and evaluated again after a restart. The condition can use `this`, the method's parameters, and anything imported at module level. A `timeout` (or `wait.within`) keeps its original deadline across a restart. A `for` hold in progress also continues: if the condition is still true after the restart, the time it already held counts.
- **Code changes.** A resumed method runs the current code from where the old one stopped. Small edits are fine. If you restructure a method while a run is in progress, that run may fail to resume.

Running and suspended resumables are listed on the app's **Resumables & Scripts** tab in the [dashboard](./dashboard), with what each is waiting for. You can cancel running ones there.

### Failed resumes

If a saved resumable can't be resumed, for example because its method was removed, TypeDaemon logs the error, keeps it saved and tries again at every start. The dashboard lists it as failed until you discard it.

## `@script`

[`@script`](/api/functions/_td.script) controls what happens when an async method is called while an earlier call is still running, like the `mode` of a Home Assistant script:

```ts
import { Application, ha, script, sleep } from "@td";

export default class Laundry extends Application {
    // Only one run at a time; calling again restarts it. Saved at shutdown like a @resumable.
    @script({ mode: "restart", shutdown: "suspend" })
    async night_mode() {
        await ha.callService("light.turn_off", {}, { area_id: "laundry" });
        await sleep(8 * 60 * 60 * 1000);
    }
}
```

- `mode`: `single` ignores calls while one is running, `restart` cancels the running one, `queued` runs them one after another, `parallel` runs them side by side. `limit` caps how many can be running and queued.
- `mode_key`: a function of the arguments that splits runs into independent groups, for example one queue per room.
- `shutdown`: `suspend` saves running and queued runs like a `@resumable`; `kill` cancels them; `wait` (the default) holds the app's shutdown until the running one finishes, or cancels it after `script_wait_timeout` seconds (default 30, set per app entry or globally under `daemon`). A call to a `kill` or `wait` script while its app is stopping is refused: it returns `false` and logs a warning.

## Saved state on disk

Everything above is stored in the app's operating directory, `.typedaemon/app_environments/<app id>/`:

- `.persistence.jkv`: persisted values, `persist_state` entity states, and `when` resume timers. Changes are appended to it as they happen, and it is rewritten in full when the app stops.
- `.resumable_state.json`: suspended resumables, suspended script runs, and `.persisted()` timers. It is written at shutdown and removed after a successful load. This is the only file that holds script state.

### Corrupt state stops the app

If either file can't be read when the app starts, the app fails to start, and the file is left untouched. This is deliberate. Silently skipping bad state would lose data, and the file is easier to fix while you can still see what it contained. Look at the error on the app's page in the dashboard, then fix or delete the file and restart the app (from the dashboard, or by saving one of its files).

Two cases are handled automatically:

- An incomplete last line in `.persistence.jkv` (a write cut off by a crash or power loss) is ignored.
- A `.resumable_state.json` in the old format of TypeDaemon's former script manager is moved aside to `.resumable_state.json.legacy`, and the app starts without it.
