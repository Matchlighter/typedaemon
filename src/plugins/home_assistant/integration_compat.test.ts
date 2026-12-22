import { checkIntegration, describeIntegrationStatus, integrationStatus, integrationStatusRow, sameIntegrationStatus, type IntegrationInfo } from "./integration_compat";

const info = (over: Partial<IntegrationInfo> = {}): IntegrationInfo => ({ protocol: 2, min_protocol: 1, version: "0.8.0", loaded: true, ...over });

describe("integrationStatus", () => {
    it("is compatible when this protocol lies within what the integration serves, whatever its release", () => {
        expect(integrationStatus(info(), 1).state).toBe("compatible");
        expect(integrationStatus(info(), 2).state).toBe("compatible");
        expect(integrationStatus(info({ version: "0.1.0" }), 2).state).toBe("compatible");
    });

    it("asks to update the integration when it speaks an older protocol", () => {
        expect(integrationStatus(info(), 3).state).toBe("integration_outdated");
    });

    it("asks to update TypeDaemon when the integration dropped this protocol", () => {
        expect(integrationStatus(info({ protocol: 3, min_protocol: 3 }), 2).state).toBe("typedaemon_outdated");
    });

    it("reports an installed integration that isn't set up", () => {
        expect(integrationStatus(info({ loaded: false }), 2).state).toBe("not_loaded");
    });
});

describe("checkIntegration", () => {
    it("asks typedaemon/info", async () => {
        const request = vi.fn().mockResolvedValue(info({ protocol: 1 }));
        expect(await checkIntegration(request)).toEqual({ state: "compatible", info: info({ protocol: 1 }) });
        expect(request).toHaveBeenCalledWith("typedaemon/info", {});
    });

    it("treats an unknown command as no integration (or one older than the check)", async () => {
        expect(await checkIntegration(vi.fn().mockRejectedValue({ code: "unknown_command", message: "Unknown command." }))).toEqual({ state: "absent" });
    });

    it("never rejects", async () => {
        const error = new Error("Connection lost");
        expect(await checkIntegration(vi.fn().mockRejectedValue(error))).toEqual({ state: "unknown", error });
    });
});

describe("describeIntegrationStatus", () => {
    it("warns only on a mismatch", () => {
        expect(describeIntegrationStatus({ state: "absent" }).level).toBe("debug");
        expect(describeIntegrationStatus({ state: "compatible", info: info() }).level).toBe("debug");
        expect(describeIntegrationStatus({ state: "integration_outdated", info: info() })).toMatchObject({ level: "warn", message: expect.stringContaining("update it") });
        expect(describeIntegrationStatus({ state: "typedaemon_outdated", info: info() })).toMatchObject({ level: "warn", message: expect.stringContaining("update TypeDaemon") });
    });
});

describe("integrationStatusRow", () => {
    it("shows the integration's own version", () => {
        expect(integrationStatusRow({ state: "compatible", info: info() })).toEqual({ label: "Integration", value: "v0.8.0" });
        expect(integrationStatusRow({ state: "integration_outdated", info: info() })?.value).toBe("v0.8.0 · update needed");
        expect(integrationStatusRow({ state: "absent" })).toBeUndefined();
        expect(integrationStatusRow(undefined)).toBeUndefined();
    });
});

describe("sameIntegrationStatus", () => {
    it("compares the state and what the integration reported", () => {
        expect(sameIntegrationStatus({ state: "absent" }, { state: "absent" })).toBe(true);
        expect(sameIntegrationStatus({ state: "compatible", info: info() }, { state: "compatible", info: info() })).toBe(true);
        expect(sameIntegrationStatus({ state: "compatible", info: info() }, { state: "compatible", info: info({ version: "0.9.0" }) })).toBe(false);
        expect(sameIntegrationStatus(undefined, { state: "absent" })).toBe(false);
    });
});
