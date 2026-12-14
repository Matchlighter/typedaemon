## 0.8.0

# 0.8.0: First public release

This is the first release prepared for public use. It adds a documentation site and API reference, fixes a batch of bugs found while writing the guides and the first fresh-install test, and makes the public types match the code.

## Highlights

- Docs site. Guides plus a generated API reference are published on GitHub Pages. The JSDoc on the `@td` exports is now the reference, and the types it mentions are exported from `@td/types`.
- Fresh installs work end to end. A Docker e2e (Home Assistant Core, Mosquitto and TypeDaemon) now starts a fresh install and checks it. The starter app (`full_app`) no longer calls `get_plugin` for plugins the starter config lacks, so it starts on a new install.
- Dashboard config changes apply without a restart. Changing `dashboard.token` or `dashboard.port` used to be ignored until a restart. The dashboard now restarts itself, drops open connections, and the client reconnects.
- `home_assistant.url` and `access_token` are optional under the Supervisor. They fall back to the add-on's Supervisor URL and token. When something is still missing, the error names the missing keys instead of a `substr` TypeError, and reconnects honour the Supervisor fallback.

```ts
// typedaemon_config.ts: url and access_token can be omitted when running as an add-on
export default {
  plugins: {
    home_assistant: {},
    mqtt: { host: "core-mosquitto", port: 1883 },
    http: { port: 9100 },
  },
};
```

## Fixes

- `wait(expr, { for })` applied no hold duration and could leave its reaction running. It now holds for the duration and disposes correctly.
- A resumed `wait(expr, { timeout })` restarted its timeout. It now keeps the original deadline, and times out promptly if that passed while TypeDaemon was down. Cancelling a `wait(expr)` now stops watching the condition.
- `when()` with `repeat` and neither an interval nor `for` re-fired every 0 ms. It now throws.
- `allow_sync` on an app entry was ignored (it was read from the app's `config:` block). It is read from the app entry now.
- The MQTT plugin ignored `port` unless `url` was set. The HTTP plugin ignored `port` and always listened on 9000 (still the default).
- MQTT discovery emits `default_entity_id` derived from `object_id`, since Home Assistant 2026.x ignores `object_id`.
- `TDLight` ignored Home Assistant commands. It now handles them, and its state is sent in Home Assistant's JSON schema (`{ state: "ON" | "OFF", ... }`), so existing lights' state parses. A light's `brightness`, `color`, `color_mode`, `color_temp` and `effect` are readable and settable from the app, and `effect_list` takes an array.
- Unhandled rejections and uncaught errors are logged to the app's own log, with non-Error reasons formatted. Rejections from dead or stopped apps are logged at debug level.
- Decorators rejected methods that return a value (TS1270).
- Loop variables captured by methods, switch-scoped `let` and `catch` parameters in loops are handled per iteration. An object literal or class with `await` outside its methods plus a method capturing a loop variable is now a clear compile error.
- The dashboard no longer leaks an `app_lifecycle` listener per cross-query cycle, and shares one emitter listener across subscribers. This removes `MaxListenersExceededWarning`.
- A boot failure in `Hypervisor.start()` was an unhandled rejection. It is now awaited and reported.
- Errors thrown by sandboxed apps in cross-app calls are wrapped, logged, and a missing method rejects with an `Error`, not a string.
- Errors in MQTT subscribe handlers and HTTP route handlers (sync and async) are logged to the app's log.
- An app left dead because its plugin had not started now retries startup when a plugin config edit replaces the plugin.
- A resumable-state file that can't be parsed is named in the error.
- The `ha:default` timezone falls back to the TypeDaemon location's timezone when there is no Home Assistant plugin.

## API changes

### Breaking: durations are in milliseconds

TypeDaemon APIs that took seconds now take milliseconds, like `sleep()` and the rest of JavaScript:

- `wait(number)`, and `wait(expr, { for, timeout })`
- `when(expr, { for, repeat: { interval, duration }, resume: { max } })`
- `@persistent({ min_time_to_disk, max_time_to_disk })`

Multiply existing values by 1000 (`wait(30)` becomes `wait(30_000)`), or switch to a duration string: all of these options, and `setTimeout`/`setInterval` inside apps, now accept strings such as `"30s"` or `"1h 30m"`. An invalid string throws.

### Other API changes

None of these remove an export. They loosen a type or change a failure into a value.

- New `wait.within(expr, timeout, { for })`: like `wait(expr, { timeout })`, but resolves `false` on timeout instead of rejecting (and `true` otherwise). `wait(expr)` now resolves `true`; it resolved `undefined`.
- `get_plugin.or_null(id)` returns `null` for a missing plugin; it used to throw. Its return type is `P | null`, so callers with `strict` null checks need to handle `null`.
- `mqtt` `SubscribeOptions` no longer requires `qos`.
- `HomeAssistantPluginConfig.url` and `access_token` are optional.
- `Schedule` is `string | Date`; it was `{}`.
- New exported types in `@td/types`, including `WhenOptions`, `WaitOptions`, `ScriptOptions`, `SleeperPromise`, `PublishOptions`, `MqttMessageHandler`, `Unsubscriber`, `AppProxy`, `AppEntryConfiguration`, `LogLevel`, `HttpApi`, `MqttApi`, `HomeAssistantApi`, the per-domain entity option types, and `InputHelperOptions`.

## Upgrade notes

- Numeric durations are milliseconds now (see above). A resumable suspended in a `wait(expr, { for, timeout })` by an older version resumes with those values read as milliseconds; let such runs finish, or cancel them, before upgrading.
- `allow_sync: true` must be on the app entry (next to `source`). It is no longer read from the app's `config:` block.
- Apps that relied on `when(..., { repeat: true })` with no interval and no `for` now get an error and need an interval.
- Lights now send Home Assistant's JSON schema state payload instead of a boolean.
- Home Assistant 2025.4.0 is the minimum version for the companion integration (HACS).
- Also check the breaking items listed under Changes below: `ApplicationReference.uuid` renamed to `id`, the `path_maps` option removed, the `ha-mobx-store` package rename, `@script` defaulting to `shutdown: "wait"`, and schedule timezones now preferring TypeDaemon's `location`.

## Changes

- A `@resumable` holding a Home Assistant object from the plugin's store, such as `ha.states["light.kitchen"]` or a device, can now be saved: the object is stored as a reference and comes back as the live object after the restart. Before, holding one stopped the resumable from being saved.

- The Home Assistant store package was renamed from `@matchlighter/ha-mobx-store` to `ha-mobx-store`. If your app imports types from it, change the import to `ha-mobx-store`.

- Function declarations inside a `@resumable` method keep their `name` (it used to come out as `_name`).

- `wait(expr, { for })` inside a `@resumable` now keeps its progress across a restart: if the condition is still true when resumed, the time it already held counts. Before, the hold started over.

- `light` entities accept `color_temp_kelvin`, `min_kelvin` and `max_kelvin`. With `color_temp_kelvin: true`, `color_temp` is in Kelvin in commands and state.

- A `light`'s published brightness is clamped to `0..brightness_scale` (default 255).

- Schedule strings now accept timezone names with underscores or three parts, such as `"7:00 AM America/Los_Angeles"` or `"7:00 AM America/Argentina/Buenos_Aires"`. Before, they failed to parse.

- Changing the `http` plugin's `port` now takes effect right away: the server listens on the new port and apps keep their routes. Before, it needed a restart.

- An MQTT plugin with `system_topic: false` no longer opens an extra broker connection of its own that it never used.

- `ApplicationReference.uuid` (from `get_app(id)`) is renamed to `id`. It always held the app's id, its key in `apps`, not the app's configured `uuid`.

- If an app is still starting 30 seconds after TypeDaemon began starting apps, a warning names it. Boot itself still does not wait for apps.

- `@script({ shutdown: "wait" })` no longer holds an app's stop forever. A run still going after `script_wait_timeout` seconds (default 30) is cancelled like `kill`, with a warning in the app's log. Set it per app entry, or for every app with `daemon.script_wait_timeout`. Before this, one hung run left the app stuck in `stopping`, which also blocked hot reload and restarts after a config change.

```ts
// typedaemon_config.ts
export default {
  daemon: { script_wait_timeout: 60 },
  apps: {
    slow_shutdown: { source: "apps/slow.ts", script_wait_timeout: 120 },
  },
};
```

- `@script` now defaults to `shutdown: "wait"`. Before, a script without `shutdown` was abandoned when its app stopped: its runs were neither cancelled nor saved, and a run waiting on `sleep` or `wait` never continued. Set `shutdown: "kill"` to keep a fast stop.

- A call to a `kill` or `wait` script while its app is stopping still returns `false`, and now also logs a warning saying the call was dropped.

- `when()` takes a `fireImmediately` option: if the expression is already true when the watch starts (app start, for a decorator), that counts as becoming true and the `for`/`repeat` timer starts then. The default is unchanged.

- The Home Assistant add-on repository has moved to `https://github.com/Matchlighter/typedaemon#hassio`. Add it under Settings > Add-ons > Add-on Store > Repositories, install TypeDaemon from it, then remove the old `typedaemon-hassio` add-on and repository. Your apps and settings in `/config/typedaemon` carry over.
- The add-on now installs on 64-bit ARM (aarch64: Raspberry Pi 4/5, HA Green/Yellow). The 32-bit ARM variants (armhf/armv7), which never had an image, are no longer offered.
- arm64 images now ship 64-bit s6-overlay. Before, they shipped 32-bit `arm` binaries, so the add-on could fail to start on arm64 hosts without 32-bit support.

- `ha.webhook` now uses the TypeDaemon companion integration instead of the Node-RED companion integration. [Install](https://matchlighter.github.io/typedaemon/guides/home-assistant#companion-integration) or update the TypeDaemon integration in HA; Node-RED's is no longer needed for webhooks. New `local_only` option limits a webhook to requests from the local network.

- Removed the `path_maps` config option. It only fed `compilerOptions.paths` in the generated `tsconfig.json`; set `tsconfig: { compilerOptions: { paths: {...} } }` instead, which is merged the same way.
- `TDSensor.updateWithReset(value, at?)` now works (it used to do nothing): for a `state_class: "total"` sensor it sets the value and HA's `last_reset` (default: now) in one update, starting a new meter cycle. The time is also readable and settable as `sensor.last_reset`.

- Schedule helpers now prefer the TypeDaemon config's `location` over Home Assistant's. The timezone comes from, in order: one written in the schedule string, the `timezone` option, `location.timezone`, then Home Assistant. Sun times likewise use `location.latitude`/`longitude` when set. Before, Home Assistant's came first. **If your config sets `location.timezone` to a different zone than Home Assistant's, your schedules will move to that zone**: remove it, or pass `{ timezone: "ha:default" }`, to keep the old times.
- `parseTimeOfDay` and `nowIsBetween` now decide which day is "today" in the same timezone the time is read in. Before, "today" always came from `location.timezone`, so when the time was read in another zone, results could land on the wrong day.

- Dashboard: fixed the connection banner flashing every second or two after the machine wakes from sleep under HA Ingress. The dashboard now backs off properly while Ingress rejects the connection.

- New TypeDaemon icon, shown in the add-on store, on the integration's page (Home Assistant 2026.3+), and in the dashboard's favicon and header.

## Other Changes

- Sort dashboard apps alphabetically by display name
- Move Node 25 -> 26 (LTS)
- 0.8 [1/13] Release tooling: generated changelog + hand-written notes
- 0.8 [2/13] Docs site: VitePress + TypeDoc API reference, guides
- 0.8 [3/13] Fix release.yml output ref; skel uses on_shutdown
- 0.8 [4/13] AGPL application exception + license FAQ
- 0.8 [5/13] Runtime/config fixes: wait for, MQTT/HTTP port, allow_sync, default_entity_id, app-log errors, decorator typing
- 0.8 [6/13] Dashboard listener leak, hoist loop captures, TDLight HA commands
- 0.8 [7/13] Repo metadata: CONTRIBUTING/SECURITY/templates, beads config, HACS + manifest
- 0.8 [8/13] JSDoc pass on the public API + small API fixes
- 0.8 [9/13] README rewrite: pitch, tour, stability, install, docs links
- 0.8 [10/13] Companion integration: config_flow + action tests, pytest CI job
- 0.8 [11/13] Unit-test gaps (lifecycle, cross-call, MQTT, HTTP, VM, dev_env) + 4 fixes
- 0.8 [12/13] Fresh-install e2e (HA Core + Mosquitto + TypeDaemon in Docker) + 4 fixes
- 0.8 [13/13] Review fixes + 0.8.0 release notes draft
- Add wait.within; keep wait(expr) timeout deadline across restarts
- Migrate tests from Jest to Vitest
- @script wait: shutdown timeout + warn on dropped calls (td-52y)
- API docs: show protected hooks for entity subclass authors (td-5ec)
- Boot: warn on slow apps; delete dead server.ts (td-44l, td-iqt)
- Rename ApplicationReference.uuid to id; COD2* types internal (td-215)
- MQTT: no own connection when system topic is off (td-ay1)
- HTTP plugin: re-listen when port changes (td-a8e)
- Schedule grammar: tz names with '_' and three parts (td-7op)
- Light: color_temp_kelvin + Kelvin range; clamp brightness (td-egn)
- wait(expr, { for }): continue hold after restart (td-4e5)
- hoist: keep function declaration names (td-eeq)
- Resumables: save HA store models by reference (td-eeq)
- Break current.ts runtime import cycle (td-hr9)
- Merge branch 'fix/node26-yarn' into 'master'
- Fix image build + e2e on Node 26 / Debian trixie
- CI: tag multi-arch images when check-release-notes is skipped
- Release notes: MR notes into a committed file; tag-based releases
- release-notes: strip AI tool footers from MR notes
