import { _parseTDFormatInternal, nowIsBetween, parseTimeOfDay } from "./index";

// Home Assistant and TypeDaemon disagree on the timezone: "today" must follow the timezone the time is read in
const tdcfg = vi.hoisted(() => ({ location: {} as Record<string, any> }));
vi.mock("../../hypervisor/current", () => ({ current: { hypervisor: { currentConfig: tdcfg } } }));

vi.mock("../../hypervisor/logging", () => ({ logPluginClientMessage: vi.fn() }));

vi.mock("../../plugins/base", () => ({
  bind_callback_env: vi.fn((cb) => cb),
  get_plugin: vi.fn(() => ({ ha_config: { time_zone: "Asia/Tokyo", latitude: 35, longitude: 139, elevation: 0 } })),
}));

// 2025-11-18 19:00 in Tokyo, 02:00 in Los Angeles
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2025-11-18T10:00:00Z"));
  tdcfg.location = { timezone: "America/Los_Angeles", latitude: 34, longitude: -118 };
});
afterEach(() => { vi.useRealTimers(); });

describe("default source: TypeDaemon config, then Home Assistant", () => {
  it("prefers location.timezone when set", () => {
    expect(parseTimeOfDay("08:00").toISOString()).toBe("2025-11-18T16:00:00.000Z");
  });

  it("uses Home Assistant's timezone when location.timezone is unset", () => {
    tdcfg.location = {};
    expect(parseTimeOfDay("08:00").toISOString()).toBe("2025-11-17T23:00:00.000Z");
  });

  it("a passed timezone beats location.timezone", () => {
    expect(parseTimeOfDay("08:00", { timezone: "ha:default" }).toISOString()).toBe("2025-11-17T23:00:00.000Z");
  });

  it("prefers location latitude/longitude for the sun when set", () => {
    // Sunset at 34N: ~17:00 local either way; the Tokyo location would put it at ~07:30Z
    expect(_parseTDFormatInternal("sunset").nextAfter(Date.now()).toISOString().slice(0, 13)).toBe("2025-11-19T00");
  });

  it("uses Home Assistant's location for the sun when location is unset", () => {
    tdcfg.location = {};
    expect(_parseTDFormatInternal("sunset").nextAfter(Date.now()).tz("Asia/Tokyo").format("YYYY-MM-DD HH")).toBe("2025-11-19 16");
  });
});

describe("parseTimeOfDay: today's timezone", () => {
  it("uses Home Assistant's timezone for both the time and the day", () => {
    tdcfg.location = {};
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
    expect(nowIsBetween("18:00", "20:00", { timezone: "ha:default" })).toBe(true);
    expect(nowIsBetween("01:00", "03:00", { timezone: "td" })).toBe(true);
  });
});
