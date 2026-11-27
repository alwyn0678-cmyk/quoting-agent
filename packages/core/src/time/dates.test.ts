import { describe, it, expect } from "vitest";
import { isoWeek } from "./dates.js";

describe("isoWeek — ISO 8601 weeks (Monday start; week 1 holds the year's first Thursday)", () => {
  it("dates inside a year", () => {
    expect(isoWeek("2026-10-21")).toBe("2026-W43"); // the mock world's date (a Wednesday)
    expect(isoWeek("2026-11-23")).toBe("2026-W48"); // the WOB sheet date (a Monday)
    expect(isoWeek("2026-11-30")).toBe("2026-W49"); // DSV-DE's KW49 starts here
    expect(isoWeek("2026-12-06")).toBe("2026-W49"); // … and ends on the Sunday
  });
  it("weeks across a year boundary belong to the year of their Thursday", () => {
    expect(isoWeek("2025-12-29")).toBe("2026-W01");
    expect(isoWeek("2026-01-01")).toBe("2026-W01");
    expect(isoWeek("2026-12-31")).toBe("2026-W53");
    expect(isoWeek("2027-01-03")).toBe("2026-W53");
    expect(isoWeek("2027-01-04")).toBe("2027-W01");
  });
  it("rejects a date that is not a real calendar date", () => {
    expect(() => isoWeek("2026-02-31")).toThrow();
  });
});
