
import { current } from "../hypervisor/current";
import { callback_or_decorator2 } from "../plugins/util";

/**
 * Run `func` once the app has finished initializing and is considered fully started.
 *
 * Use as a method decorator (`@lifecycle.on_started`) or call it with a function. Must be registered while the app
 * is starting (in the constructor, `initialize()` or a decorator); throws otherwise.
 */
export const on_started = callback_or_decorator2((func: () => void) => {
    const instance = current.application;

    if (instance.state != "starting") {
        throw new Error("Can only register on_start hooks while the application is starting")
    }

    instance.addLifeCycleHook("started", func);
}, [])

/**
 * Run `func` when the app stops. Hooks run in reverse order of registration.
 *
 * Use as a method decorator (`@lifecycle.on_shutdown`) or call it with a function.
 */
export const on_shutdown = callback_or_decorator2((func: () => void) => {
    const instance = current.instance;
    instance.cleanups.append(() => {
        return instance.invoke(func);
    })
}, [])
