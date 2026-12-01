import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { alertItems, daysLeft, escalationWait, overThreshold, parseAlerts, snapshotWhen } from "./alerts.js";

const PROOF = readFileSync(join(__dirname, "../../../../supabase/tests/dash_alerts_activity.sql"), "utf8");

describe("alert day maths in the company's time zone — one case table with the database", () => {
  it("every case of the proof: the last valid day minus today, local", () => {
    const block = PROOF.split("-- $alert-cases$")[1]!.split("-- $end-alert-cases$")[0]!;
    const cases = [...block.matchAll(/\('([^']+)', '([^']+)', '([^']+)', (-?\d+)\)/g)].map((m) => ({ asOf: m[1]!, tz: m[2]!, validTo: m[3]!, days: Number(m[4]) }));
    expect(cases.length).toBeGreaterThanOrEqual(13);
    for (const c of cases) expect(daysLeft(c.validTo, c.asOf, c.tz), JSON.stringify(c)).toBe(c.days);
  });
  it("23:30 UTC on 30 November is already 1 December in Amsterdam, still 30 November in New York", () => {
    expect(daysLeft("2026-12-01", "2026-11-30T23:30:00Z", "Europe/Amsterdam")).toBe(0);
    expect(daysLeft("2026-12-01", "2026-11-30T23:30:00Z", "America/New_York")).toBe(1);
  });
  it("an unreadable date or zone is no number (the page shows the date instead)", () => {
    expect(daysLeft("not-a-date", "2026-11-30T23:30:00Z", "UTC")).toBeNull();
    expect(daysLeft("2026-12-01", "2026-11-30T23:30:00Z", "Mars/Olympus")).toBeNull();
  });
});

describe("what an alert says", () => {
  it("a snapshot's last valid day, in words", () => {
    expect(snapshotWhen(-3)).toBe("Ended 3 days ago — still the active rate");
    expect(snapshotWhen(-1)).toBe("Ended yesterday — still the active rate");
    expect(snapshotWhen(0)).toBe("Last valid day is today");
    expect(snapshotWhen(1)).toBe("Last valid day is tomorrow");
    expect(snapshotWhen(12)).toBe("Last valid day in 12 days");
    expect(snapshotWhen(null)).toBe("Last valid day unknown");
  });
  it("an escalation's wait: hours under two days, then days and hours", () => {
    expect(escalationWait("2026-11-30T18:30:00Z", "2026-11-30T23:30:00Z")).toBe("waiting 5 h");
    expect(escalationWait("2026-11-28T20:30:00Z", "2026-11-30T23:30:00Z")).toBe("waiting 2 d 3 h");
    expect(escalationWait("2026-11-30T23:10:00Z", "2026-11-30T23:30:00Z")).toBe("waiting 20 min");
  });
  it("the threshold is inclusive, as the database's (at least N hours)", () => {
    expect(overThreshold("2026-11-30T19:30:00Z", "2026-11-30T23:30:00Z", 4)).toBe(true);
    expect(overThreshold("2026-11-30T19:30:01Z", "2026-11-30T23:30:00Z", 4)).toBe(false);
  });
});

const PAYLOAD = {
  as_of: "2026-11-30T23:30:00+00:00", tz: "Europe/Amsterdam", today: "2026-12-01",
  settings: { snapshot_days: 14, escalation_hours: 4 },
  snapshots: { total: 3, items: [
    { id: "5a450000-0000-4000-8000-000000000001", import_id: "a1450000-0000-4000-8000-0000000000c1", tariff_id: "lapsed", version: "v1", modes: ["FCL"], valid_to: "2026-11-30" },
    { id: "5a450000-0000-4000-8000-000000000003", import_id: "a1450000-0000-4000-8000-0000000000c1", tariff_id: "in-14", version: "v2", modes: ["FCL", "LCL"], valid_to: "2026-12-15", tariff: { lines: [] } },
    { id: "bad", import_id: "x", tariff_id: "x", version: "v1", modes: [], valid_to: "2026-12-15" },
  ] },
  escalations: { total: 2, items: [
    { id: "0c450000-0000-4000-8000-0000000000e4", subject: "E4 no transition", reason: null, escalated_at: "2026-11-30T17:30:00+00:00", body: "x" },
    { id: "0c450000-0000-4000-8000-0000000000e1", subject: "E1", reason: "out_of_scope_cargo", escalated_at: "2026-11-30T18:30:00+00:00" },
  ] },
};

describe("dashboard_alerts' payload — allowlisted, fail closed", () => {
  it("keeps the known keys of each item and drops a malformed one, never the whole payload", () => {
    const a = parseAlerts(PAYLOAD)!;
    expect(a.snapshots.items.map((s) => s.tariff_id)).toEqual(["lapsed", "in-14"]);
    expect(Object.keys(a.snapshots.items[1]!).sort()).toEqual(["id", "import_id", "modes", "tariff_id", "valid_to", "version"]);
    expect(Object.keys(a.escalations.items[0]!).sort()).toEqual(["escalated_at", "id", "reason", "subject"]);
    expect(a.snapshots.total).toBe(3);
    expect(parseAlerts({ ...PAYLOAD, tz: 5 })).toBeNull();
    expect(parseAlerts(null)).toBeNull();
  });
  it("the bell's items: stable keys (a renewed snapshot or a new escalation is a new alert), labels in the company's days", () => {
    const items = alertItems(parseAlerts(PAYLOAD)!);
    expect(items.map((i) => i.key)).toEqual([
      "snapshot:5a450000-0000-4000-8000-000000000001:2026-11-30",
      "snapshot:5a450000-0000-4000-8000-000000000003:2026-12-15",
      "escalation:0c450000-0000-4000-8000-0000000000e4:2026-11-30T17:30:00+00:00",
      "escalation:0c450000-0000-4000-8000-0000000000e1:2026-11-30T18:30:00+00:00",
    ]);
    expect(items[0]).toMatchObject({ tone: "danger", title: "Rate lapsed · v1", detail: "Ended yesterday — still the active rate", href: "/rates/snapshots" });
    expect(items[1]).toMatchObject({ tone: "warn", title: "Rate in-14 · v2", detail: "Last valid day in 14 days" });
    expect(items[2]).toMatchObject({ tone: "warn", title: "E4 no transition", detail: "Escalated · waiting 6 h · No reason recorded", href: "/inbox?f=escalated&sel=0c450000-0000-4000-8000-0000000000e4" });
  });
});
