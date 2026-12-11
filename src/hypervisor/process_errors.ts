import { inspect } from "util";

import { isHaConnectionLost } from "../plugins/home_assistant/errors";
import type { LogLevel } from "./logging";

export type ProcessErrorKind = "uncaughtException" | "unhandledRejection";

/** Anything that can log (an instance, or the hypervisor) */
export interface ProcessErrorLog {
    logMessage(level: LogLevel, ...rest: any[]): void;
}

export interface ProcessErrorTargets {
    /** Best-effort culprit (`current.application` at event time). It may not be the app that created the failing promise */
    app?: (ProcessErrorLog & { id?: string, state?: string }) | null;
    /** Where to log when no app can be blamed */
    system: ProcessErrorLog;
}

/** Make a non-Error reason (e.g. HA ws `{type:'result', error:{code, message}}`) readable */
export function describeReason(reason: unknown): string {
    if (typeof reason === 'string') return reason;
    const o = reason as any;
    if (o && typeof o === 'object') {
        const e = o.error && typeof o.error === 'object' ? o.error : o;
        if (typeof e.message === 'string') {
            return e.code !== undefined ? `${e.message} (code: ${e.code})` : e.message;
        }
    }
    return inspect(reason, { depth: 2 });
}

/**
 * Log an otherwise-unhandled error/rejection. Routed to the culprit app's logger when one is known (so it shows in the
 * app's log and the dashboard), else to the system logger. Attribution is best-effort only.
 */
export function reportProcessError(kind: ProcessErrorKind, reason: unknown, { app, system }: ProcessErrorTargets) {
    if (kind === 'unhandledRejection' && isHaConnectionLost(reason)) {
        // A request was in flight when the HA socket dropped; the plugin reconnects on its own
        system.logMessage("warn", "Unhandled rejection: Home Assistant connection lost");
        return;
    }

    const what = kind === 'uncaughtException' ? "Uncaught error" : "Unhandled rejection";
    const payload = reason instanceof Error ? reason : describeReason(reason);

    if (app) {
        if (kind === 'unhandledRejection' && (app.state == "dead" || app.state == "stopped")) {
            // Downgrade level of the error if it came in after death.
            // TODO Investigate such cases
            app.logMessage("debug", `${what} in ${app.state} application:`, payload);
        } else {
            app.logMessage("error", `${what} in application (best-effort attribution):`, payload);
        }
    } else {
        system.logMessage("error", `${what} in TypeDaemon:`, payload);
    }
}
