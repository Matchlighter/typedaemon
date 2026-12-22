import type { Hypervisor } from "../hypervisor/hypervisor";
import type { SystemFacts, SystemSource } from "./system_topic";
import { onAppLifecycle } from "./follow_app";
import { hypervisorHaBaseUrl } from "./hypervisor_ha_base_url";
import { observePluginConnections } from "./hypervisor_plugins_source";
import { redactConfig } from "./redact_config";

/** What the dashboard needs from the hypervisor (public API only) */
export type SystemHost = Pick<Hypervisor, 'state' | 'configFile' | 'working_directory' | 'currentConfig' | 'listApplications' | 'listPlugins' | 'on' | 'off'>;

export function hypervisorSystemSource(host: SystemHost): SystemSource {
    return {
        get(): SystemFacts {
            const location = host.currentConfig.location;
            const snap: SystemFacts = { state: host.state };
            if (host.configFile) snap.configPath = host.configFile;
            const { plugins, apps, ...rest } = host.currentConfig;
            snap.resolvedConfig = redactConfig({ ...rest, plugins: Object.keys(plugins ?? {}), apps: Object.keys(apps ?? {}) }) as Record<string, unknown>;
            if (location) snap.location = { ...location };
            const haBaseUrl = hypervisorHaBaseUrl(host);
            if (haBaseUrl) snap.haBaseUrl = haBaseUrl;
            return snap;
        },

        onChange(cb) {
            const offLifecycle = onAppLifecycle(host, undefined, cb);
            // The HA plugin learns its base URL once connected
            const offPlugins = observePluginConnections(host, cb);
            return () => {
                offPlugins();
                offLifecycle();
            };
        },
    };
}
