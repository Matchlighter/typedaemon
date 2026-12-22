import * as Sentry from "@sentry/node";
import { inspect } from "util";

import { mapStackTrace } from "../app_transformer/source_maps";
import { current } from "./safe_current";

// The hypervisor installs its own process-level handlers (which route by app/system); Sentry's would double-report
const OWN_HANDLER_INTEGRATIONS = new Set(["OnUncaughtException", "OnUnhandledRejection"]);

/**
 * Where system errors (TypeDaemon itself, plugins) go when `sentry.system_dsn` is not configured.
 * TODO: set to the project's DSN before release.
 */
export const DEFAULT_SYSTEM_DSN: string | undefined = undefined;

/**
 * `system_dsn` `undefined` = not configured: the default (else the `SENTRY_DSN` environment variable), unless
 * `enable_remote` is off. `null` or `''` = explicit opt-out: nothing is reported, whatever the environment says.
 */
export function resolveSystemDsn(cfg: SentryConfig | undefined, fallback = DEFAULT_SYSTEM_DSN): { dsn?: string; enabled: boolean } {
    const configured = cfg?.system_dsn;
    if (configured === undefined) return (cfg?.enable_remote ?? true) ? { dsn: fallback, enabled: true } : { enabled: false };
    if (!configured) return { enabled: false };
    return { dsn: configured, enabled: true };
}

/** What decides where a plugin's errors go */
export interface PluginSentrySource {
    /** A built-in plugin type (falls back to the system DSN); else external (never does) */
    builtin: boolean;
    /** The DSN the plugin type's author declared (its manifest's `sentry_dsn`) */
    author_dsn?: string;
    /** The user's `plugins.<id>.sentry_dsn`. `null` or `''`: off */
    sentry_dsn?: string | null;
}

/**
 * Where a plugin's errors go: a DSN of its own, `'system'` (the system client) or `null` (not reported).
 * The user's `sentry_dsn` always wins; the author's DSN applies only with `enable_remote`. External plugins never
 * fall back to the system DSN.
 */
export function resolvePluginDsn(src: PluginSentrySource, cfg: SentryConfig | undefined): string | 'system' | null {
    const own = src.sentry_dsn !== undefined ? src.sentry_dsn : ((cfg?.enable_remote ?? true) ? src.author_dsn : undefined);
    if (own === null || own === '') return null;
    if (own) return own === resolveSystemDsn(cfg).dsn ? 'system' : own;
    return src.builtin ? 'system' : null;
}

function initSystemClient(dsn?: string, enabled = true) {
    Sentry.init({
        dsn,
        enabled,
        integrations: (defaults) => defaults.filter((i) => !OWN_HANDLER_INTEGRATIONS.has(i.name)),
    });
}

// Before the config is read only an explicit `SENTRY_DSN` applies (the default is applied by `configureSentry`, which honors opt-out)
initSystemClient();

/** Where an error is reported: `system` = TypeDaemon itself & plugins, `app` = user applications */
export type SentryTarget = 'app' | 'system';

export interface SentryConfig {
    /** DSN for errors from user applications. App errors are dropped when unset (they never go to `system_dsn`). */
    dsn?: string;
    /** DSN for system errors (TypeDaemon itself, built-in plugins). Unset: TypeDaemon's default; `null` or `''`: don't report system errors. */
    system_dsn?: string | null;
    /** Whether DSNs you didn't set apply: TypeDaemon's default `system_dsn` and plugin authors' DSNs. Default `true` */
    enable_remote?: boolean;
}

/** Standalone client (no global handlers/instrumentation): only ever used via captureExceptionWithSourceMaps */
function createStandaloneClient(dsn: string) {
    const client = new Sentry.NodeClient({
        dsn,
        integrations: [],
        transport: Sentry.makeNodeTransport,
        stackParser: Sentry.defaultStackParser,
    });
    client.init();
    return client;
}

let sentryConfig: SentryConfig | undefined;
let appClient: Sentry.NodeClient | undefined;

interface PluginRoute {
    source: PluginSentrySource;
    /** The plugin stopped: it has no client of its own any more, but stray errors still follow its policy */
    stopped?: boolean;
    /** Its own client when it has a DSN (see {@link resolvePluginDsn}) */
    route: Sentry.NodeClient | 'system' | null;
}

/**
 * Plugins by id. Entries outlive their plugin (`stopped`) so a stray error from a stopped external plugin is still
 * kept from the system DSN; an id with no entry (or no plugin) reports to the system client.
 */
const plugins = new Map<string, PluginRoute>();

/** (Re)resolves `entry`'s route for the current config, closing any client it had */
function reroute(entry: PluginRoute) {
    if (entry.route instanceof Sentry.NodeClient) void entry.route.close();
    const dsn = resolvePluginDsn(entry.source, sentryConfig);
    entry.route = dsn === null ? null : dsn === 'system' ? 'system' : entry.stopped ? null : createStandaloneClient(dsn);
}

/**
 * Routes plugin `id`'s errors (attributed by `current.plugin`) per `source`, replacing any earlier registration.
 * `update` re-routes (eg. on a config change); `dispose` closes the plugin's client.
 */
export function registerPluginSentry(id: string, source: PluginSentrySource) {
    const previous = plugins.get(id);
    if (previous) { previous.stopped = true; reroute(previous) }
    const entry: PluginRoute = { source, route: null };
    reroute(entry);
    plugins.set(id, entry);
    return {
        update(source: PluginSentrySource) {
            entry.source = source;
            reroute(entry);
        },
        dispose() {
            entry.stopped = true;
            reroute(entry);
        },
    };
}

export function configureSentry(cfg?: SentryConfig) {
    sentryConfig = cfg;
    void appClient?.close();
    appClient = cfg?.dsn ? createStandaloneClient(cfg.dsn) : undefined;

    const system = resolveSystemDsn(cfg);
    initSystemClient(system.dsn, system.enabled);

    plugins.forEach(reroute);
}

function captureWithClient(client: Sentry.NodeClient, exception: Error, context: any) {
    const scope = new Sentry.Scope();
    scope.setClient(client);
    scope.update(context);
    return client.captureException(exception, {}, scope);
}

/** Sentry only renders a useless "Object captured as exception with keys: ..." for non-Errors; give them a message */
export function normalizeException(exception: unknown): Error {
    if (exception instanceof Error) return exception;
    const o = exception as any;
    const detail = o && typeof o === 'object' ? (o.message ?? o.error?.message) : undefined;
    const err = new Error(typeof detail === 'string' ? detail : `Non-Error thrown: ${inspect(exception, { depth: 2 })}`);
    err.name = 'NonErrorException';
    (err as any).original = exception;
    return err;
}

/**
 * @param target Defaults to `app` inside an application's context, else `system`
 */
export function captureExceptionWithSourceMaps(exception: any, context?: Parameters<typeof Sentry.captureException>[1], target?: SentryTarget) {
    exception = normalizeException(exception);
    target ??= current.application ? 'app' : 'system';

    const enhancedContext: any = {
        ...context,
    };

    enhancedContext.tags ??= {};
    enhancedContext.tags.application ??= current.application?.id;
    enhancedContext.tags.plugin ??= current.plugin?.id;

    // Apply source maps to the error stack trace
    if (exception instanceof Error && exception.stack) {
        const mappedStack = mapStackTrace(exception);
        // Create a new error with the mapped stack trace
        const mappedError = new Error(exception.message);
        mappedError.name = exception.name;
        mappedError.stack = [exception.name + ': ' + exception.message, ...mappedStack.slice(0)].join('\n');
        // Copy any additional properties
        Object.setPrototypeOf(mappedError, Object.getPrototypeOf(exception));
        for (const key in exception) {
            if (key !== 'message' && key !== 'name' && key !== 'stack') {
                (mappedError as any)[key] = (exception as any)[key];
            }
        }
        exception = mappedError;
    }

    if (target === 'app') {
        // Third-party app errors are only ever reported to the user's own DSN
        return appClient ? captureWithClient(appClient, exception, enhancedContext) : undefined;
    }

    // Unregistered plugins (and TypeDaemon itself) report to the system client
    const entry = enhancedContext.tags.plugin ? plugins.get(enhancedContext.tags.plugin) : undefined;
    const route = entry ? entry.route : 'system';
    if (route === null) return undefined;
    if (route !== 'system') return captureWithClient(route, exception, enhancedContext);
    return Sentry.captureException(exception, enhancedContext);
}

export * from "@sentry/node";
