import moment from "moment-timezone";
import { _parseTDFormatInternal } from "./index";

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

// TD format ANDs a day-of-month restriction with a weekday restriction (cron ORs them)
describe("day-of-month + weekday", () => {
  const tz = "America/New_York";
  const start = new Date("2026-12-14T12:00:00Z").valueOf();
  const fmt = (m: moment.Moment) => m.clone().tz(tz).format("YYYY-MM-DD ddd HH:mm:ss");

  const walk = (sched: string, dir: "next" | "prev", n: number) => {
    const parsed = _parseTDFormatInternal(sched, { timezone: tz });
    const out: string[] = [];
    let t = start;
    for (let i = 0; i < n; i++) {
      const m = dir == "next" ? parsed.nextAfter(t) : parsed.prevBefore(t);
      if (!m) { out.push(null); break; }
      out.push(fmt(m));
      // Sun-relative lookups include `t` itself, so step past it
      t = m.valueOf() + (dir == "next" ? 1000 : -1000);
    }
    return out;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(start);
  });
  afterEach(() => vi.useRealTimers());

  it("nextAfter only yields days matching both", () => {
    expect(walk("{*}/{*}/{1-15} MON,TUE 4:23:00 PM", "next", 5)).toEqual([
      "2026-12-14 Mon 16:23:00",
      "2026-12-15 Tue 16:23:00",
      "2027-01-04 Mon 16:23:00",
      "2027-01-05 Tue 16:23:00",
      "2027-01-11 Mon 16:23:00",
    ]);
  });

  it("prevBefore only yields days matching both", () => {
    expect(walk("{*}/{*}/{1-15} MON,TUE 4:23:00 PM", "prev", 4)).toEqual([
      "2026-12-08 Tue 16:23:00",
      "2026-12-07 Mon 16:23:00",
      "2026-12-01 Tue 16:23:00",
      "2026-11-10 Tue 16:23:00",
    ]);
  });

  it("keeps every matching time within a matching day", () => {
    expect(walk("{*}/{*}/{1-15} MON *:00:00 PM", "next", 3)).toEqual([
      "2026-12-14 Mon 12:00:00",
      "2026-12-14 Mon 13:00:00",
      "2026-12-14 Mon 14:00:00",
    ]);
  });

  it("sun-relative nextAfter/prevBefore only yield days matching both", () => {
    const days = (out: string[]) => out.map(s => s.slice(0, 14));
    expect(days(walk("{*}/{*}/{1-15} MON,TUE sunset", "next", 3))).toEqual([
      "2026-12-14 Mon", "2026-12-15 Tue", "2027-01-04 Mon",
    ]);
    expect(days(walk("{*}/{*}/{1-15} MON,TUE sunset", "prev", 3))).toEqual([
      "2026-12-08 Tue", "2026-12-07 Mon", "2026-12-01 Tue",
    ]);
  });

  it("returns null when no day matches both within the window", () => {
    // Feb 29 2028 is a Tuesday; the next Monday Feb 29 is in 2044
    expect(walk("{*}/{2}/{29} MON 9:00 AM", "next", 1)).toEqual([null]);
    expect(walk("{*}/{2}/{29} MON 9:00 AM", "prev", 1)).toEqual([null]);
    expect(walk("{*}/{2}/{29} MON sunset", "next", 1)).toEqual([null]);
  });

  it("a weekday or a date restriction alone is unchanged", () => {
    expect(walk("MON 9:00 AM", "next", 2)).toEqual(["2026-12-14 Mon 09:00:00", "2026-12-21 Mon 09:00:00"]);
    expect(walk("{*}/{*}/{15} 9:00 AM", "next", 2)).toEqual(["2026-12-15 Tue 09:00:00", "2027-01-15 Fri 09:00:00"]);
  });
});
