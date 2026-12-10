import axios from "axios";

/** Where the Supervisor proxies Home Assistant's API for add-ons */
export const SUPERVISOR_HA_URL = "http://supervisor/core";

/** The Supervisor token when running as a Home Assistant add-on. An empty token counts as absent. */
export function supervisorToken(env: NodeJS.ProcessEnv = process.env): string | undefined {
    return env['SUPERVISOR_TOKEN'] || undefined;
}

const token = supervisorToken();

/** Supervisor API client; only present when running as a Home Assistant add-on (`SUPERVISOR_TOKEN` injected) */
export const SUPERVISOR_API = token ? axios.create({
    baseURL: "http://supervisor",
    headers: {
        "Authorization": `Bearer ${token}`,
    },
}) : null;
