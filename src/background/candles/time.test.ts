import { afterEach, describe, expect, it } from "vitest";
import {
  istDay,
  parseKiteTime,
  periodEnd,
  periodOf,
  periodsIn,
  periodStart,
  startOfIstDay,
  toKiteTime,
} from "./time";

const zone = process.env.TZ;
afterEach(() => {
  if (zone === undefined) {
    delete process.env.TZ;
  } else {
    process.env.TZ = zone;
  }
});

describe.each(["UTC", "Asia/Kolkata", "America/New_York"])(
  "IST time on a computer in %s",
  (name) => {
    it("changes the day at midnight IST", () => {
      process.env.TZ = name;
      const midnight = Date.parse("2026-12-30T18:30:00Z");
      expect(istDay(midnight - 1)).toBe("2026-12-30");
      expect(istDay(midnight)).toBe("2026-12-31");
      expect(startOfIstDay(midnight + 5)).toBe(midnight);
      expect(periodStart("minute", "2026-12-31")).toBe(midnight);
      expect(toKiteTime(midnight)).toBe("2026-12-31 00:00:00");
      expect(toKiteTime(midnight - 1_000)).toBe("2026-12-30 23:59:59");
    });

    it("reads the +0530 zone of Kite", () => {
      process.env.TZ = name;
      const open = Date.parse("2026-12-31T03:45:00Z");
      expect(parseKiteTime("2026-12-31T09:15:00+0530")).toBe(open);
      expect(parseKiteTime("2026-12-31T09:15:00+05:30")).toBe(open);
    });
  },
);

describe("periods", () => {
  it("rejects text that is not a full time with a zone", () => {
    for (const text of [
      "",
      "2026-12-31",
      "2026-12-31T09:15:00",
      "2026-13-31T09:15:00+0530",
    ]) {
      expect(parseKiteTime(text)).toBeNull();
    }
  });

  it("uses IST days, and IST years for daily candles", () => {
    const newYear = Date.parse("2026-12-31T18:30:00Z");
    expect(periodOf("day", newYear - 1)).toBe("2026");
    expect(periodOf("day", newYear)).toBe("2027");
    expect(periodEnd("day", "2026")).toBe(newYear);
    expect(periodEnd("minute", "2026-12-31")).toBe(newYear);
  });

  it("does not include the end of a range", () => {
    const from = periodStart("minute", "2026-12-30");
    const to = periodStart("minute", "2027-01-01");
    expect(periodsIn("minute", from, to)).toEqual(["2026-12-30", "2026-12-31"]);
    expect(periodsIn("minute", from, to + 1)).toHaveLength(3);
    expect(periodsIn("day", from, to + 1)).toEqual(["2026", "2027"]);
  });
});
