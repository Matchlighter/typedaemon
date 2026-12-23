# Apps & config

## The config file

TypeDaemon reads `typedaemon_config.ts` from the root of its config directory. `typedaemon.ts`, `.js`, `.json` and `.yaml` variants are also accepted. A TS or JS config exports either the config object or a function (sync or async) that returns it. It has three main parts:

- `plugins`: connections to Home Assistant, MQTT and the HTTP server. See [Home Assistant](./home-assistant) and [MQTT & HTTP](./mqtt-and-http).
- `apps`: the apps to run.
- Global settings: `location`, `logging`, `dashboard`, `dependencies`, `tsconfig`, `sentry` and more.

Every option is documented in [`Configuration`](/api/interfaces/_td.Configuration) and [`AppConfiguration`](/api/interfaces/_td.AppConfiguration).

TypeDaemon watches the config file. When it changes, apps whose entries changed are restarted (or told about the change, see [below](#reacting-to-config-changes)), new apps are started, and removed apps are stopped.

### Splitting the config

A TS or JS config can import other config files by relative path: `.ts`, `.js`, `.json`, `.yaml` or `.yml`. Imported files are watched too. This is useful for keeping a group of app entries in a file of its own:

```ts
// typedaemon_config.ts
import type { Configuration } from "@td";
import lighting from "./lighting_apps";

export default async function (): Promise<Configuration> {
    return {
        location: { timezone: "America/Denver" },
        logging: { application: "info", system: "warn" },
        plugins: {
            home_assistant: { type: "home_assistant" },
            mqtt: { type: "mqtt" },
        },
        apps: {
            ...lighting,
            garage: {
                source: "applications/garage",
                human_name: "Garage",
                config: { close_after_minutes: 20 },
            },
        },
    }
}
```

```ts
// lighting_apps.ts
import type { Configuration } from "@td";

export default {
    kitchen_lights: {
        source: "applications/motion_lights.ts",
        config: { sensor: "binary_sensor.kitchen_motion", light: "light.kitchen" },
    },
    hallway_lights: {
        source: "applications/motion_lights.ts",
        config: { sensor: "binary_sensor.hallway_motion", light: "light.hallway" },
    },
} satisfies Configuration["apps"];
```

## App entries

Each key under `apps` is an app id. The id names the app in logs and the dashboard, and also names its state directory, so renaming an app gives it a fresh state. The most used fields:

| Field | Purpose |
| --- | --- |
| `source` | Path to the app's entry file, or to a directory with an `index.ts`. Relative to the config directory. |
| `config` | Anything you want to pass to the app. Read it as `this.config` or `current.config`. |
| `human_name` | Display name in the dashboard and on the app's device in HA. |
| `export` | Named export to use instead of the default export. |
| `uuid` | Stable id used for entity unique IDs, MQTT topics and HA action names. Defaults to the app id. |
| `logging` | Per-app log `level` and `file`. |
| `watch` | Turn off restarting on `config` or `source` changes. |
| `dependencies` | npm packages for the app (see [Dependencies](#dependencies)). |
| `plugins` | Per-app settings of plugins, keyed by plugin id, eg `plugins: { home_assistant: { ... } }`. Each plugin documents the settings it takes. |
| `script_wait_timeout` | Seconds the app's stop waits for `@script({ shutdown: "wait" })` runs before cancelling them. Default `daemon.script_wait_timeout` (30). |

As the example above shows, the same source can run as several apps with different `config`.

## Writing an app

An app module's default export is usually a class. Extending [`Application`](/api/classes/_td.Application) is optional, but it gives you a typed `this.config` and a default `configuration_updated`:

```ts
import { Application, ha } from "@td";

export type Config = {
    sensor: string;
    light: string;
    /** Seconds without motion before turning off */
    off_after?: number;
};

export default class MotionLights extends Application<Config> {
    async initialize() {
        console.log(`Watching ${this.config.sensor}`);
    }

    // Called when only `config` changed. Without this, the app restarts.
    configuration_updated(new_config: Config, old_config: Config) {
        console.log("off_after is now", new_config.off_after);
    }
}
```

A plain class works too. Use [`current.config`](/api/variables/_td.current) to read the config:

```ts
import { current } from "@td";

export type Config = { greeting: string };

export default class Plain {
    async initialize() {
        console.log(current.config.greeting);
    }

    shutdown() {
        console.log("bye");
    }
}
```

A module with no default export runs as a script: the module body is the app. [`script_app.ts`](https://github.com/Matchlighter/typedaemon/blob/master/skel/applications/script_app.ts) is an example.

### Typed app config

TypeDaemon generates a registry of your apps, so `config` in `typedaemon_config.ts` is type-checked against what the app expects. The type comes from an exported `Config` type if the module has one, otherwise from the `Application<C>` type argument. The registry is rewritten whenever `apps` changes.

### Lifecycle

1. The module is loaded and the class is constructed.
2. `initialize()` runs, if defined. It may be async and must finish within a timeout. Decorators such as `@ha.subscribe_state` are not fully set up yet at this point.
3. Decorators are applied and [resumables](./resumable) from the last run are resumed.
4. The app is *started*: [`@lifecycle.on_started`](/api/variables/_td.lifecycle.on_started) hooks run. Most startup logic belongs here.
5. On stop, [`@lifecycle.on_shutdown`](/api/variables/_td.lifecycle.on_shutdown) hooks and `shutdown()` run, resumables are saved, and subscriptions, entities and timers the app created are cleaned up for you.

`on_started` and `on_shutdown` work as decorators or as plain calls (`lifecycle.on_shutdown(() => ...)`).

If startup throws, the app is marked dead. The dashboard shows the error and the phase it failed in. A dead app still watches its files, so saving a fix starts it again.

### Reacting to config changes

When an app's entry changes, TypeDaemon restarts the app. The exception is a change limited to `config` (or `logging`) while the app is running: TypeDaemon then calls `configuration_updated(new_config, old_config)` if the app defines one, and only restarts if it doesn't.

### Hot reload

TypeDaemon watches the app's entry file and every local file it imports, and restarts the app when one of them changes. Set `watch: { source: false }` on the app entry to turn that off, or `daemon.watch` in the config to change it globally. Changes to `watch` apply to running apps without a restart.

To make a larger edit without a restart on every save, hold restarts first. Hold one app from its dashboard page or with `./td hold <app>`, or all apps with **Hold all** in the Apps list or `./td hold`. While held:

- Source and config changes don't restart the app. The dashboard marks it *held · changes pending*. A `configuration_updated` handler still runs right away; only the restart waits.
- You can still restart, stop and start the app yourself. The hold stays on.
- When you resume (`./td resume [app]`), an app that changed restarts once.

A hold doesn't keep a copy of the old source: if the app restarts for another reason, it loads the files as they are on disk. Holds end when TypeDaemon restarts.

## Dependencies

Apps can use npm packages. There are three ways to declare them:

1. **In the source file**, for single-file apps. TypeDaemon reads a `@dependencies` block comment and installs the packages before the app starts:

    ```ts
    /**
     * @dependencies {
     *   date-fns: ^3.6.0
     * }
     */
    import { Application } from "@td";
    ```

    `@dependency date-fns ^3.6.0` declares a single package.
2. **In the app entry**, with `dependencies: { "date-fns": "^3.6.0" }`. These override the annotations.
3. **With a `package.json`**: if the app's directory has a `package.json`, the app is treated as a self-contained project. Its dependencies are installed into that directory with its lockfile. Use `./td yarn add <pkg>` from that directory to manage them (see [CLI & SSH](./cli)).

To share packages between all apps, list them under `dependencies` in the global config. To load a package once in the host process instead of once per app, add it to `hosted_modules`.

Apps run in their own sandbox. Blocking Node APIs such as `fs.readFileSync` and `execSync` throw by default, because they stall every app. Use the async versions, or set `allow_sync: true` on the app entry if you really need them.

## Where state lives

Each app gets an operating directory at `.typedaemon/app_environments/<app id>/`. It holds the app's logs, its [persisted values](./resumable#persistence) (`.persistence.jkv`) and its saved resumables (`.resumable_state.json`). Set `operating_directory` on the entry to move it.

When you remove an app from the config, this directory stays, along with any entities the app created in HA. The dashboard lists such apps as orphans. Clean them up from there or with `./td delete <app>` (see [CLI & SSH](./cli)).

## Using several Home Assistant instances

`ha`, `mqtt` and `http` from `@td` use the plugins with the ids `home_assistant`, `mqtt` and `http`. To use a plugin under another id, for example a second HA instance, get its API with [`get_plugin`](/api/functions/_td.get_plugin):

```ts
import { get_plugin, ha } from "@td";

const ha2 = get_plugin<typeof ha>("home_assistant_cabin");
```
