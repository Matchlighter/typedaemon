
import * as fs from "fs";
import * as json5 from 'json5';
import { Module, createRequire } from "module";
import * as path from "path";
import { TsConfigJson } from "type-fest";

import { merger } from "@matchlighter/common_library/data/config"

import { AppConfiguration, AppEntryConfiguration } from "./config_app";
import { convertTypescript } from "../common/util";
import { parseYaml } from "../common/ha_yaml";
import { PluginConfiguration } from "./config_plugin";
import { LogLevel } from "./logging";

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
            /** Default for each app's `watch.source`: restart an app when its source files change */
            app_source?: boolean;
            // app_debounce?: number;
        },
        /** Default for each app's `script_wait_timeout`: seconds an app's stop waits for `@script({ shutdown: "wait" })` runs. Default 30 */
        script_wait_timeout?: number;
    },

    /**
     * TypeDaemon's own location. Used by the schedule helpers when Home Assistant's can't be used
     * (no `home_assistant` plugin, or `{ timezone: "td" }`/`{ sun: "td" }` passed), and by
     * `parseTimeOfDay`/`nowIsBetween` to decide which day is "today".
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
    };

    /** Error reporting to Sentry */
    sentry?: {
        /** DSN for errors from your applications (failed startups, unhandled errors in app code). App errors are not reported when unset. */
        dsn?: string;
        /** DSN for system errors (TypeDaemon itself, plugins). Unset: TypeDaemon's default; `null` or `''`: don't report system errors. */
        system_dsn?: string | null;
    }

    /**
     * Override parts of the TypeDaemon-default `tsconfig.json` file
     */
    tsconfig?: TsConfigJson;

    /**
     * Extra `compilerOptions.paths` for the generated `tsconfig.json`. This only affects type checking and editors:
     * imports are not resolved through it at runtime.
     */
    path_maps?: Record<string, string[]>;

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

    /** Plugin instances, by id. Each needs a `type` (`home_assistant`, `mqtt` or `http`). The id is what `get_plugin()` takes */
    plugins?: Record<string, PluginConfiguration>,

    /** Apps to run, by id */
    apps: Record<string, AppEntryConfiguration>,
}

/** A `Configuration` after the hypervisor has normalized it (app entries have defaults applied and `source` resolved) */
export type NormalizedConfiguration = Omit<Configuration, "apps"> & {
    apps: Record<string, AppConfiguration>;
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

/** Extensions a config file (or a file it imports) may have, in resolution order */
const CONFIG_MODULE_EXTENSIONS = [".ts", ".js", ".json", ".yaml", ".yml"];

/**
 * Read a config file. JS/TS config files may import other config files by relative path (`.ts`, `.js`, `.json`, `.yaml`/`.yml`),
 * eg to keep related app entries in their own file. Every read loads all of them afresh.
 * @returns the config, and every config file it was built from (the given one first)
 */
export const readConfigFile = async (file: string): Promise<{ config: Configuration, files: string[] }> => {
    const loaded = new Map<string, { exports: any }>();
    try {
        const exported = loadConfigModule(path.resolve(file), loaded);
        const data = file.match(/\.[jt]s$/) ? (exported?.default ?? exported) : exported;
        const config = typeof data == 'function' ? await data() : data;
        return { config, files: [...loaded.keys()] };
    } catch (ex) {
        throw new ConfigLoadError(ex, [...new Set([path.resolve(file), ...loaded.keys()])]);
    }
}

/** A config read failed; `files` are the config files it got to (so they can be watched for a fix) */
export class ConfigLoadError extends Error {
    constructor(readonly cause: any, readonly files: string[]) {
        super(cause?.message ?? String(cause), { cause });
    }
}

function loadConfigModule(file: string, loaded: Map<string, { exports: any }>) {
    const cached = loaded.get(file);
    if (cached) return cached.exports;
    // Recorded before anything can fail, so a failed read still names this file
    loaded.set(file, { exports: undefined });

    const src = fs.readFileSync(file).toString();
    const ext = path.extname(file);

    if (ext == ".json") {
        loaded.set(file, { exports: json5.parse(src) });
    } else if (ext == ".yaml" || ext == ".yml") {
        loaded.set(file, { exports: parseYaml(src, { filename: file }) });
    } else if (ext == ".ts" || ext == ".js") {
        const code = ext == ".ts" ? convertTypescript(src, file) : src;
        const mod = new Module(file) as any;
        mod.filename = file;
        mod.paths = (Module as any)._nodeModulePaths(path.dirname(file));
        // Registered before running, so import cycles see the partial exports (as with Node's own require)
        loaded.set(file, mod);
        const nodeRequire = createRequire(file);
        mod.require = (request: string) => {
            if (!request.match(/^\.{0,2}\//)) return nodeRequire(request);
            return loadConfigModule(resolveConfigModule(request, file), loaded);
        };
        mod._compile(code, file);
    } else {
        throw new Error(`Unknown config file type: ${file}`);
    }

    return loaded.get(file).exports;
}

function resolveConfigModule(request: string, fromFile: string) {
    const base = path.resolve(path.dirname(fromFile), request);
    const candidates = [
        base,
        ...CONFIG_MODULE_EXTENSIONS.map(e => base + e),
        ...CONFIG_MODULE_EXTENSIONS.map(e => path.join(base, "index" + e)),
    ];
    const found = candidates.find(c => fs.statSync(c, { throwIfNoEntry: false })?.isFile());
    if (!found) throw new Error(`Cannot find config file '${request}' imported from ${fromFile}`);
    return found;
}
