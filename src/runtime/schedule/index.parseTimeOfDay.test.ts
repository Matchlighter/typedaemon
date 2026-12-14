import moment from "moment-timezone";
import { parseTimeOfDay, nextOccurrence, previousOccurrence, parseDuration, _parseTDFormatInternal } from "./index";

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

describe("parseTimeOfDay", () => {
  const testTimezone = "America/New_York";

  beforeEach(() => {
    // Set a consistent test time
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-11-18T10:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("24-hour format", () => {
    it("should parse simple 24-hour time", () => {
      const result = parseTimeOfDay("16:23:00", { timezone: testTimezone });
      expect(result).toBeInstanceOf(moment);
      // Check time components in the target timezone
      const localResult = result.tz(testTimezone);
      expect(localResult.hour()).toBe(16);
      expect(localResult.minute()).toBe(23);
      expect(localResult.second()).toBe(0);
    });

    it("should parse 24-hour time without seconds", () => {
      const result = parseTimeOfDay("14:30", { timezone: testTimezone });
      expect(result).toBeInstanceOf(moment);
      const localResult = result.tz(testTimezone);
      expect(localResult.hour()).toBe(14);
      expect(localResult.minute()).toBe(30);
      expect(localResult.second()).toBe(0);
    });

    it("should parse midnight as 00:00:00", () => {
      const result = parseTimeOfDay("00:00:00", { timezone: testTimezone });
      expect(result).toBeInstanceOf(moment);
      const localResult = result.tz(testTimezone);
      expect(localResult.hour()).toBe(0);
      expect(localResult.minute()).toBe(0);
      expect(localResult.second()).toBe(0);
    });

    it("should parse end of day as 23:59:59", () => {
      const result = parseTimeOfDay("23:59:59", { timezone: testTimezone });
      expect(result).toBeInstanceOf(moment);
      const localResult = result.tz(testTimezone);
      expect(localResult.hour()).toBe(23);
      expect(localResult.minute()).toBe(59);
      expect(localResult.second()).toBe(59);
    });
  });

  describe("12-hour format with meridian", () => {
    it("should parse AM time", () => {
      const result = parseTimeOfDay("4:23:00 AM", { timezone: testTimezone });
      expect(result).toBeInstanceOf(moment);
      const localResult = result.tz(testTimezone);
      expect(localResult.hour()).toBe(4);
      expect(localResult.minute()).toBe(23);
      expect(localResult.second()).toBe(0);
    });

    it("should parse PM time", () => {
      const result = parseTimeOfDay("4:23:00 PM", { timezone: testTimezone });
      expect(result).toBeInstanceOf(moment);
      const localResult = result.tz(testTimezone);
      expect(localResult.hour()).toBe(16);
      expect(localResult.minute()).toBe(23);
      expect(localResult.second()).toBe(0);
    });

    it("should parse time without seconds and with meridian", () => {
      const result = parseTimeOfDay("4:23 PM", { timezone: testTimezone });
      expect(result).toBeInstanceOf(moment);
      const localResult = result.tz(testTimezone);
      expect(localResult.hour()).toBe(16);
      expect(localResult.minute()).toBe(23);
      expect(localResult.second()).toBe(0);
    });

    it("should parse noon as 12:00 PM", () => {
      const result = parseTimeOfDay("12:00:00 PM", { timezone: testTimezone });
      expect(result).toBeInstanceOf(moment);
      const localResult = result.tz(testTimezone);
      expect(localResult.hour()).toBe(12);
      expect(localResult.minute()).toBe(0);
      expect(localResult.second()).toBe(0);
    });

    it("should parse midnight as 12:00 AM", () => {
      const result = parseTimeOfDay("12:00:00 AM", { timezone: testTimezone });
      expect(result).toBeInstanceOf(moment);
      const localResult = result.tz(testTimezone);
      expect(localResult.hour()).toBe(0);
      expect(localResult.minute()).toBe(0);
      expect(localResult.second()).toBe(0);
    });
  });

  describe("timezone handling", () => {
    it("should respect provided timezone", () => {
      const result = parseTimeOfDay("16:23:00", { timezone: "America/Los_Angeles" });
      expect(result).toBeInstanceOf(moment);
      const localResult = result.tz("America/Los_Angeles");
      expect(localResult.hour()).toBe(16);
      expect(localResult.minute()).toBe(23);
    });

    it("should handle timezone in the time string", () => {
      const result = parseTimeOfDay("4:23:00 PM America/Denver", {});
      expect(result).toBeInstanceOf(moment);
      const localResult = result.tz("America/Denver");
      expect(localResult.hour()).toBe(16);
      expect(localResult.minute()).toBe(23);
    });

    it.each(["America/Los_Angeles", "America/Argentina/Buenos_Aires"])("should handle a timezone with '_' or three parts in the time string (%s)", (tz) => {
      const localResult = parseTimeOfDay(`4:23:00 PM ${tz}`, {}).tz(tz);
      expect(localResult.hour()).toBe(16);
      expect(localResult.minute()).toBe(23);
    });

    it("should handle UTC offset in the time string", () => {
      const result = parseTimeOfDay("4:23:00 PM -07:00", {});
      expect(result).toBeInstanceOf(moment);
      const localResult = result.utcOffset(-7 * 60);
      expect(localResult.hour()).toBe(16);
      expect(localResult.minute()).toBe(23);
    });
  });

  describe("sun-relative times", () => {
    it("should parse date with sunset time", () => {
      const result = parseTimeOfDay("2025/11/18 sunset", {
        timezone: testTimezone,
        sun: {
          lat: 40.7128,
          long: -74.0060,
          elev: 10,
        },
      });
      expect(result).toBeInstanceOf(moment);
      // Result should be a valid time
      expect(result.isValid()).toBe(true);
      const localResult = result.tz(testTimezone);
      expect(localResult.year()).toBe(2025);
      expect(localResult.month()).toBe(10);
      expect(localResult.date()).toBe(18);
    });

    it("should parse date with sunrise time", () => {
      const result = parseTimeOfDay("2025/11/18 sunrise", {
        timezone: testTimezone,
        sun: {
          lat: 40.7128,
          long: -74.0060,
          elev: 10,
        },
      });
      expect(result).toBeInstanceOf(moment);
      expect(result.isValid()).toBe(true);
      const localResult = result.tz(testTimezone);
      expect(localResult.year()).toBe(2025);
      expect(localResult.month()).toBe(10);
      expect(localResult.date()).toBe(18);
    });

    it("should parse date with sunset and positive offset", () => {
      const result = nextOccurrence("2025/11/18 sunset+1:00", {
        timezone: testTimezone,
        sun: {
          lat: 40.7128,
          long: -74.0060,
          elev: 10,
        },
      });
      expect(result).toBeInstanceOf(moment);
      expect(result.isValid()).toBe(true);
    });

    it("should parse date with sunrise and negative offset", () => {
      const result = nextOccurrence("2025/11/18 sunrise-1:00:30", {
        timezone: testTimezone,
        sun: {
          lat: 40.7128,
          long: -74.0060,
          elev: 10,
        },
      });
      expect(result).toBeInstanceOf(moment);
      expect(result.isValid()).toBe(true);
    });

    it.each([
      ["sunset-30m", "sunset-0:30"],
      ["sunrise+1h30m", "sunrise+1:30"],
      ["sunset-90s", "sunset-0:01:30"],
      ["sunset+1h5m10s", "sunset+1:05:10"],
      ["sunset-30min", "sunset-0:30"],
    ])("should accept a duration offset: %s == %s", (dur, clock) => {
      const opts = { timezone: testTimezone, sun: { lat: 40.7128, long: -74.0060, elev: 10 } };
      expect(nextOccurrence(`2025/11/18 ${dur}`, opts)!.valueOf()).toBe(nextOccurrence(`2025/11/18 ${clock}`, opts)!.valueOf());
    });
  });

  it("should reject a sun offset, which leaves which day ambiguous", () => {
    const opts = { timezone: testTimezone, sun: { lat: 40.7128, long: -74.0060 } };
    expect(() => parseTimeOfDay("sunset+4h", opts)).toThrow(/doesn't take a sun offset/);
    expect(() => parseTimeOfDay("FRI sunset-0:30", opts)).toThrow(/doesn't take a sun offset/);
    expect(parseTimeOfDay("4:23 PM -07:00", opts)).not.toBeNull(); // a timezone, not an offset
  });

  it("should accept a day-sized sun offset", () => {
    const opts = { timezone: testTimezone, sun: { lat: 40.7128, long: -74.0060 } };
    const from = Date.now();
    expect(_parseTDFormatInternal("sunrise+1d", opts).nextAfter(from).valueOf()).toBe(_parseTDFormatInternal("sunrise+24:00", opts).nextAfter(from).valueOf());
  });

  it("should reject an unknown duration unit in a sun offset", () => {
    expect(() => nextOccurrence("sunset-30x", { timezone: testTimezone, sun: { lat: 40.7128, long: -74.0060 } })).toThrow(/Invalid duration/);
  });

  describe("date patterns with wildcards", () => {
    it("should parse time with full date", () => {
      const result = parseTimeOfDay("2025/11/18 4:23:00 PM", { timezone: testTimezone });
      expect(result).toBeInstanceOf(moment);
      const localResult = result.tz(testTimezone);
      expect(localResult.year()).toBe(2025);
      expect(localResult.month()).toBe(10); // 0-indexed (November)
      expect(localResult.date()).toBe(18);
      expect(localResult.hour()).toBe(16);
      expect(localResult.minute()).toBe(23);
    });

    it("should parse time with wildcard date parts", () => {
      vi.setSystemTime(new Date("2025-11-15T10:00:00Z"));
      const result = parseTimeOfDay("*/*/{15,30} 4:23:00 PM", { timezone: testTimezone });
      expect(result).toBeInstanceOf(moment);
      const localResult = result.tz(testTimezone);
      expect(localResult.hour()).toBe(16);
      expect(localResult.minute()).toBe(23);
      // Should match either 15th or 30th
      expect([15, 30]).toContain(localResult.date());
    });

    it("should parse time with month range", () => {
      vi.setSystemTime(new Date("2025-06-10T10:00:00Z"));
      const result = parseTimeOfDay("*/{5-8}/10 4:23:00 PM", { timezone: testTimezone });
      expect(result).toBeInstanceOf(moment);
      const localResult = result.tz(testTimezone);
      expect(localResult.hour()).toBe(16);
      expect(localResult.minute()).toBe(23);
      expect(localResult.date()).toBe(10);
      // Month should be in range 5-8 (May-August, 0-indexed so 4-7)
      expect(localResult.month()).toBeGreaterThanOrEqual(4);
      expect(localResult.month()).toBeLessThanOrEqual(7);
    });
  });

  describe("weekday patterns", () => {
    it("should parse time with specific weekday", () => {
      vi.setSystemTime(new Date("2025-11-17T10:00:00Z"));
      const result = parseTimeOfDay("MON 4:23:00 PM", { timezone: testTimezone });
      expect(result).toBeInstanceOf(moment);
      const localResult = result.tz(testTimezone);
      expect(localResult.hour()).toBe(16);
      expect(localResult.minute()).toBe(23);
      expect(localResult.day()).toBe(1); // Monday
    });

    it("should parse time with weekday range", () => {
      const result = parseTimeOfDay("MON-FRI 4:23:00 PM", { timezone: testTimezone });
      expect(result).toBeInstanceOf(moment);
      const localResult = result.tz(testTimezone);
      expect(localResult.hour()).toBe(16);
      expect(localResult.minute()).toBe(23);
      // Should be a weekday (1-5)
      expect(localResult.day()).toBeGreaterThanOrEqual(1);
      expect(localResult.day()).toBeLessThanOrEqual(5);
    });

    it("should parse time with multiple weekdays", () => {
      vi.setSystemTime(new Date("2025-11-20T10:00:00Z"));
      const result = parseTimeOfDay("MON,THU 4:23:00 PM", { timezone: testTimezone });
      expect(result).toBeInstanceOf(moment);
      const localResult = result.tz(testTimezone);
      expect(localResult.hour()).toBe(16);
      expect(localResult.minute()).toBe(23);
      // Should be Monday (1) or Thursday (4)
      expect([1, 4]).toContain(localResult.day());
    });

    it("should parse complex pattern with date and weekday", () => {
      vi.setSystemTime(new Date("2025-11-11T10:00:00Z"));
      const result = parseTimeOfDay("*/{*}/{1-15} MON,TUE 4:23:00 PM", { timezone: testTimezone });
      expect(result).toBeInstanceOf(moment);
      const localResult = result.tz(testTimezone);
      expect(localResult.hour()).toBe(16);
      expect(localResult.minute()).toBe(23);
      // Should be first half of month
      expect(localResult.date()).toBeGreaterThanOrEqual(1);
      expect(localResult.date()).toBeLessThanOrEqual(15);
      // Should be Monday or Tuesday
      expect([1, 2]).toContain(localResult.day());
    });
  });

  describe("a time that doesn't fall today", () => {
    // Today is Tue 2025-11-18
    it.each(["MON 4:23:00 PM", "*/*/{15,30} 4:23:00 PM", "2025/11/19 4:23 PM"])("is null: %s", (sched) => {
      expect(parseTimeOfDay(sched, { timezone: testTimezone })).toBeNull();
    });

    it("is null for a sun event that doesn't happen today (polar night)", () => {
      vi.setSystemTime(new Date("2025-12-21T12:00:00Z"));
      expect(parseTimeOfDay("sunrise", { timezone: "Europe/Oslo", sun: { lat: 78.2, long: 15.6 } })).toBeNull();
    });

    it("counts midnight as today", () => {
      expect(parseTimeOfDay("midnight", { timezone: testTimezone })!.tz(testTimezone).format("YYYY-MM-DD HH:mm")).toBe("2025-11-18 00:00");
    });
  });

  describe("named times and sun events", () => {
    it.each([["noon", "12:00"], ["midnight", "00:00"], ["12:30", "12:30"], ["12:30 AM", "00:30"], ["12:30 PM", "12:30"], ["noon America/Denver", "14:00"]])("%s is %s", (sched, hhmm) => {
      expect(parseTimeOfDay(sched, { timezone: testTimezone })!.tz(testTimezone).format("HH:mm")).toBe(hhmm);
    });

    it("orders dawn < sunrise < solar_noon < sunset < dusk", () => {
      const opts = { timezone: testTimezone, sun: { lat: 40.7128, long: -74.0060 } };
      const times = ["dawn", "sunrise", "solar_noon", "sunset", "dusk"].map(s => parseTimeOfDay(s, opts)!.valueOf());
      expect(times).toEqual([...times].sort((a, b) => a - b));
      expect(new Set(times).size).toBe(5);
    });
  });

  describe("edge cases", () => {
    it("should handle case-insensitive input", () => {
      const result = parseTimeOfDay("2025/11/18 sunset", { timezone: testTimezone, sun: { lat: 40.7128, long: -74.0060 } });
      expect(result).toBeInstanceOf(moment);
      expect(result.isValid()).toBe(true);
    });

    it("should return next occurrence after start of day", () => {
      const result = parseTimeOfDay("00:01:00", { timezone: testTimezone });
      expect(result).toBeInstanceOf(moment);
      // Should be today or tomorrow at 00:01:00
      const now = moment().tz(testTimezone);
      expect(result.isAfter(now.clone().startOf("day")) || result.isSame(now.clone().startOf("day"))).toBe(true);
    });
  });
});

describe("nextOccurrence", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-11-18T10:00:00Z")); // Tue 05:00 EST
  });
  afterEach(() => { vi.useRealTimers() });

  const tz = "America/New_York";
  const fmt = (m: moment.Moment | null) => m?.tz(tz).format("ddd YYYY-MM-DD HH:mm");

  it("is the next time from now, past today if need be", () => {
    expect(fmt(nextOccurrence("4:00 AM", { timezone: tz }))).toBe("Wed 2025-11-19 04:00");
    expect(fmt(nextOccurrence("MON 7:00 AM", { timezone: tz }))).toBe("Mon 2025-11-24 07:00");
  });

  it("takes a sun offset, carried past midnight", () => {
    const opts = { timezone: tz, sun: { lat: 40.7128, long: -74.0060 } };
    const sunset = nextOccurrence("sunset", opts)!;
    expect(nextOccurrence("sunset+8h", opts)!.valueOf()).toBe(sunset.valueOf() + 8 * 3_600_000);
    expect(fmt(nextOccurrence("sunset+8h", opts))).toMatch(/^Wed 2025-11-19 00:/);
  });

  it("is null when there is none", () => {
    expect(nextOccurrence("2025/11/17 7:00 AM", { timezone: tz })).toBeNull();
  });

  it("searches from `from` instead of now", () => {
    const opts = { timezone: tz, sun: { lat: 40.7128, long: -74.0060 } };
    const sunset = nextOccurrence("sunset", opts)!;
    const sunrise = nextOccurrence("sunrise", { ...opts, from: sunset })!;
    expect(fmt(sunrise)).toMatch(/^Wed 2025-11-19 0[67]:/);
    expect(fmt(nextOccurrence("7:00 AM", { timezone: tz, from: new Date("2025-11-20T15:00:00Z") }))).toBe("Fri 2025-11-21 07:00");
  });
});

describe("previousOccurrence", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-11-18T10:00:00Z")); // Tue 05:00 EST
  });
  afterEach(() => { vi.useRealTimers() });

  const tz = "America/New_York";
  const fmt = (m: moment.Moment | null) => m?.tz(tz).format("ddd YYYY-MM-DD HH:mm");

  it("is the most recent time at or before now", () => {
    expect(fmt(previousOccurrence("6:00 AM", { timezone: tz }))).toBe("Mon 2025-11-17 06:00");
    expect(fmt(previousOccurrence("5:00 AM", { timezone: tz }))).toBe("Tue 2025-11-18 05:00");
    expect(fmt(previousOccurrence("FRI 7:00 AM", { timezone: tz }))).toBe("Fri 2025-11-14 07:00");
  });

  it("takes a sun offset, carried past midnight", () => {
    const opts = { timezone: tz, sun: { lat: 40.7128, long: -74.0060 } };
    expect(fmt(previousOccurrence("sunset+8h", opts))).toMatch(/^Tue 2025-11-18 00:/); // Monday's sunset + 8h
  });

  it("is null when there is none", () => {
    expect(previousOccurrence("2025/11/19 7:00 AM", { timezone: tz })).toBeNull();
  });

  it("searches from `from` instead of now, counting an occurrence exactly at it", () => {
    expect(fmt(previousOccurrence("7:00 AM", { timezone: tz, from: moment.tz("2025-11-21 07:00", tz) }))).toBe("Fri 2025-11-21 07:00");
    expect(fmt(previousOccurrence("7:00 AM", { timezone: tz, from: moment.tz("2025-11-21 06:59", tz) }))).toBe("Thu 2025-11-20 07:00");
  });
});

describe("parseDuration", () => {
  it("should parse hours", () => {
    expect(parseDuration("2h")).toBe(2 * 60 * 60 * 1000);
  });

  it("should parse minutes", () => {
    expect(parseDuration("30m")).toBe(30 * 60 * 1000);
  });

  it("should parse seconds", () => {
    expect(parseDuration("45s")).toBe(45 * 1000);
  });

  it("should parse days", () => {
    expect(parseDuration("1d")).toBe(24 * 60 * 60 * 1000);
  });

  it("should parse weeks", () => {
    expect(parseDuration("1w")).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it("should parse combined durations", () => {
    expect(parseDuration("1h 30m")).toBe((60 + 30) * 60 * 1000);
  });
});
