
import { ConditionalKeys } from "type-fest";
import { ApplicationInstance } from "../hypervisor/application_instance";
import { CrosscallConfig, CrossqueryConfig } from "../hypervisor/cross_call";
import { current } from "../hypervisor/current";
import { Hypervisor } from "../hypervisor/hypervisor";
import { BaseInstanceClient, HyperWrapper } from "../hypervisor/managed_apps";
import { FallbackRequireRestart } from "../hypervisor/managed_config_events";

/**
 * Optional base class for apps. `C` is the type of the app's `config`.
 *
 * Lifecycle: `initialize()` runs at start (it may be async), `shutdown()` at stop.
 */
export class Application<C = any> extends BaseInstanceClient<ApplicationInstance> {
    /**
     * Called when the app's `config` entry changes while it runs. Override it to apply the change in place;
     * throw (or don't override it) to have the app restarted instead.
     */
    configuration_updated(new_config: C, old_config: C) {
        // Throw if this method isn't overridden, but don't throw if it's called via super
        if (this.configuration_updated == Application.prototype.configuration_updated) {
            throw new FallbackRequireRestart();
        }
    }

    /** The app's `config` from its entry in the TypeDaemon config */
    get config(): C {
        return this[HyperWrapper].app_config;
    }
}

type AnyFunction = (...args: any[]) => any;
type AsFunc<F> = F extends AnyFunction ? F : never;

type ReturnPromise<T extends AnyFunction> = (...args: Parameters<T>) => Promise<ReturnType<T>>;
type AppProxyValue<T> = T extends AnyFunction ? ReturnPromise<T> : T;

/** Every method of `T` returns a Promise of its result; properties are read through `readProperty` */
export type AppProxy<T> = {
    readonly [K in keyof T]: AppProxyValue<T>;
}

/**
 * A handle to another app, from {@link get_app}. `A` is that app's class.
 * The target is looked up on each use, so it may be stopped, restarted or not yet started.
 */
export class ApplicationReference<A> {
    /** @param uuid The target app's id (its key in `apps`) */
    constructor(readonly uuid: string) {
        this._hv = current.hypervisor;
    }

    private _hv: Hypervisor;

    private get _current() {
        return this._hv.getApplication(this.uuid);
    }

    /**
     * Call a method on the app. If the app isn't running, the call is saved and made when it starts
     * (see {@link CrosscallConfig.pending_timeout}). Inside a `@resumable` method, awaiting the result survives restarts.
     */
    callMethod<M extends ConditionalKeys<A, (...args: any[]) => any>>(method: M, parameters: Parameters<AsFunc<A[M]>>, options?: CrosscallConfig): PromiseLike<ReturnType<AsFunc<A[M]>>> {
        return this._hv.crossCallStore.makeCrossAppCall(current.application, this.uuid, method as string, parameters, options);
    }

    /**
     * Read a property of the app. Inside a MobX derivation (eg `@computed`, `when()`), it is observed: it updates when
     * the property changes and when the app starts or stops.
     */
    readProperty<P extends keyof A>(property: P, options?: CrossqueryConfig): A[P] {
        return this._hv.crossCallStore.crossQueryProperty(current.application, this.uuid, property as string, options);
    }

    private _proxy;

    /** The app as an object: `ref.proxy.someMethod(...)` is `callMethod`, `ref.proxy.someProp` is `readProperty` with `fallback: "throw"` */
    get proxy(): AppProxy<A> {
        this._proxy ??= this._makeProxy();
        return this._proxy;
    }

    /** @internal */
    protected _makeProxy() {
        const self = this;

        const assertPresent = (app: ApplicationInstance) => {
            if (!app) throw new Error(`No application ${this.uuid}!`);
        }

        return new Proxy({}, {
            get(target, p, receiver) {
                const source = current.application;
                const dest = self._current;

                assertPresent(dest);

                const constr = dest.constructor;
                if (typeof constr.prototype[p] == "function") {
                    return (...args) => self.callMethod(p as any, args as any, {

                    });
                }

                return self.readProperty(p as any, {
                    fallback: "throw",
                })
            },
        }) as any
    }
}
