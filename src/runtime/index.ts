
import { HyperWrapper } from "../hypervisor/managed_apps";
import { NoSuchPluginError, Plugin, PluginNotStartedError, get_plugin as _get_plugin } from "../plugins/base";
import { ApplicationReference } from "./application";

export { Application } from './application';
export type { ApplicationReference, AppProxy } from './application';

export { app_current as current } from './app_current';
export * as lifecycle from "./lifescycle";
export { persistence } from './persistence';
export { resumable } from './resumable';
export * as schedule from './schedule';
export { parseTimeOfDay, nowIsBetween } from './schedule';
export { sleep, sleep_until } from "./sleep";
export { script } from "./script";
export { when } from "./when";
export type { WhenOptions, RepeatConfig, ResumeConfig, WhenDecorator } from "./when";
export type { WaitOptions } from "./wait";
export type { SleeperPromise } from "./sleep";
export type { ScriptOptions } from "./script/store";
export type { ResumablePromise, ICancellablePromise, CancellableResumablePromise, PromiseCancelled } from "./resumable/resumable_promise";
export type { CrosscallConfig, CrossqueryConfig } from "../hypervisor/cross_call";
export type { PersistentEntryOptions } from "../hypervisor/persistent_storage";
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
 * The API of the plugin with this id (its key in `plugins`), typed as `P`.
 * Throws if there is no such plugin, or it hasn't started.
 */
export const get_plugin = <P>(identifier: string): P => {
    const pl = _get_plugin<Plugin>(identifier);
    if (!pl) throw new NoSuchPluginError(identifier);
    if (pl[HyperWrapper].state != "started") throw new PluginNotStartedError(identifier);
    return pl.getAPI();
}

/** Like {@link get_plugin}, but returns `null` if there is no plugin with that id. Doesn't check that it has started */
get_plugin.or_null = <P>(identifier: string): P | null => {
    return _get_plugin<Plugin>(identifier)?.getAPI() ?? null;
}
