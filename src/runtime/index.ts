
import { HyperWrapper } from "../hypervisor/managed_apps";
import { NoSuchPluginError, Plugin, PluginNotStartedError, get_plugin as _get_plugin } from "../plugins/base";
import type { PluginApiOf, PluginIdApi, PluginIdWithApi, PluginTypeWithApi } from "../hypervisor/config_plugin";
import { ApplicationReference } from "./application";

export { Application } from './application';
export type { ApplicationReference } from './application';

export { app_current as current } from './app_current';
export * as lifecycle from "./lifescycle";
export { persistence } from './persistence';
export { resumable } from './resumable';
export * as schedule from './schedule';
export { parseTimeOfDay, nextOccurrence, previousOccurrence, nowIsBetween } from './schedule';
export type { TimeBound, Instant } from './schedule';
export { sleep, sleep_until } from "./sleep";
export { script } from "./script";
export { when } from "./when";
export { wait } from "./wait";
export type { Duration } from "../common/duration";

/**
 * A handle to another app, by its id (its key in `apps`). `A` is that app's class, for typing: `get_app<OtherApp>("other")`.
 * The app doesn't have to be running yet.
 */
export const get_app = <A = any>(identifier: string) => {
    return new ApplicationReference<A>(identifier);
}

/**
 * The API of the plugin with this id (its key in `plugins`).
 * Throws if there is no such plugin (or it isn't of `type`), or it hasn't started.
 *
 * Plugins configured with a `type` are typed by id from the generated `gen.plugins.d.ts`: `get_plugin("garage_mqtt")`.
 * Otherwise pass the plugin's `type` to get its API type from `PluginRegistry`: `get_plugin("garage_mqtt", "mqtt")`,
 * or type it explicitly: `get_plugin<MqttApi>("garage_mqtt")`.
 */
export function get_plugin<I extends PluginIdWithApi>(identifier: I): PluginIdApi<I>;
export function get_plugin<K extends PluginTypeWithApi>(identifier: string, type: K): PluginApiOf<K>;
export function get_plugin<P>(identifier: string): P;
export function get_plugin(identifier: string, type?: string): any {
    const pl = _get_plugin<Plugin>(identifier);
    if (!pl) throw new NoSuchPluginError(identifier);
    if (type != null && pl.config?.type !== type) {
        const actual = pl.config?.type;
        throw new Error(actual == null
            ? `Plugin '${identifier}' has no \`type\` (it is loaded from \`source\` alone), so it can't be '${type}'. Add \`type: ${JSON.stringify(type)}\` to its config entry`
            : `Plugin '${identifier}' is of type '${actual}', not '${type}'`);
    }
    if (pl[HyperWrapper].state != "started") throw new PluginNotStartedError(identifier);
    return pl.getAPI();
}

/** Like {@link get_plugin}, but returns `null` if there is no plugin with that id. Doesn't check that it has started */
get_plugin.or_null = <P>(identifier: string): P | null => {
    return _get_plugin<Plugin>(identifier)?.getAPI() ?? null;
}
