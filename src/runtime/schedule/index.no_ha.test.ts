import { _parseTDFormatInternal, parseTimeOfDay } from "./index";

// TypeDaemon configured with a location, but no home_assistant plugin
jest.mock("../../hypervisor/current", () => ({
    current: {
        hypervisor: {
            currentConfig: {
                location: { timezone: "America/New_York", latitude: 40.7128, longitude: -74.006, elevation: 10 },
            },
        },
        application: { cleanups: { unorderedGroup: jest.fn(() => ({ addExposed: jest.fn() })) } },
    },
}));

jest.mock("../../hypervisor/logging", () => ({
    logPluginClientMessage: jest.fn(),
}));

jest.mock("../../plugins/base", () => ({
    bind_callback_env: jest.fn((cb) => cb),
    get_plugin: jest.fn(() => undefined),
}));

describe("without a home_assistant plugin, the default `ha:default` falls back to the TypeDaemon location", () => {
    beforeEach(() => {
        jest.useFakeTimers();
        jest.setSystemTime(new Date("2025-11-18T10:00:00Z"));
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it("uses location.timezone for a time of day", () => {
        const next = _parseTDFormatInternal("7:00 PM").nextAfter(Date.now());
        expect(next.toISOString()).toBe("2025-11-19T00:00:00.000Z");
        expect(parseTimeOfDay("7:00 AM").toISOString()).toBe("2025-11-18T12:00:00.000Z");
    });

    it("uses location latitude/longitude for sun-relative times", () => {
        const next = _parseTDFormatInternal("sunset").nextAfter(Date.now());
        // Sunset in New York on 2025-11-18 is about 16:35 local (21:35Z)
        expect(next.tz("America/New_York").format("YYYY-MM-DD HH")).toBe("2025-11-18 16");
    });
});
