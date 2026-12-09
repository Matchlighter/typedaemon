
import { current } from "../hypervisor/current";

/** The app that is running the calling code */
export const app_current = {
    /** That app's `config`. Same as `this.config` in an `Application` */
    get config() {
        return current.application?.app_config;
    },
    /**
     * DO NOT USE! Provides a handle to the internal ApplicationInstance object.
     * @internal
     */
    get _internal_application_instance() {
        return current.application;
    },
}
