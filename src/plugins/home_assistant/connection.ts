/** Where the Supervisor proxies Home Assistant's API for add-ons */
export const SUPERVISOR_HA_URL = "http://supervisor/core";

/**
 * The URL and token to connect to Home Assistant with: the plugin config's, falling back to the Supervisor's when
 * running as an add-on (`SUPERVISOR_TOKEN` set). Throws a readable error when something is still missing.
 */
export function resolveHaConnection(config: { url?: string, access_token?: string }, env: NodeJS.ProcessEnv = process.env) {
    let { url, access_token } = config;
    if ('SUPERVISOR_TOKEN' in env) {
        url ||= SUPERVISOR_HA_URL;
        access_token ||= env['SUPERVISOR_TOKEN'];
    }
    const missing = [!url && "`url`", !access_token && "`access_token`"].filter(Boolean);
    if (missing.length) {
        throw new Error(`Set ${missing.join(" and ")} in the home_assistant plugin config (only optional when running as a Home Assistant add-on)`);
    }
    return { url, access_token };
}
