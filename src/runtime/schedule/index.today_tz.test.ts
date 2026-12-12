import { nowIsBetween, parseTimeOfDay } from "./index";

// Home Assistant and TypeDaemon disagree on the timezone: "today" must follow the timezone the time is read in
vi.mock("../../hypervisor/current", () => ({
  current: {
    hypervisor: { currentConfig: { location: { timezone: "America/Los_Angeles", latitude: 34, longitude: -118 } } },
  },
}));

vi.mock("../../hypervisor/logging", () => ({ logPluginClientMessage: vi.fn() }));

vi.mock("../../plugins/base", () => ({
  bind_callback_env: vi.fn((cb) => cb),
  get_plugin: vi.fn(() => ({ ha_config: { time_zone: "Asia/Tokyo", latitude: 35, longitude: 139, elevation: 0 } })),
}));

describe("parseTimeOfDay: today's timezone", () => {
  // 2025-11-18 19:00 in Tokyo, 02:00 in Los Angeles
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2025-11-18T10:00:00Z")); });
  afterEach(() => { vi.useRealTimers(); });

  it("defaults to Home Assistant's timezone for both the time and the day", () => {
    expect(parseTimeOfDay("08:00").toISOString()).toBe("2025-11-17T23:00:00.000Z");
  });

  it("uses a timezone written in the string for the day too", () => {
    expect(parseTimeOfDay("08:00 America/Denver").toISOString()).toBe("2025-11-18T15:00:00.000Z");
  });

  it("uses an offset written in the string for the day too", () => {
    expect(parseTimeOfDay("08:00 -08:00").toISOString()).toBe("2025-11-18T16:00:00.000Z");
  });

  it("uses timezone: 'td' for the day too", () => {
    expect(parseTimeOfDay("08:00", { timezone: "td" }).toISOString()).toBe("2025-11-18T16:00:00.000Z");
  });

  it("nowIsBetween agrees", () => {
    expect(nowIsBetween("18:00", "20:00")).toBe(true);
    expect(nowIsBetween("01:00", "03:00", { timezone: "td" })).toBe(true);
  });
});
