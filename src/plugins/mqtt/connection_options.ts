import type { MQTTPluginConfig } from './plugin';

/** Connection fields as provided by the Supervisor's mqtt service */
export interface SupervisorMqttService { host?: string; port?: number; username?: string; password?: string }

/**
 * Map plugin config (falling back to the Supervisor service) to mqtt.js connect options.
 * Unset keys are omitted so they never override parts of `config.url`.
 */
export function mqttConnectionOptions(cfg: MQTTPluginConfig, service?: SupervisorMqttService) {
    const opts = {
        host: cfg.host || service?.host,
        port: cfg.port ?? service?.port,
        username: cfg.username || service?.username,
        password: cfg.password || service?.password,
    };
    return Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined)) as typeof opts;
}
