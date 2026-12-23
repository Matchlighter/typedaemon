# Admin dashboard

The dashboard shows what TypeDaemon is doing: which apps are running, what they created in Home Assistant, what they have stored, and what they logged. It also lets you restart apps, cancel runaway resumables and clean up after removed apps. It doesn't edit code or config; that stays in your editor.

## Opening it

With the add-on, open **TypeDaemon** in the Home Assistant sidebar. The dashboard is served through HA's ingress, so HA handles the login. The page you are on is part of HA's URL, so the browser's back and forward buttons, reloads and bookmarks work across HA and the dashboard.

TypeDaemon serves the dashboard on its own port, `8099` by default (`dashboard.port` in the config). By default it only accepts requests that come through the Supervisor's ingress proxy. For direct access, for example in a Docker install, set `dashboard.token` in the config and pass it as `?token=<token>` or as an `Authorization: Bearer` header.

The dashboard updates live over a websocket. If the connection drops, it marks data as stale and reconnects. It follows your light or dark preference, and the theme button in the header switches it. Press <kbd>Ctrl</kbd>+<kbd>K</kbd> (<kbd>Cmd</kbd>+<kbd>K</kbd> on macOS) or use the search box to jump to any app, entity or storage key.

## Overview

![Overview page](./dashboard/overview.png)

The start page answers "is everything OK?". It shows counts of apps, entities, plugins, resumables and orphans, anything that needs attention (dead apps, disconnected plugins, failed resumes, orphans), what is scheduled next, which resumables are running, and recent lifecycle events.

## Apps

![Apps list](./dashboard/apps.png)

Every configured app with its state, source, and counts of entities, resumables and schedules. You can filter by id, source or state, and restart an app from its row. **Hold all** keeps source and config changes from restarting apps until you resume (see [Hot reload](./apps-and-config#hot-reload)); it is hidden when no app restarts on changes. Below the list, **Orphaned apps** shows apps that were removed from the config but left things behind; see [Cleaning up removed apps](#cleaning-up-removed-apps).

## App detail

Click an app to open its page. The header shows its state and has **Restart** and **Stop**/**Start** buttons. Stopping only lasts until you start or restart the app, or its config entry changes. **Hold restarts** does what **Hold all** does, for this app. Below the header are tabs:

- **Overview**: details (source, uuid, export, log level, packages), what the app depends on, and recent logs. If the app is dead, the startup error and its source-mapped stack trace are shown at the top.
- **Logs**: the app's log, live.
- **Entities**: the entities the app has registered in HA (*linked*), plus *unlinked* ones its auto-clean registry still remembers. Unlinked entities can be deleted from HA here.
- **Storage**: the app's [persisted values](./resumable#persistence), live (**Open in Storage** shows the same store on the Storage page). Deleting a key removes it from the store and nothing else: a running app keeps its in-memory value until it writes again or restarts.
- **Resumables & Scripts**: running, suspended and failed [`@resumable`](./resumable) calls with what each is waiting on, and `@script` runs (running and queued) against their limits. Cancel a running one, or discard one that failed to resume.
- **Schedules**: the app's schedules and timers, with the expression as written, the next run and the last result.
- **HTTP**: the routes and static mounts the app serves on the [HTTP plugin](./mqtt-and-http#http), with copyable URLs.
- **Config**: the resolved app entry, after defaults are applied.

![App detail, Overview tab](./dashboard/app-overview.png)

![A dead app showing its startup error](./dashboard/app-dead.png)

![App detail, Resumables & Scripts tab](./dashboard/app-resumables.png)

## Entities

![Entities page](./dashboard/entities.png)

Every entity created by any app, including orphans. Filter by app, domain or link status, or search by entity ID to answer "which app owns `sensor.foo`?". Click an entity for its live state and attributes, its owner and flags, and a link to it in Home Assistant. Inside HA, the info button opens HA's own popup for the entity. The `input` tag marks [helpers](./entities) created with `ha.input.*`.

## Plugins

Each plugin's connection state and target (the HA websocket, the MQTT broker, the HTTP port), how long it has been in that state, its log level and which apps use it. A disconnected plugin is a common reason for an app not starting, so check here first.

## Storage

Every store at a glance: each app's store (stopped and dead apps are read from their file, orphans are listed while their store file remains; apps that have stored nothing are left out) and every shared store, loaded this run or only on disk, with which apps used it since the last restart. TypeDaemon's internal keys are left out unless you tick **Show internal keys**. Select a store to browse and filter its keys and values, live, and delete keys. Deleting a key only touches the store: an app that has it loaded keeps its in-memory value until it writes the key again or restarts.

## Cross-app calls

Calls one app makes to another with [`get_app`](/api/functions/_td.get_app)`(id).callMethod(...)`. **Waiting** lists the calls that have not returned yet, with the ones whose target app is dead or missing first; a pending call can be cancelled, and the caller sees it fail. The nav badge counts waiting calls and turns red when any is stuck, and the Overview flags stuck calls.

**Recent** lists finished calls with their outcome, duration and timings. Select one to see its arguments and result or error, with links to both apps' logs at that minute. Filter by source, target and method (the App page links here with these set) and by outcome.

The server keeps the last finished calls in memory, 250 by default, lost on restart, with arguments and results cut to 2 KB. Set the length, or exclude busy apps and methods from it, in the config; changes apply at once:

```yaml
dashboard:
  cross_call_history:
    length: 250       # 0 keeps no history
    exclude:
      - sensors       # an app, as caller or target
      - hvac.tick     # a method of an app
      - "*.heartbeat" # a method of any app
```

**Capture** streams every matching call to this browser while it runs, beyond that length, and **Clear** hides the calls listed so far. Mute a method or an app from a call's menu to hide it here and leave it out of a capture; mutes are saved in this browser. Reads with `readProperty` are not listed.

## Logs

![Logs page](./dashboard/logs.png)

The combined log of the system, plugins and apps. Filter by source and level, search, pause the live tail, and jump to errors. Stack traces can be expanded.

## System

The hypervisor's version, uptime, state, config file and location, and the resolved system config. **Reload config** re-reads the config file, in case the file watcher missed a change.

## Cleaning up removed apps

When you remove an app from the config, TypeDaemon stops it but keeps its operating directory and anything it created in HA, in case the removal was a mistake. The Apps page lists it under **Orphaned apps**. **View leftovers** shows what remains, grouped by type, and **Clean up** removes its entities from HA and then deletes its directory. If a step fails, the cleanup stops there, the directory is kept, and you can retry.

The CLI equivalents are `./td delete <app>` and `./td clean` (see [CLI & SSH](./cli)).
