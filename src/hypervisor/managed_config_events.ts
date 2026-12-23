
import deepEqual from "deep-eql";

import { changedPaths } from "../common/changed_paths";
import { BaseInstance, BaseInstanceClient, BaseInstanceConfig } from "./managed_apps";

export interface CCHBaseInstanceClient<C> extends BaseInstanceClient<BaseInstance<C>> {
    configuration_updated(ncfg: C, ocfg: C);
}

export interface CCHPrehandlerContext<C> {
    handle<K extends keyof C>(key: K, handler?: (ncfg: C[K], ocfg: C[K]) => void)
    invoke_client_handler(ncfg, ocfg): void;
    unhandled(): any;
    ocfg: C;
    ncfg: C;
}

export class RequireRestart extends Error { }
export class FallbackRequireRestart extends RequireRestart { }

/**
 * Handler for changes to an instance's config entry. `watch` itself always applies at once, without a restart; other
 * changes are only acted on while `watch.config` is on. Register it whatever `watch.config` is, so it can be turned on.
 */
export function configChangeHandler<C extends BaseInstanceConfig>(instance: BaseInstance<C, CCHBaseInstanceClient<C>>, prehandle: (context: CCHPrehandlerContext<C>) => void, transform_for_client?: (any) => any) {
    return async (ncfg: C, ocfg: C) => {
        if (instance.state == 'stopping' || instance.state == 'stopped') return;
        // Entry removed: the namespace's sync stops the instance (config watchers run in no set order)
        if (ncfg === undefined) return;

        instance.applyWatchConfig(ncfg.watch);
        if (!ncfg.watch?.config) return;
        if (deepEqual({ ...ocfg, watch: undefined }, { ...ncfg, watch: undefined })) return;

        // A dead or still-starting instance has not applied (and cannot be told about) this config; only a fresh start can.
        // Watchers only fire on an actual change, so an unchanged config does not restart it.
        if (instance.state != 'started') {
            instance.logMessage("debug", `Configuration updated while ${instance.state}, restarting`);
            await instance.namespace.reinitializeInstance(instance, 'config_change', changedPaths(ocfg, ncfg));
            return;
        }

        instance.logMessage("debug", `Configuration updated, processing changes`);

        const unhandled_ncfg = { ...ncfg }, unhandled_ocfg = { ...ocfg }

        const prehandleContext: CCHPrehandlerContext<C> = {
            ncfg, ocfg,
            handle(key, handler?) {
                delete unhandled_ncfg[key];
                delete unhandled_ocfg[key];
                if (handler && !deepEqual(ncfg[key], ocfg[key])) {
                    return handler?.(ncfg[key], ocfg[key]);
                }
            },
            unhandled() {
                return [unhandled_ncfg, unhandled_ocfg];
            },
            async invoke_client_handler(ncfg2 = ncfg, ocfg2 = ocfg) {
                if (deepEqual(ncfg2, ocfg2)) return;

                try {
                    if (!instance.instance) throw new RequireRestart();
                    if (!instance.instance.configuration_updated) throw new RequireRestart();
                    await instance.invoke(() => instance.instance.configuration_updated(ncfg2, ocfg2));
                } catch (ex) {
                    if (ex instanceof RequireRestart) {
                        instance.logMessage("debug", `App determined that changes require a restart, restarting`);
                    } else {
                        instance.logMessage("error", `Error occurred while updating configuration:`, ex);
                    }
                    throw ex;
                }
            }
        }

        try {
            await prehandle(prehandleContext);
        } catch (ex) {
            if (ex instanceof RequireRestart) {
                await instance.namespace.reinitializeInstance(instance, 'config_change', changedPaths(ocfg, ncfg));
                return;
            } else {
                throw ex;
            }
        }
    }
}
