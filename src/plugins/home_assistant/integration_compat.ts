import type { LogLevel } from "../../hypervisor/logging";

/**
 * The websocket protocol of the TypeDaemon integration (`custom_components/typedaemon`) that this TypeDaemon speaks.
 *
 * The integration has its own release version and only needs updating when this protocol changes, not with every
 * TypeDaemon release. Bump this together with the integration's `PROTOCOL_VERSION` (const.py) when TypeDaemon starts
 * relying on a `typedaemon/*` command or field the integration didn't have before. The integration raises its
 * `MIN_PROTOCOL_VERSION` when it stops serving an older TypeDaemon.
 */
export const INTEGRATION_PROTOCOL = 1;

/** The integration's answer to `typedaemon/info` */
export interface IntegrationInfo {
    /** The protocol it speaks */
    protocol: number;
    /** The oldest TypeDaemon protocol it still serves */
    min_protocol: number;
    /** Its release (manifest.json), for display only */
    version?: string | null;
    /** Whether it's set up (a config entry is loaded) */
    loaded: boolean;
}

export type IntegrationStatus =
    /** HA doesn't know `typedaemon/info`: the integration isn't installed, wasn't set up since HA started, or predates this check */
    | { state: "absent" }
    | { state: "not_loaded"; info: IntegrationInfo }
    | { state: "compatible"; info: IntegrationInfo }
    /** The integration is older than this TypeDaemon needs: update the integration */
    | { state: "integration_outdated"; info: IntegrationInfo }
    /** The integration no longer serves this TypeDaemon: update TypeDaemon */
    | { state: "typedaemon_outdated"; info: IntegrationInfo }
    /** The check itself failed (eg the connection dropped meanwhile) */
    | { state: "unknown"; error: unknown };

/** How `info` fits this TypeDaemon's `protocol` */
export function integrationStatus(info: IntegrationInfo, protocol = INTEGRATION_PROTOCOL): IntegrationStatus {
    if (info.protocol < protocol) return { state: "integration_outdated", info };
    if (info.min_protocol > protocol) return { state: "typedaemon_outdated", info };
    if (!info.loaded) return { state: "not_loaded", info };
    return { state: "compatible", info };
}

/** Ask HA's TypeDaemon integration what it speaks. Never rejects */
export async function checkIntegration(request: (type: string, params: object) => Promise<unknown>): Promise<IntegrationStatus> {
    try {
        return integrationStatus(await request("typedaemon/info", {}) as IntegrationInfo);
    } catch (error: any) {
        if (error?.code === "unknown_command") return { state: "absent" };
        return { state: "unknown", error };
    }
}

const versionLabel = (info: IntegrationInfo) => info.version ? `v${info.version}, protocol ${info.protocol}` : `protocol ${info.protocol}`;

/** What to log about `status`. Only a mismatch is a warning: the integration is optional unless an app uses it */
export function describeIntegrationStatus(status: IntegrationStatus): { level: LogLevel; message: string } {
    switch (status.state) {
        case "compatible":
            return { level: "debug", message: `TypeDaemon integration ${versionLabel(status.info)}` };
        case "not_loaded":
            return { level: "debug", message: `TypeDaemon integration installed (${versionLabel(status.info)}) but not set up` };
        case "absent":
            return { level: "debug", message: "TypeDaemon integration not found, or older than its version check. It's only needed for ha.action, ha.webhook, camera streams and `entities: \"integration\"`" };
        case "integration_outdated":
            return { level: "warn", message: `The TypeDaemon integration in Home Assistant (${versionLabel(status.info)}) is older than this TypeDaemon needs (protocol ${INTEGRATION_PROTOCOL}): update it (custom_components/typedaemon) and restart Home Assistant` };
        case "typedaemon_outdated":
            return { level: "warn", message: `The TypeDaemon integration in Home Assistant (${versionLabel(status.info)}) no longer supports this TypeDaemon (protocol ${INTEGRATION_PROTOCOL}; it needs ${status.info.min_protocol} or later): update TypeDaemon` };
        case "unknown":
            return { level: "debug", message: `Couldn't check the TypeDaemon integration's version: ${(status.error as any)?.message ?? status.error}` };
    }
}

/** The plugin status row for `status`, if there's anything worth showing */
export function integrationStatusRow(status: IntegrationStatus | undefined): { label: string; value: string } | undefined {
    if (!status || status.state === "absent" || status.state === "unknown") return undefined;
    const version = status.info.version ? `v${status.info.version}` : `protocol ${status.info.protocol}`;
    const value = {
        compatible: version,
        not_loaded: `${version} · not set up`,
        integration_outdated: `${version} · update needed`,
        typedaemon_outdated: `${version} · needs a newer TypeDaemon`,
    }[status.state];
    return { label: "Integration", value };
}

/** Whether two statuses would log the same (so a reconnect doesn't repeat the message) */
export function sameIntegrationStatus(a: IntegrationStatus | undefined, b: IntegrationStatus) {
    if (!a || a.state !== b.state) return false;
    if (!("info" in a) || !("info" in b)) return true;
    return a.info.version === b.info.version && a.info.protocol === b.info.protocol && a.info.min_protocol === b.info.min_protocol;
}
