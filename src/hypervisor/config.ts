
import * as path from "path";
import { TsConfigJson } from "type-fest";

import { merger } from "@matchlighter/common_library/data/config"

import { AppConfiguration, AppEntryConfiguration } from "./config_app";
import { HostModuleGraph } from "../common/host_modules";
import { PluginConfiguration, PluginEntryConfiguration } from "./config_plugin";
import { LogLevel } from "./logging";
import type { CrossCallHistoryConfig } from "./cross_call_history";

/**
 * The TypeDaemon config file (`typedaemon_config.ts`, or `.js`/`.json`/`.yaml`).
 * Changes are applied while running when `daemon.watch.config` is on.
 */
export interface Configuration {
    /** TypeDaemon itself */
    daemon?: {
        /** File watching. All default to `true` */
        watch?: {
            /** Reload this config file when it (or a config file it imports) changes */
            config?: boolean;
            /** Default for each app's `watch.config`: restart an app when its config entry changes */
            app_configs?: boolean;
            /** Default for each app's `watch.source`: restart it when its source files change. Not plugins' (theirs defaults to `false`) */
            app_source?: boolean;
            // app_debounce?: number;
        },
        /** Default for each app's `script_wait_timeout`: seconds an app's stop waits for `@script({ shutdown: "wait" })` runs. Default 30 */
        script_wait_timeout?: number;
    },

    /**
     * TypeDaemon's own location. When set, the schedule helpers use it instead of Home Assistant's (`timezone` for
     * times, `latitude`/`longitude` for the sun) unless a call passes `{ timezone }`/`{ sun }`.
     */
    location?: {
        /** Degrees */
        latitude?: number;
        /** Degrees */
        longitude?: number;
        /** Meters */
        elevation?: number;
        /** IANA name, eg `America/Denver` */
        timezone?: string;
    },

    /** Log levels and files */
    logging?: {
        /** Default log level for apps (each app's `logging.level`). Default `info` */
        application?: LogLevel;
        /** Default log file for apps. `{app}` is replaced by the app id. Default: `logs/%DATE%.log` in the app's operating directory */
        applications_file?: string;

        /** Log level for TypeDaemon itself, and the default for TypeDaemon's messages in app logs. Default `warn` */
        system?: LogLevel;
        /** Log file for TypeDaemon itself, relative to the config directory */
        system_file?: string;

        /** Not currently used. Set `logging.file` on each plugin instead */
        plugins_file?: string;
    };

    /** The dashboard's own HTTP listener (separate from the `http` plugin) */
    dashboard?: {
        /** @default 8099 */
        port?: number;
        /** Opt-in shared secret granting direct access (`Authorization: Bearer` or `?token=`). By default only the HA supervisor ingress proxy is accepted. */
        token?: string;
        /** The finished cross-app calls the dashboard's Cross-app calls tab shows on open. Applied at once, without a restart */
        cross_call_history?: CrossCallHistoryConfig;
    };

    /** Error reporting to Sentry */
    sentry?: {
        /** DSN for errors from your applications (failed startups, unhandled errors in app code). App errors are not reported when unset. */
        dsn?: string;
        /**
         * DSN for system errors (TypeDaemon itself, built-in plugins). Unset: TypeDaemon's default (unless
         * `enable_remote` is off); `null` or `''`: don't report system errors.
         */
        system_dsn?: string | null;
        /**
         * Whether DSNs you didn't set yourself apply: TypeDaemon's default `system_dsn`, and the DSNs external plugin
         * authors declare for their plugins' errors. DSNs you set (`system_dsn`, a plugin's `sentry_dsn`) apply either way.
         * @default true
         */
        enable_remote?: boolean;
    }

    /**
     * Override parts of the TypeDaemon-default `tsconfig.json` file
     */
    tsconfig?: TsConfigJson;

    /**
     * Packages that always load in the host (Hypervisor) and are shared with requiring apps, rather than each app loading its own instance.
     * Strings match a package name exactly (`"lodash"`, `"@scope/pkg"`); RegExps are tested against the package name.
     * Resolution still follows the app's lookup paths; only where the module is evaluated changes.
     */
    hosted_modules?: (string | RegExp)[];

    /**
     * Packages to pre-install, specified in `package.json["dependencies"]` format.
     *
     * Installed at startup into `<config root>/node_modules` (via a TD-managed `<config root>/package.json`)
     * and available to every app. Like other app dependencies, they are loaded inside each app's VM, not the host.
     */
    dependencies?: Record<string, string>;

    /**
     * Plugin instances, by id. The id is what `get_plugin()` takes. Each needs a `type` (`home_assistant`, `mqtt`, `http`
     * or a registered external type, see `PluginRegistry`), a `source` (a local plugin file), or both.
     */
    plugins?: Record<string, PluginEntryConfiguration>,

    /** Apps to run, by id */
    apps: Record<string, AppEntryConfiguration>,
}

/** A `Configuration` after the hypervisor has normalized it (app entries have defaults applied and `source` resolved) */
export type NormalizedConfiguration = Omit<Configuration, "apps" | "plugins"> & {
    apps: Record<string, AppConfiguration>;
    plugins?: Record<string, PluginConfiguration>;
}

/** Seconds, see `daemon.script_wait_timeout` */
export const DEFAULT_SCRIPT_WAIT_TIMEOUT = 30;

export const defaultConfig: NormalizedConfiguration = {
    daemon: {
        watch: {
            config: true,
            app_configs: true,
            app_source: true,
            // app_debounce: 2000,
        },
        script_wait_timeout: DEFAULT_SCRIPT_WAIT_TIMEOUT,
    },
    logging: {
        application: "info",
        // applications_file: "{app}.log",
        system: "warn",
        // system_file: "./logs/%DATE%.log",
    },
    dashboard: {
        port: 8099,
    },
    plugins: {},
    apps: {},
}

export const ConfigMerger = merger<NormalizedConfiguration>({
    daemon: merger({
        watch: merger(),
    }),
    logging: merger(),
    dashboard: merger(),
})

/**
 * Read a config file. JS/TS config files may import other config files by relative path (`.ts`, `.js`, `.json`, `.yaml`/`.yml`),
 * eg to keep related app entries in their own file. Every read loads all of them afresh.
 * @returns the config, and every config file it was built from (the given one first)
 */
export const readConfigFile = async (file: string): Promise<{ config: Configuration, files: string[] }> => {
    const graph = new HostModuleGraph();
    const abs = path.resolve(file);
    try {
        const exported = graph.load(abs);
        const data = file.match(/\.[jt]s$/) ? (exported?.default ?? exported) : exported;
        const config = typeof data == 'function' ? await data() : data;
        return { config, files: graph.files };
    } catch (ex) {
        throw new ConfigLoadError(ex, [...new Set([abs, ...graph.files])]);
    }
}

/** A config read failed; `files` are the config files it got to (so they can be watched for a fix) */
export class ConfigLoadError extends Error {
    constructor(readonly cause: any, readonly files: string[]) {
        super(cause?.message ?? String(cause), { cause });
    }
}
