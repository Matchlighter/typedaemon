# Troubleshooting & FAQ

## Where to look first

1. The **Overview** page of the [dashboard](./dashboard) lists dead apps, disconnected plugins, failed resumes and orphans.
2. A dead app's page shows the error that stopped it, with a source-mapped stack trace and the startup phase it failed in.
3. The **Logs** page has everything, filterable by app, plugin and level. Set `logging: { level: "debug" }` on an app entry, or `logging.system: "debug"` in the config, for more detail.

## Common problems

### An app is dead after I saved it

The app threw while loading or starting. The error on its page usually says why: a syntax or type error, a missing import, or an exception in `initialize()` or an `on_started` hook. Fix it and save; a dead app still watches its files and restarts on the next change.

`initialize()` has to finish within 60 seconds. Long-running work belongs in an `on_started` hook or a [`@resumable`](./resumable) method that isn't awaited during startup.

### `Plugin 'home_assistant' not started` or `No such plugin`

The app used `ha`, `mqtt` or `http` but that plugin isn't configured, or it hasn't connected yet. Check the **Plugins** page. The default exports need plugins with the ids `home_assistant`, `mqtt` and `http`; use [`get_plugin`](/api/functions/_td.get_plugin) for other ids.

### `Synchronous API 'readFileSync' blocks the event loop...`

Blocking Node APIs are disabled in app code, because one slow call stalls every app. Use the async versions (`fs.promises.readFile`, `child_process.exec`, ...), or set `allow_sync: true` on the app entry.

### "Corrupt" state file: the app won't start after a crash

If an app's `.persistence.jkv` or `.resumable_state.json` can't be parsed, the app fails to start and the file is left as it is. This is intentional: TypeDaemon won't silently throw away saved state. The error is a JSON parse error and doesn't name the file, so check both files in `.typedaemon/app_environments/<app id>/`. Fix or delete the broken one, then restart the app. See [Corrupt state stops the app](./resumable#corrupt-state-stops-the-app).

### A resumable is listed as failed

Either it couldn't be saved at shutdown (it was holding something that isn't JSON-serializable, or it didn't reach a `sleep`/`wait` within 5 seconds), or it couldn't be resumed (for example, its method was renamed). The log from the shutdown or startup says which. Failed resumes are retried at every start until you discard them on the app's **Resumables & Scripts** tab.

### My entities don't show up in Home Assistant

Entities use the TypeDaemon integration if it's set up in HA, else MQTT, unless the HA plugin's `entities` option picks one (see [Entity backends](./entities#entity-backends)). Over MQTT, entities need the `mqtt` plugin in TypeDaemon and the MQTT integration in HA, both pointed at the same broker. Check that the MQTT plugin is connected on the **Plugins** page. Over the integration, they need the [companion integration](./home-assistant#companion-integration), in a version this TypeDaemon can use, and the HA plugin connected. If the integration is missing (or too old), the app's log says Home Assistant doesn't know the integration's entity commands; if it's installed but not added, it says the integration isn't set up. Helpers (`ha.input.*`) don't use MQTT; if they are missing, check the HA plugin instead.

### Entities from an old app are still in Home Assistant

Removing an app doesn't remove its entities. Clean the app up from the dashboard's **Orphaned apps** list, or run `./td delete <app>`. Entities removed from a running app's code disappear on their own when the app restarts, if they were auto-cleaned; decorator-created entities are.

### `Schedule string is ambiguous`

`schedule.schedule("5m")` could mean "in 5 minutes" or "every 5 minutes". Use `schedule.run_in("5m")` or `schedule.run_every("5m")`.

### `Scheduling based on a time, but no timezone set`

TypeDaemon couldn't find a timezone and guessed one. Set `location.timezone` in the config. See [Timezone and location](./schedules#timezone-and-location).

### Custom actions or camera streams don't work

Both need the [companion integration](./home-assistant#companion-integration) installed and added in HA, and a camera's stream needs the camera to use the integration (see [Entity backends](./entities#entity-backends)). If they stopped registering after an update, the integration and TypeDaemon are on different releases: update both and restart HA.

### `td` says "Unable to connect to TypeDaemon"

It lists each route it tried and why it failed. See [How `td` connects](./cli#how-td-connects).

### My editor doesn't know about `@td` or my entity IDs

Run `./td dev_env` and reload the editor window. Make sure the editor opened the `typedaemon` folder itself, so it finds `tsconfig.json`.

## Coming from AppDaemon

The model is the same: long-running apps, configured in one place, with access to HA state, services, events and timers. The main differences:

- Apps are TypeScript classes or modules, configured in `typedaemon_config.ts` instead of `apps.yaml`.
- Most wiring is done with decorators instead of registering callbacks in `initialize()`. Every decorator also has a plain-call form.
- State is reactive through [MobX](https://mobx.js.org/). Instead of listening for a state change and then reading other states, you can write a getter, an entity or a `when` that combines several states, and it updates when any of them changes.
- `@resumable` lets a long sequence (wait an hour, then do something) survive restarts, which AppDaemon has no equivalent for.

| AppDaemon | TypeDaemon |
| --- | --- |
| `apps.yaml` | `apps` in `typedaemon_config.ts` ([Apps & config](./apps-and-config)) |
| `self.args` | `this.config` or `current.config` |
| `initialize()` | `@lifecycle.on_started` (or `initialize()`) |
| `terminate()` | `shutdown()` or `@lifecycle.on_shutdown` |
| `self.get_state("light.x")` | `ha.states["light.x"]?.state` |
| `self.listen_state(cb, "light.x")` | `@ha.subscribe_state("light.x")` |
| `self.listen_event(cb, "zha_event", device_id=...)` | `@ha.subscribe_events("zha_event", { device_id: ... })` |
| `self.call_service("light/turn_on", entity_id=...)` | `ha.callService("light.turn_on", {}, { entity_id: ... })` |
| `self.run_daily(cb, "07:00:00")` | `@schedule.schedule("7:00 AM")` |
| `self.run_at_sunset(cb, offset=...)` | `@schedule.schedule("sunset+0:30")` |
| `self.run_in(cb, 300)` | `schedule.run_in("5m")(cb)` |
| `self.run_every(cb, "now", 60)` | `schedule.run_every("1m")(cb)` |
| `self.cancel_timer(handle)` | call the function the timer returned |
| `self.set_state("sensor.x", state=...)` | an `@ha.entity.sensor` getter ([Entities](./entities)) |
| `self.get_app("other")` | `get_app("other").callMethod(...)` |
| `self.log(...)` | `console.log(...)` |
| Global modules / `global_dependencies` | Imports, `dependencies` ([Dependencies](./apps-and-config#dependencies)) |

## FAQ

### Can I use npm packages?

Yes. See [Dependencies](./apps-and-config#dependencies).

### Can I run several copies of one app?

Yes. Give each its own entry under `apps` with the same `source` and a different `config`.

### Do apps share memory?

No. Each app runs in its own sandbox, and module state isn't shared. Use [cross-app calls](./resumable#resumable) (`get_app`) or [shared persistence](./resumable#persistence) to exchange data.

### Does TypeDaemon need the add-on?

No, but the add-on is the supported setup. See [Getting started](./getting-started#docker).
