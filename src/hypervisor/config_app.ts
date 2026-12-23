
import { merger } from "@matchlighter/common_library/data/config"
import type { Application } from "../runtime/application";
import { LogLevel } from "./logging";
import type { AppPluginsConfiguration } from "./config_plugin";

/** One entry of `Configuration.apps` */
export interface AppConfiguration {
    /** The app's entry file, relative to the config directory. The extension may be left off */
    source: string;

    /** @internal The `source` as written in the config; `source` is replaced by the resolved path during normalization */
    declared_source?: string;

    /** Display name for the dashboard and the app's Home Assistant device. Default: the app id */
    human_name?: string;

    /** Only needed if using named, non-default export */
    export?: string;

    /**
     * A stable id for the app, used in its MQTT application topic and HTTP routes (`/app/<uuid>/...`).
     * Defaults to the app id (its key in `apps`).
     */
    uuid?: string;

    /**
     * Where the app keeps its persisted state, logs and resumable state, relative to the config directory.
     * Default: `.typedaemon/app_environments/<app id>`
     */
    operating_directory?: string;

    /**
     * Allow app code to use blocking APIs (`fs.readFileSync`, `execSync`, ...). Disabled by default since they stall
     * the event loop shared by every app.
     */
    allow_sync?: boolean;

    /**
     * Seconds the app's stop waits for running `@script({ shutdown: "wait" })` runs before cancelling them.
     * Default: `daemon.script_wait_timeout` in the TypeDaemon config
     */
    script_wait_timeout?: number;

    /** Defaults come from `daemon.watch` in the TypeDaemon config. Changes to `watch` apply without a restart */
    watch?: {
        /** Restart the app when its config entry changes (unless it handles the change in `configuration_updated`) */
        config?: boolean;
        /** Restart the app when its source files change */
        source?: boolean;
        // debounce?: number;
    }

    /** A string is shorthand for `{ file }`. Defaults come from `logging` in the TypeDaemon config */
    logging?: {
        /** Log file, relative to the config directory. Rotated daily: `%DATE%` marks where the date goes (appended if absent) */
        file?: string;
        /** Level for the app's own `console` output */
        level?: LogLevel;
        /** Level for TypeDaemon's messages about the app */
        system_level?: LogLevel;
    }

    /**
     * npm packages to install for the app, in `package.json["dependencies"]` format.
     * Merged over (and overriding) the dependency annotations in the app's source.
     */
    dependencies?: any;

    /** Passed to the app as `this.config` */
    config?: any;

    /**
     * Per-app settings of plugins, by plugin id (a key of `plugins` in the TypeDaemon config), eg
     * `plugins: { home_assistant: { ... } }`. Each plugin type documents the settings it takes
     */
    plugins?: AppPluginsConfiguration;
}

/**
 * Maps app `source` strings (as written in the TypeDaemon config) to that app's config type.
 *
 * Populated by the generated `.typedaemon/gen.apps.d.ts` via `declare module "@td"` augmentation.
 */
export interface AppRegistry {}

/**
 * Extract the config type of an app module's export `E`.
 *
 * Infers `C` from an `Application<C>` subclass, else `any`. (A module's exported `Config` type can't be seen from
 * `typeof import()`, so the generated registry references that separately when present.)
 */
export type AppConfigOf<M, E extends string = "default"> =
    M extends { [P in E]: abstract new (...args: any[]) => Application<infer C> } ? C :
    any;

/** Registered module of `K`, and its config type for default export (explicit `Config` export if present) */
type RegisteredModule<K extends keyof AppRegistry> = AppRegistry[K] extends { module: infer M } ? M : never;
type DefaultConfigOf<K extends keyof AppRegistry> =
    AppRegistry[K] extends { Config: infer C } ? C : AppConfigOf<RegisteredModule<K>>;

type AppConfigurationFor<K extends keyof AppRegistry> =
    Omit<AppConfiguration, "source" | "export" | "declared_source" | "config"> & {
        source: K;
    } & (
        // Default export: prefer an explicit `Config`
        | {
            export?: "default";
            /** Partial since a config may be built up from defaults and/or overridden at runtime */
            config?: Partial<DefaultConfigOf<K>>;
        }
        // Named exports: infer from the export
        | {
            [E in Exclude<keyof RegisteredModule<K> & string, "default">]: {
                export: E;
                config?: Partial<AppConfigOf<RegisteredModule<K>, E>>;
            }
        }[Exclude<keyof RegisteredModule<K> & string, "default">]
    )

/**
 * App entries for `Configuration.apps`. Once apps are registered in `AppRegistry`, `source` must be one of them
 * (and `config` is checked against that app's config type). Until then, the loose `AppConfiguration` is accepted.
 */
export type AppEntryConfiguration = [keyof AppRegistry] extends [never]
    ? AppConfiguration
    : { [K in keyof AppRegistry]: AppConfigurationFor<K> }[keyof AppRegistry];

export const defaultAppConfig: AppConfiguration = {
    source: null,
    export: null,
    logging: {},
    config: {},
}

export const AppConfigMerger = merger<AppConfiguration>({
    watch: merger(),
    logging: merger({
        
    }, (v) => (typeof v == 'string' ? { file: v } : v)),
})

