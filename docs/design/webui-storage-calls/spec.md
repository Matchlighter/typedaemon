# TypeDaemon WebUI: Storage and Cross-App Calls tabs

Dec 21, 2026 · @Ethan

## Summary

Two new top-level tabs, **Storage** and **Cross-app calls**, take over the matching sections of System. System keeps only the Hypervisor card and the resolved config. Both tabs use the !101 look: 4px cards, 6px controls, sentence-case labels, no hero cards (these are working views, not summaries).

The clickable mock is in [TypeDaemon Storage and Cross-app calls tabs](https://claude.ai/artifact/QNZJXqyL9E5pQdnDnfNLpT). Static copies: [`mock/storage-tab.dc.html`](mock/storage-tab.dc.html) and [`mock/cross-app-calls-tab.dc.html`](mock/cross-app-calls-tab.dc.html) (design files: `<x-dc>` template syntax, sample data in `renderVals()`; purple dashed `.spec` boxes are design notes, never shipped text).

Nav order: Overview, Apps, Entities, Plugins, Storage, Cross-app calls, Logs, System. Cross-app calls carries a count badge of calls waiting on their target, red when any is stuck (target dead or gone). Storage has no badge.

What the backend has today:

- Each app has one store file in its operating directory, read through the `appStorage` topic (one app at a time) and the `storage.value` / `storage.delete` actions.
- Shared stores are named namespaces (`persistence.shared` is `default`, `load_namespace(name)` loads others). `system` with `stores: true` sends every loaded store with all values inlined, resent on any write. Only stores loaded since the hypervisor started are listed, and `usedBy` is in memory, so both reset on restart.
- Cross-app calls are persisted in `.cross_calls.jkv` only until they finish. A finished call is deleted, so there is no history, no timing and no result to show. `readProperty` reads are never recorded.

The Storage tab needs one new summary topic and a per-store topic. The “recent calls” part of Cross-app calls needs a new in-memory call log on the server. Details in Backend work.

## Storage tab

A list of every store on the left, the selected store’s keys on the right. Route: `#/storage`, `#/storage/app/<id>`, `#/storage/shared/<name>`. With nothing selected, the first store with keys opens.

### Store list

Two groups, each sorted by name. A filter box above filters store names.

| Group | Row shows | Notes |
| --- | --- | --- |
| App stores | App name, state dot, key count, size, last write | One row per configured app, plus orphans with a store file still on disk (orphan badge). A stopped or dead app’s row still shows counts, read from its file. |
| Shared stores | `shared:<name>`, key count, size, last write, used-by apps | Every `*.jkv` in the shared storage folder, loaded or not. Used-by is “this run” only; a store not loaded this run shows “not loaded” in place of users. |

Internal keys (TypeDaemon bookkeeping) are not counted in key count or size, same as the App detail card. An app with no store file shows “empty” and stays in the list, so the list always matches Apps.

### Store detail

Header: store name (links to the app for an app store), state badge, file path with copy button. Meta line: keys, size, last write, used by (shared only).

Body is the existing App detail Storage tab table (`StorageKeyRow` table layout): filter keys, show internal keys toggle, key / value / size / written columns, rows expand to the JSON viewer, large values load lazily, a write flashes its row. App detail’s Storage tab keeps working and links here with “Open in Storage”.

### Actions

- Delete key: app stores have it today (`storage.delete`). Shared stores need `sharedStorage.delete`. Same confirm dialog and caveat: a running app keeps its in-memory value until it writes the key again or restarts. For a shared store the caveat names every app that has it loaded.
- No editing values in this round. It invites races with the running app, and nothing asked for it.
- Copy value (from the JSON viewer, exists today).

### Empty and error states

- No shared stores loaded and none on disk: “No shared stores yet. Apps create one with persistence.shared or load\_namespace().”
- Selected store has no keys: “No stored keys.”
- File unreadable: the row shows a warning icon; the detail pane shows the read error.

## Cross-app calls tab

One filter bar on top, then two lists: **Waiting** (calls not finished, from the persisted store) and **Recent** (finished calls, from a new server-side log). Selecting any row opens a detail pane on the right. Route: `#/calls`, with filters in the query (`?src=lights&dst=notifier`) so a filtered view can be linked from App detail.

### Filter bar

- Source and Target selects (any app, or one app), with a swap button between them. App detail links in with Source or Target preset.
- Method text filter.
- Outcome chips for Recent: All, OK, Failed (rejected, threw, timed out, cancelled).
- Capture and Clear, at the right end (see Recording, below).

Filters apply to both lists. The counts next to each list title show filtered/total when a filter is on.

### Waiting

What System shows today, moved as is: route `source → target.method(args)`, status (`pending`, `started`, `returning`), age, timeout, note, Cancel for pending calls. Stuck calls (target dead or gone) first, with the note “Target notifier is dead”. With both apps running this list is nearly always empty, and that’s the normal state: “Nothing waiting.” in one line, no illustration.

### Recent

A devtools-Network-style table, newest first:

| Column | Content |
| --- | --- |
| Time | Clock time the call was made (`23:05:12.481`) |
| Call | `source → target.method(args)`, args cut at 200 characters as today |
| Outcome | `ok`, `threw`, `rejected`, `timed out`, `cancelled`, `dropped` |
| Duration | made to returned; a thin bar shows how long it waited pending (grey) vs ran (blue) |
| Flags | `no wait` for fire-and-forget, `resumed` if it crossed a restart |

The detail pane shows the full args and the result or error as JSON, the four timestamps (made, started, finished, returned to source), the call id, and links to both apps’ logs at that minute.

### Recording: server history plus Capture (decided Dec 21)

Two sources feed Recent:

- **History, kept on the server.** The server holds the last N finished calls in memory. N comes from the config (suggested key `dashboard.cross_call_history`, default 250, 0 turns it off; see Filtering at the source for its exclude list). It is lost on restart, and args and results are cut to 2 KB each. The tab shows it on open and adds calls as they finish.
- **Capture, in the browser only.** Pressing Capture streams every call event to this browser from then on, not limited by N. The server stores nothing extra. Captured rows stay until Stop and Clear, or until the tab closes. This covers a small or zero N, or watching a busy burst.

The Capture button shows “Capturing, 37 calls” while on. Clear hides rows older than now, in this browser only.

### Filtering at the source

High-rate apps and methods are filtered on the server, so they never reach the browser or the history.

- **Capture follows the filter bar.** Source, Target and Method go up as params of the capture subscription, and the server only sends matching events. Changing a filter while capturing restarts the stream; rows already captured stay.
- **Mute list.** Each call row and the detail pane have Mute this method (`target.method`) and Mute this app (any call from or to it). Muted items show as removable chips in the filter bar and go up with the capture params as excludes. The list is saved in this browser, so it survives reloads.
- **History excludes, in the config.** `dashboard.cross_call_history` takes `{ length: 250, exclude: ["hvac.tick", "sensors", "*.heartbeat"] }`. A bare name is an app (either side of the call), `app.method` is a target method, `*.method` is that method on any target. Excluded calls are not logged at all, so they cost nothing.
- Waiting calls are never filtered out by mutes, because a stuck call needs to stay visible. The Source/Target/Method filters still narrow them.

## Backend work

Checked against branch `feat/dashboard-less-generic` (!101, merged into `0.9` Dec 22) on Dec 21. Names are suggestions.

| Change | Where | Size | Why |
| --- | --- | --- | --- |
| `stores` topic: one summary row per app store and shared store (kind, id, path, keys, internalKeys, bytes, lastWriteAt, appState or usedBy/loaded). No values. | new `stores_topic.ts`, reusing `appStorageSummary` and `storageRows` | Medium | Today only one app’s store is readable at a time, and shared stores come with every value inlined. Stopped apps need a cheap read of their file; cache by file mtime. |
| List shared stores not loaded this run | `SharedStorages.listOnDisk()` scanning `root_directory` for `*.jkv` | Small | `list()` only knows stores loaded since start. |
| `sharedStorage` topic: rows of one shared store, params `{ name }`, keyed deltas like `appStorage` | new topic | Small | Replaces `system` with `stores: true`, which resends all stores on any write. |
| `sharedStorage.delete` action | `actions.ts`, `hypervisor_system_source.ts` | Small | Parity with app stores. Refuse internal keys, as `storage.delete` does. |
| Call log: `CrossCallStore` emits `made`, `started`, `finished`, `returned`, `cancelled`, `timed_out`, `dropped` with timestamps; a ring buffer of finished calls, length from the config (0 = off), plus a live event stream for Capture, filtered on the server by each subscriber’s source, target, method and mute params; config excludes skip logging entirely | `cross_call.ts` | Medium | Finished calls are deleted today with no event, and `CrossAppCall` has only `created_at`. Needs `started_at`, `finished_at` and the outcome before `writeCall(uuid, undefined)`. |
| `crossCalls` topic: `{ waiting: CrossCallRow[], recent: CrossCallLogRow[] }`, appends as deltas | new topic; drop `crossCalls` from `SystemSnapshot` | Small | Lets System stop pushing calls. |
| `stuckCalls` in the `counts` topic | `counts_topic.ts` | Small | Nav badge without holding the calls topic open. |

The client side reuses `StorageKeyRow`, `JsonViewer`, `ConfirmDialog`, `ListStates`, `isStuck` and `sortCalls`. `System.tsx` loses about 140 lines.

## Open questions

- [ ] Recording model: decided Dec 21: server history of configurable length, plus Capture that streams to the browser only.
- [ ] Should `readProperty` reads show in Recent? They aren’t calls and can fire on every MobX recompute, so I left them out.
- [ ] Should the Overview get a card or a Needs-attention row for stuck calls, now that System no longer shows them?
- [ ] Delete key on shared stores: wanted in this round, or read-only first?

## Design rule for the mock

No annotation text inside a screen unless it sits in a `.spec` element with its own look (dashed outline, purple text), so notes can’t leak into shipped UI. The mock follows it, and its Notes tweak hides every `.spec` element.
