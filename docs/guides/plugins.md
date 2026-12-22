# Writing plugins

Most of what you build belongs in an app. A few things don't, and this page covers how to tell them apart and how to write the second kind yourself.

::: warning Experimental
The plugin SDK (`typedaemon/plugin`) is not covered by semver. Anything in it can change or disappear in any release, including patch releases. Plugins also run inside the daemon with no sandbox (see [Crash risk](#crash-risk)). Pin the TypeDaemon version you test against.
:::

## App, plugin or library?

|                | Runs                                | Use for                                                       |
| -------------- | ----------------------------------- | ------------------------------------------------------------- |
| **App**        | Sandboxed, one instance per entry   | Your automations, and services other apps call into           |
| **Plugin**     | In the daemon, shared by all apps   | A shared connection or resource that apps use through an API  |
| **Library**    | Wherever the importing code runs    | Helper functions and classes                                  |

Write a **plugin** when at least one of these is true:

- Apps share one resource, such as a socket, a connection, or a server port.
- The resource has to know which app is calling, to keep per-app state and clean it up when that app stops. (MQTT gives each app its own subscriptions this way.)
- You want an API that apps use as a decorator or that hooks into app startup, such as `@mqtt.subscribe(...)`.
- It needs a connection that shows up on the [dashboard](./dashboard) with a state and a status line.

Otherwise:

- A **stateful service** that other apps talk to is an app. Other apps reach it through `callMethod` and `readProperty`, and it keeps the sandbox, [persistence](./resumable) and restart handling that apps get.
- **Helpers** are a library: a TS file imported by relative path, or an npm package in `dependencies`. To load a package once in the daemon instead of once per app, add it to `hosted_modules` (see [Apps & config](./apps-and-config#dependencies)).

If you aren't sure, start with an app.

## A local plugin

A plugin type is a module whose default export is a `definePlugin(...)` definition. Put it anywhere under the config directory:

```ts
// plugins/counter.ts
import { Plugin, RequireRestart, assert_application_context, definePlugin, getOrCreateLocalData } from "typedaemon/plugin";

export interface CounterConfig {
    /** Where counting starts. Default 0 */
    start?: number;
}

export interface CounterApi {
    /** Increment this app's counter and return the new value */
    bump(): number;
}

class CounterPlugin extends Plugin<CounterConfig> {
    async initialize() {
        // Connect to things here. Register cleanups with this.addCleanup(...)
    }

    async shutdown() {
        // Optional: release anything addCleanup doesn't cover
    }

    configuration_updated(new_config: CounterConfig, old_config: CounterConfig) {
        // Apply the change in place, or `throw new RequireRestart()` to restart the plugin with the new config
    }

    // What apps get from get_plugin(id, "counter")
    getAPI(): CounterApi {
        return {
            bump: () => {
                const app = assert_application_context();
                const state = getOrCreateLocalData(this, app, "counter", () => ({ n: this.config.start ?? 0 }));
                return ++state.n;
            },
        };
    }
}

export default definePlugin<CounterConfig>({
    load: () => CounterPlugin,
});
```

`Plugin` has one abstract member, `configuration_updated`. The base class ([`Plugin`](/api/classes/typedaemon_plugin.Plugin)) also has hooks for the dashboard: `connectionState`, `connectionTarget` and `statusSummary`, plus `connectionChanged()` to tell the dashboard they changed.

When app code calls into your plugin, `current.application` is that app, as an [`AppHandle`](/api/interfaces/typedaemon_plugin.AppHandle). It has the app's `id` and `uuid`, its lifecycle `state`, `cleanups` for per-app teardown, `invoke` to run code as the app, and the app's log. Outside an app call `current.application` is `null`. `assert_application_context()` returns the app, or throws if no app is calling.

To reach another plugin, use `current.hypervisor.getPlugin(id)` or `listPlugins()`. Each returns a [`PluginHandle`](/api/interfaces/typedaemon_plugin.PluginHandle) with the plugin's `id`, its lifecycle `state`, and its `instance` (your `Plugin` object) once it has started.

`typedaemon/plugin` has helpers for plugins that serve apps:

- `getOrCreateLocalData(plugin, app, key, builder)` keeps per-app state. It is dropped with the app, so it needs no cleanup.
- `bind_callback_env(callback)` makes a callback run as the app that registered it, so errors and logging land in that app's log.
- `client_call_safe(fn, ...args)` calls app code and reports a throw to the app's log instead of crashing the plugin.
- `pluginAnnotationDecorator` and `notePluginAnnotation` add decorators for app methods and accessors. The MQTT plugin's `@mqtt.subscribe` is built on them.
- `makeApiExport(factory)` builds a default export like `mqtt` or `http`. It resolves the plugin lazily through `factory.defaultPluginId`.

The full list is in the [`typedaemon/plugin` reference](/api/modules/typedaemon_plugin). Plugin source files can use decorators and TypeScript syntax; TypeDaemon transpiles them.

Then point a config entry at it:

```ts
plugins: {
    counter: {
        source: "./plugins/counter.ts", // relative to the config directory
        start: 10,                      // everything else goes to your plugin as its config
    },
},
```

The entry id (`counter`) is what apps pass to `get_plugin`:

```ts
import { Application, get_plugin, lifecycle } from "@td";

export default class Demo extends Application {
    @lifecycle.on_started
    started() {
        console.log(get_plugin("counter").bump());
    }
}
```

### Typing it

Without a `type`, a `source` entry isn't checked and `get_plugin` returns `any`. To get both checked, give the entry a `type` and register that type with the `PluginRegistry` interface by augmenting `typedaemon/plugin`:

```ts
// plugins/counter.ts (continued)
import type { PluginRegistration } from "typedaemon/plugin";

const counterPlugin = definePlugin<CounterConfig & { type: "counter" }>({ load: () => CounterPlugin });
export default counterPlugin;

declare module "typedaemon/plugin" {
    interface PluginRegistry {
        counter: PluginRegistration<typeof counterPlugin, CounterApi>;
    }
}
```

Always augment `typedaemon/plugin`, not `@td`, even though `@td` exports `PluginRegistry` too. A plugin package can't name `@td` (it only exists in the config directory's generated tsconfig), and TypeScript keeps only one of the forms when both are used, so a `@td` augmentation would hide the types of every plugin that augments `typedaemon/plugin`.

```ts
plugins: {
    counter: { type: "counter", source: "./plugins/counter.ts", start: "ten" }, // type error
},
```

```ts
const counter = get_plugin("counter"); // CounterApi
```

TypeDaemon writes `.typedaemon/gen.plugins.d.ts`, which maps each plugin id that has a `type` to that type, so `get_plugin(id)` returns that type's API. It rewrites the file when `plugins` changes, as it does `gen.apps.d.ts` for apps. This typing exists only at compile time: at runtime, `get_plugin(id)` doesn't check the plugin's type. For an id without a `type`, or one not in the config, use `get_plugin(id, type)` or `get_plugin<Api>(id)`.

`get_plugin(id, type)` does check at runtime that the plugin is of that type. Leave the second argument of `PluginRegistration` out for a plugin without an API. A plugin's `type` should differ from the names of built-in plugins (`home_assistant`, `mqtt`, `http`): a built-in type always wins over `source`, and a built-in type that also has `source` is an error.

### Per-app settings

A plugin can take settings from each app's entry, under `plugins.<plugin id>`. Declare their type as the second type argument of `definePlugin`, and read an app's settings with `this.appConfig(app)`:

```ts
interface CounterAppConfig { step?: number }

class CounterPlugin extends Plugin<CounterConfig, CounterAppConfig> {
    bump(app: AppHandle) {
        this.count += this.appConfig(app)?.step ?? 1;
    }
}

const counterPlugin = definePlugin<CounterConfig & { type: "counter" }, CounterAppConfig>({ load: () => CounterPlugin });
```

```ts
apps: {
    garden: { source: "./apps/garden", plugins: { counter: { step: 2 } } },
},
```

The settings are checked against the type of the plugin each id names, so only plugins configured with a `type` take them. A plugin that declares no type for them takes none. TypeScript only checks them at compile time, so validate them at runtime like any other user input. Changing them restarts the app.

The augmentation has to be in the TypeScript program that checks your config. A file in the config directory is picked up by the default `tsconfig`.

## Packaging as an npm package

To share a plugin, publish it as a package whose main export is the definition:

```json
{
  "name": "typedaemon-plugin-counter",
  "version": "0.1.0",
  "main": "dist/index.js",
  "types": "dist/index.d.ts",
  "exports": {
    ".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" },
    "./package.json": "./package.json"
  },
  "peerDependencies": {
    "typedaemon": ">=0.9.0"
  }
}
```

- Make `typedaemon` a **peer** dependency, never a regular one. Inside the daemon every `import "typedaemon/plugin"` (and `@td`) resolves to the running daemon's copy, even in nested packages, so your plugin shares classes and state with the daemon. A copy installed as a regular dependency would be ignored, and TypeDaemon logs a warning when it sees one. The version range is not checked.
- Ship compiled JavaScript, not TypeScript source: package code loads as a plain Node module. ESM packages (`"type": "module"` or a `.mjs` entry) work like CommonJS ones in the Docker image. They load, share the daemon's copy of `typedaemon/plugin`, and start, which `test/e2e/plugin-packages` checks. When you run TypeDaemon from source (`yarn dev`), an ESM package gets a second copy of the SDK. Node's `require` resolves the entry, so if your `package.json` has `exports`, give it a `require` or `default` condition. A package whose `exports` has only `import` fails to load. For the same reason no module in the package (or that it imports) may use top-level `await`: Node refuses to `require` one (`ERR_REQUIRE_ASYNC_MODULE`).
- Export the definition as the default export or as the module itself (`module.exports = definePlugin(...)`).
- Put the `declare module "typedaemon/plugin"` augmentation in the `.d.ts` you ship, so users get typed config and `get_plugin`.

## Configuring a package

Install it through `dependencies` and use its package name as the `type`:

```ts
dependencies: { "typedaemon-plugin-counter": "^0.1.0" },
plugins: {
    counter: { type: "typedaemon-plugin-counter", start: 10 },
},
```

TypeDaemon installs `dependencies` before it starts plugins. A `type` that looks like a package name but isn't installed fails with a message that says so. Once the package is loaded it is shared with apps: an app that imports it gets the plugin's instance, not a second copy in its sandbox.

Because the package's types register under the package name, `get_plugin("counter", "typedaemon-plugin-counter")` is the typed form (or just `get_plugin("counter")` for a configured id). Types from the package reach your config only if its augmentation is in your TypeScript program, which means importing the package's types once, for example `import type {} from "typedaemon-plugin-counter";` in a config-side file.

## Error reporting (Sentry)

A plugin type can send its errors to a Sentry project of its own. Declare the DSN in the definition's manifest:

```ts
export default definePlugin<CounterConfig>({
    load: () => CounterPlugin,
    manifest: { sentry_dsn: "https://<key>@o0.ingest.sentry.io/<project>" },
});
```

Don't call Sentry yourself. TypeDaemon reports errors from the plugin's code (construction, `initialize`, `shutdown`, config changes, and unhandled errors while it runs) to that DSN, tagged with the plugin id.

Users decide whether it applies:

- `sentry.enable_remote: false` in the config drops every DSN the user didn't set, yours included.
- `plugins.<id>.sentry_dsn` replaces yours with the user's own DSN, or with `null` turns reporting off for that plugin.

A plugin without a DSN (from its author or its user) reports nothing. Its errors never go to TypeDaemon's own DSN, which is for built-in plugins and the daemon itself.

## Restart semantics

- **Config entry changes.** With `watch.config` on (the default, from `daemon.watch.app_configs`), the plugin's `configuration_updated(new, old)` runs. Handle what you can in place. Throw `RequireRestart` for a change you can't apply that way, and the plugin restarts.
- **Local `source` changes.** With `watch.source: true` (off by default, whatever `daemon.watch.app_source` says: plugin code runs unsandboxed, so a plugin that doesn't clean up leaks on every reload), TypeDaemon watches the plugin file and everything it imports by relative path. A change restarts the plugin after the files have been quiet for 2 seconds. The files load afresh on each restart, so your edits take effect. A plugin that failed to load (a syntax error, say) keeps its watchers, so fixing the file starts it.
- **npm packages.** Packages load through Node's module cache. Once no plugin uses a package (its entries removed or stopped), TypeDaemon drops the package's files from that cache, so adding an entry back loads a new version. Without that, a new version needs a daemon restart. A package that fails to load (it throws, or exports no plugin definition) is dropped from the cache too, so a fixed version loads afresh. If a package plugin fails to load or start, changing that package's version in `dependencies` installs it and starts the plugin again, without a daemon restart. With `watch.source: true`, a plugin that failed to load also restarts when the package's `package.json` or entry file changes. Node caches `package.json` files until the daemon restarts, though, so a fix to a package's `main`, `exports` or `type` needs a restart. Apps already running keep the sandboxed copy of a package they loaded before it became a plugin package; restart them to share the plugin's copy. Packages installed beside it (its dependencies, and those that plugin files import) stay cached until the daemon restarts, as do ES modules, which Node can't unload.
- **Apps are not restarted.** While a plugin restarts, `get_plugin` throws "not started" for the apps that call it. Per-app state held in the plugin is lost with the old instance, so keep anything that must survive in the app. Register teardown with `addCleanup` so a restart doesn't leak connections or listeners.

## Crash risk

Plugins run in the daemon's own process and context, with full access to Node, the filesystem and the daemon's internals. There is no sandbox. An unhandled exception or a blocking loop in a plugin affects every app, and nothing separates a plugin from the daemon's state. Only install plugins you trust, and treat an npm plugin like any dependency of the daemon itself.

Failures while loading or starting a plugin are contained: the plugin is marked dead, the error is logged and shown on the dashboard, and apps keep running. Errors in app callbacks that reach your plugin are your job to catch, which is what `client_call_safe` is for.
