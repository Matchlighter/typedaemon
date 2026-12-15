import moment from "moment-timezone";
import { autorun, computed } from "mobx";
import { nowIsBetween } from "./index";

// Mock the current module to avoid dependencies on hypervisor
vi.mock("../../hypervisor/current", () => ({
  current: {
    hypervisor: {
      currentConfig: {
        location: {
          timezone: "America/New_York",
          latitude: 40.7128,
          longitude: -74.0060,
          elevation: 10,
        },
      },
    },
    application: {
      cleanups: {
        unorderedGroup: vi.fn(() => ({
          addExposed: vi.fn(),
        })),
      },
    },
  },
}));

vi.mock("../../hypervisor/logging", () => ({
  logPluginClientMessage: vi.fn(),
}));

vi.mock("../../plugins/base", () => ({
  bind_callback_env: vi.fn((cb) => cb),
  get_plugin: vi.fn(() => ({
    ha_config: {
      time_zone: "America/New_York",
      latitude: 40.7128,
      longitude: -74.0060,
      elevation: 10,
    },
  })),
}));

describe("nowIsBetween", () => {
  const tz = "America/New_York";
  // 10:00Z == 05:00 EST
  const at = (iso: string) => vi.setSystemTime(new Date(iso));

  beforeEach(() => {
    vi.useFakeTimers();
    at("2025-11-18T10:00:00Z");
  });
  afterEach(() => vi.useRealTimers());

  it("true inside a same-day range", () => {
    expect(nowIsBetween("04:00", "06:00", { timezone: tz })).toBe(true);
  });

  it("false outside a same-day range", () => {
    expect(nowIsBetween("06:00", "08:00", { timezone: tz })).toBe(false);
  });

  it("start inclusive, end exclusive", () => {
    expect(nowIsBetween("05:00", "06:00", { timezone: tz })).toBe(true);
    expect(nowIsBetween("04:00", "05:00", { timezone: tz })).toBe(false);
  });

  it("supports 12-hour times", () => {
    expect(nowIsBetween("4:00 AM", "6:00 AM", { timezone: tz })).toBe(true);
  });

  it("wraps past midnight (late side)", () => {
    at("2025-11-19T03:30:00Z"); // 22:30 EST
    expect(nowIsBetween("22:00", "06:00", { timezone: tz })).toBe(true);
  });

  it("wraps past midnight (early side)", () => {
    expect(nowIsBetween("22:00", "06:00", { timezone: tz })).toBe(true); // 05:00
  });

  it("wrapped range false in the gap", () => {
    at("2025-11-18T17:00:00Z"); // 12:00 EST
    expect(nowIsBetween("22:00", "06:00", { timezone: tz })).toBe(false);
  });

  it("honors timezone", () => {
    expect(nowIsBetween("04:00", "06:00", { timezone: "UTC" })).toBe(false); // 10:00 UTC
    expect(nowIsBetween("09:00", "11:00", { timezone: "UTC" })).toBe(true);
  });

  it("supports sun-relative bounds", () => {
    // NYC Nov: sunrise ~06:50 EST, sunset ~16:45 EST
    at("2025-11-18T17:00:00Z"); // 12:00 EST
    expect(nowIsBetween("sunrise", "sunset", { timezone: tz })).toBe(true);
    at("2025-11-19T03:00:00Z"); // 22:00 EST
    expect(nowIsBetween("sunrise", "sunset", { timezone: tz })).toBe(false);
    expect(nowIsBetween("sunset", "sunrise", { timezone: tz })).toBe(true);
  });

  it("uses today's bounds late in the day", () => {
    at("2025-11-19T04:30:00Z"); // 23:30 EST
    expect(nowIsBetween("04:00", "06:00", { timezone: tz })).toBe(false);
    expect(nowIsBetween("23:00", "23:45", { timezone: tz })).toBe(true);
    expect(nowIsBetween("sunset", "sunrise", { timezone: tz })).toBe(true);
    expect(nowIsBetween("sunrise", "sunset", { timezone: tz })).toBe(false);
  });

  it("uses today's bounds just after midnight", () => {
    at("2025-11-18T05:10:00Z"); // 00:10 EST
    expect(nowIsBetween("00:00", "01:00", { timezone: tz })).toBe(true);
    expect(nowIsBetween("00:30", "01:00", { timezone: tz })).toBe(false);
    expect(nowIsBetween("sunset", "sunrise", { timezone: tz })).toBe(true);
  });

  it("treats a midnight bound as today's midnight", () => {
    at("2025-11-18T05:00:00Z"); // 00:00 EST exactly
    expect(nowIsBetween("00:00", "01:00", { timezone: tz })).toBe(true);
    at("2025-11-18T17:00:00Z"); // 12:00 EST
    expect(nowIsBetween("00:00", "13:00", { timezone: tz })).toBe(true);
    expect(nowIsBetween("13:00", "00:00", { timezone: tz })).toBe(false);
  });

  it("respects weekdays, including a range that wraps into the next day", () => {
    at("2025-11-18T17:00:00Z"); // Tue 12:00 EST
    expect(nowIsBetween("MON 9:00 AM", "MON 5:00 PM", { timezone: tz })).toBe(false);
    expect(nowIsBetween("TUE 9:00 AM", "TUE 5:00 PM", { timezone: tz })).toBe(true);
    at("2025-11-22T06:00:00Z"); // Sat 01:00 EST
    expect(nowIsBetween("FRI 10:00 PM", "SAT 2:00 AM", { timezone: tz })).toBe(true);
    at("2025-11-23T06:00:00Z"); // Sun 01:00 EST
    expect(nowIsBetween("FRI 10:00 PM", "SAT 2:00 AM", { timezone: tz })).toBe(false);
  });

  it("finds yesterday's event when an offset pushes it past midnight", () => {
    // sunset ~16:45 EST, so sunset+8:00 ~00:45 the next day
    at("2025-11-19T05:30:00Z"); // 00:30 EST
    expect(nowIsBetween("sunset", "sunset+8:00", { timezone: tz })).toBe(true);
    at("2025-11-19T06:00:00Z"); // 01:00 EST
    expect(nowIsBetween("sunset", "sunset+8:00", { timezone: tz })).toBe(false);
  });

  describe("with a Date or moment bound", () => {
    // now: 2025-11-18T10:00:00Z (05:00 EST)
    const t = (iso: string) => new Date(iso);

    it("two instants: start <= now < end, never wrapping", () => {
      expect(nowIsBetween(t("2025-11-18T09:00:00Z"), moment("2025-11-18T11:00:00Z"))).toBe(true);
      expect(nowIsBetween(t("2025-11-18T10:00:00Z"), t("2025-11-18T11:00:00Z"))).toBe(true);
      expect(nowIsBetween(t("2025-11-18T09:00:00Z"), t("2025-11-18T10:00:00Z"))).toBe(false);
      expect(nowIsBetween(t("2025-11-18T11:00:00Z"), t("2025-11-18T09:00:00Z"))).toBe(false);
    });

    it("an instant start runs until the next occurrence of a time end", () => {
      expect(nowIsBetween(t("2025-11-17T23:00:00Z"), "7:00 AM", { timezone: tz })).toBe(true); // 18:00 EST yesterday → 07:00 today
      expect(nowIsBetween(t("2025-11-18T11:00:00Z"), "7:00 AM", { timezone: tz })).toBe(false); // not started
      expect(nowIsBetween(t("2025-11-17T10:00:00Z"), "4:00 AM", { timezone: tz })).toBe(false); // ended at 04:00 today
    });

    it("a time start runs until an instant end", () => {
      expect(nowIsBetween("4:00 AM", t("2025-11-18T11:00:00Z"), { timezone: tz })).toBe(true);
      expect(nowIsBetween("4:00 AM", t("2025-11-18T09:30:00Z"), { timezone: tz })).toBe(false);
    });

    it("re-runs a derivation when an instant bound passes", () => {
      const seen: boolean[] = [];
      const dispose = autorun(() => { seen.push(nowIsBetween("4:00 AM", t("2025-11-18T10:30:00Z"), { timezone: tz })) });
      vi.advanceTimersByTime(30 * 60_000);
      expect(seen).toEqual([true, false]);
      dispose();
    });
  });

  it("honors a timezone embedded in a bound", () => {
    // 10:00Z == 05:00 EST == 03:00 MST
    expect(nowIsBetween("02:00 America/Denver", "04:00 America/Denver", { timezone: tz })).toBe(true);
    at("2025-11-19T06:30:00Z"); // 01:30 EST (Nov 19) == 23:30 MST (Nov 18)
    expect(nowIsBetween("23:00 America/Denver", "23:59 America/Denver", { timezone: tz })).toBe(true);
  });

  describe("in a MobX derivation", () => {
    const HOUR = 3600_000;

    it("re-runs only at the start and end boundaries", () => {
      const seen: boolean[] = [];
      const dispose = autorun(() => { seen.push(nowIsBetween("06:00", "08:00", { timezone: tz })) }); // 05:00 now
      expect(seen).toEqual([false]);

      vi.advanceTimersByTime(HOUR - 1);
      expect(seen).toEqual([false]);
      vi.advanceTimersByTime(1); // 06:00
      expect(seen).toEqual([false, true]);

      vi.advanceTimersByTime(2 * HOUR - 1);
      expect(seen).toEqual([false, true]);
      vi.advanceTimersByTime(1); // 08:00
      expect(seen).toEqual([false, true, false]);
      dispose();
    });

    it("works through a computed", () => {
      const c = computed(() => nowIsBetween("04:00", "06:00", { timezone: tz }));
      const seen: boolean[] = [];
      const dispose = autorun(() => { seen.push(c.get()) });
      vi.advanceTimersByTime(HOUR);
      expect(seen).toEqual([true, false]);
      dispose();
    });

    it("clears timers on dispose", () => {
      const dispose = autorun(() => { nowIsBetween("06:00", "08:00", { timezone: tz }) });
      expect(vi.getTimerCount()).toBe(1);
      dispose();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("creates no timer outside a derivation", () => {
      nowIsBetween("06:00", "08:00", { timezone: tz });
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
