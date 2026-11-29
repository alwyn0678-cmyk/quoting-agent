import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMMON_TIME_ZONES, TIME_ZONE_PATTERN, clockIn, isTimeZone, timeZoneOptions } from "./time-zone.js";

const MIGRATION_0043 = readFileSync(join(__dirname, "../../../../supabase/migrations/0043_overview_kpis.sql"), "utf8");

describe("the company's time zone — one rule with the database", () => {
  it("the dashboard's pattern is the database's (company_time_zone_ok in 0043), character for character", () => {
    const sql = /p_zone ~ '([^']+)'/.exec(MIGRATION_0043)?.[1];
    expect(sql).toBe(TIME_ZONE_PATTERN);
  });
  it("accepts IANA names this runtime knows; refuses abbreviations, lowercase, legacy prefixes and unknown places", () => {
    for (const z of ["UTC", "Europe/Amsterdam", "America/Argentina/Buenos_Aires", "America/Port-au-Prince", "Etc/GMT+5", "Asia/Kolkata"]) expect(isTimeZone(z), z).toBe(true);
    for (const z of ["", "CET", "GMT", "europe/amsterdam", "posix/Europe/Amsterdam", "Mars/Olympus", "Europe/", "Europe/Amsterdam/Zuid/Oost"]) expect(isTimeZone(z), z).toBe(false);
  });
  it("the Settings list: the common zones first, then every other zone the runtime knows that fits the rule, each once", () => {
    const all = timeZoneOptions();
    expect(all.slice(0, COMMON_TIME_ZONES.length)).toEqual([...COMMON_TIME_ZONES]);
    expect(new Set(all).size).toBe(all.length);
    expect(all.every((z) => new RegExp(TIME_ZONE_PATTERN).test(z))).toBe(true);
    expect(all.length).toBeGreaterThan(300);
  });
  it("the preview shows the zone's own clock, daylight saving included", () => {
    expect(clockIn("Europe/Amsterdam", new Date("2026-11-29T14:00:00Z"))).toBe("15:00");
    expect(clockIn("Europe/Amsterdam", new Date("2026-07-01T14:00:00Z"))).toBe("16:00");
    expect(clockIn("UTC", new Date("2026-07-01T14:00:00Z"))).toBe("14:00");
  });
});
