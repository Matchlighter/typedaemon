import { SUPERVISOR_HA_URL, supervisorToken } from '../supervisor';

type HaConnectionConfig = { url?: string, access_token?: string };

/** The config's URL and token, falling back to the Supervisor's when running as an add-on. Either may be missing. */
export function partialHaConnection(config: HaConnectionConfig, env: NodeJS.ProcessEnv = process.env) {
    let { url, access_token } = config;
    const supervisor = supervisorToken(env);
    if (supervisor) {
        url ||= SUPERVISOR_HA_URL;
        access_token ||= supervisor;
    }
    return { url, access_token };
}

/**
 * The URL and token to connect to Home Assistant with: the plugin config's, falling back to the Supervisor's when
 * running as an add-on (`SUPERVISOR_TOKEN` set). Throws a readable error when something is still missing.
 */
export function resolveHaConnection(config: HaConnectionConfig, env: NodeJS.ProcessEnv = process.env) {
    const { url, access_token } = partialHaConnection(config, env);
    const missing = [!url && "`url`", !access_token && "`access_token`"].filter(Boolean);
    if (missing.length) {
        throw new Error(`Set ${missing.join(" and ")} in the home_assistant plugin config (only optional when running as a Home Assistant add-on)`);
    }
    return { url, access_token };
}
