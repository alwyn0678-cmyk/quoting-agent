import { describe, it, expect } from "vitest";
import {
  dateRange, dayText, stampUtc, equipmentLabel, issueMeaning, ISSUE_MEANING, issueTag, importStanding, spineSteps, carrierCards, cellNeighbourhood, columnIndex, columnName,
} from "./rate-display.js";
import { parseImportReport, type ImportView } from "./rates.js";
import { ISSUE_CODES } from "../../../../packages/rates/src/codes.js";

const ID = "6f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f";
function view(over: Record<string, unknown> = {}, imp: Record<string, unknown> = {}): ImportView {
  return parseImportReport({
    import: { id: ID, status: "ready", file_name: "f.xlsx", file_sha256: "a".repeat(64), mapping_id: "m", mapping_version: 2, created_at: "2026-11-28T06:36:00+00:00",
      created_by: "rates-cli", diff_hash: "d".repeat(64), ...imp },
    issues: [{ code: "INGEST_NOTE_WITH_AMOUNT", severity: "warn", cell: "FCL Q1!A14", cell_withheld: false },
             { code: "INGEST_HIDDEN_COLUMN_IGNORED", severity: "warn", cell: "FCL Q1!K5", cell_withheld: false }],
    issue_total: 2, blocking_codes: [], warning_codes: ["INGEST_HIDDEN_COLUMN_IGNORED", "INGEST_NOTE_WITH_AMOUNT"],
    reconciliation: { tables: [{ sheet: "FCL Q1", table: 1, data_rows: 3, mapped: 2, skipped: 1, rejected: 0, lines: 5, skipped_by_reason: [["note", 1]], rejected_by_code: [], balanced: true }],
      counts: { source_rows: null, mapped: 2, skipped: 1, rejected: 0, lines: 5 } },
    rows: [], tariffs: [{ id: "t", version: "v", valid_from: "2027-01-01", valid_to: "2027-03-31", modes: ["FCL"], lines: 5, charges: 12 }],
    carriers: [{ mode: "FCL", carrier: "Northwind Lines", charges: ["OF", "BAF", "ETS"], included: ["THC"], first_row: 6, last_row: 8 }],
    diff_counts: { ADDED: 5, REMOVED: 0, CHANGED: 0, VALIDITY_ONLY: 0, UNCHANGED: 0 }, rows_total: 0, diff_rows: [],
    coverage: [
      { mode: "FCL", carrier: "Northwind Lines", origin: "DEHAM", destination: "CNSHA", before: [], after: ["22G1", "42G1", "45G1"], status: "added" },
      { mode: "FCL", carrier: "Northwind Lines", origin: "DEBRV", destination: "SGSIN", before: [], after: ["22G1", "45G1"], status: "added" },
    ],
    supersedes: { snapshots: [], retired_from: "2027-01-01", truncated: false },
    ...over,
  })!;
}

describe("Stage 2 — rate-import display helpers", () => {
  it("words a validity span: one year once, an open end as until further notice", () => {
    expect(dateRange("2027-01-01", "2027-03-31")).toBe("1 Jan – 31 Mar 2027");
    expect(dateRange("2026-12-01", "2027-02-28")).toBe("1 Dec 2026 – 28 Feb 2027");
    expect(dateRange("2027-01-01", null)).toBe("1 Jan 2027 – until further notice");
    expect(dateRange(null, null)).toBe("—");
    expect(dateRange("garbage", "2027-03-31")).toBe("—");
  });

  it("words one day", () => {
    expect(dayText("2027-01-01")).toBe("1 Jan 2027");
    expect(dayText(null)).toBe("—");
  });

  it("stamps a time in UTC, minutes only", () => {
    expect(stampUtc("2026-11-28T06:36:41.5+00:00")).toBe("28 Nov 2026, 06:36 UTC");
    expect(stampUtc("2026-11-28T23:59:00-02:00")).toBe("29 Nov 2026, 01:59 UTC");
    expect(stampUtc("nope")).toBe("—");
  });

  it("names ISO 6346 container codes the way a forwarder says them", () => {
    expect(["22G1", "42G1", "45G1", "L5G1", "22R1", "45R1"].map(equipmentLabel)).toEqual(["20′", "40′", "40′ HC", "45′ HC", "20′ RF", "40′ HC RF"]);
    expect(equipmentLabel("*")).toBe("any");
    expect(equipmentLabel("ZZ99")).toBe("ZZ99");
  });

  it("explains every issue code in a sentence (mirrors packages/rates codes.ts — the message itself never reaches the browser)", () => {
    const missing = Object.keys(ISSUE_CODES).filter((c) => !Object.hasOwn(ISSUE_MEANING, c));
    expect(missing).toEqual([]);
    expect(issueMeaning("INGEST_NOTE_WITH_AMOUNT")).toMatch(/note/i);
    expect(issueMeaning("INGEST_SOMETHING_NEW")).toMatch(/INGEST_SOMETHING_NEW/);
    for (const m of Object.values(ISSUE_MEANING)) expect(m).not.toMatch(/\d{3,}/); // no invented figures
  });

  it("states the import's standing: what the reviewer must still do, or what happened", () => {
    expect(importStanding(view())).toEqual({ tone: "wrn", text: "Needs 2 acknowledgements" });
    expect(importStanding(view({ warning_codes: ["INGEST_NOTE_WITH_AMOUNT"] }))).toEqual({ tone: "wrn", text: "Needs 1 acknowledgement" });
    expect(importStanding(view({ warning_codes: [], issues: [] }))).toEqual({ tone: "acc", text: "Ready to activate" });
    expect(importStanding(view({ blocking_codes: ["INGEST_UNKNOWN_PLACE", "INGEST_UFN"], issues: [] }, { status: "blocked" }))).toEqual({ tone: "dng", text: "Blocked · 2 kinds of issue" });
    expect(importStanding(view({}, { status: "activated", activated_at: "2026-11-28T07:00:00+00:00" }))).toEqual({ tone: "acc", text: "Activated" });
    expect(importStanding(view({}, { status: "superseded", activated_at: "2026-11-28T07:00:00+00:00" })).tone).toBe("pl");
    expect(importStanding(view({}, { status: "rejected", rejected_at: "2026-11-28T07:00:00+00:00" })).tone).toBe("dng");
  });

  it("draws the review's four steps from the report: read, reconciled, diffed, then the reviewer's", () => {
    expect(spineSteps(view()).map((s) => [s.key, s.state])).toEqual([["read", "done"], ["reconciled", "done"], ["diffed", "done"], ["review", "now"]]);
    const blocked = spineSteps(view({ blocking_codes: ["INGEST_MAPPING_MISMATCH"], issues: [] }, { status: "blocked" }));
    expect(blocked.map((s) => s.state)).toEqual(["fail", "wait", "wait", "fail"]);
    const unbalanced = spineSteps(view({ reconciliation: { tables: [{ sheet: "S", table: 1, data_rows: 4, mapped: 2, skipped: 1, rejected: 0, lines: 5,
      skipped_by_reason: [], rejected_by_code: [], balanced: true }], counts: {} } }));
    expect(unbalanced[1]!.state).toBe("fail");
    expect(spineSteps(view({ diff_counts: null })).map((s) => s.state)).toEqual(["done", "done", "fail", "now"]);
    expect(spineSteps(view({}, { status: "activated", activated_at: "2026-11-28T07:00:00+00:00" }))[3]).toMatchObject({ state: "done", label: "Activated" });
  });

  it("builds one coverage card per carrier: lanes × equipment, the charges, the rows it came from", () => {
    const [card] = carrierCards(view());
    expect(card).toMatchObject({ carrier: "Northwind Lines", mode: "FCL", rows: "rows 6–8", charges: "OF · BAF · ETS", included: "THC incl.", fresh: true });
    expect(card!.columns).toEqual(["22G1", "42G1", "45G1"]);
    expect(card!.lanes.map((l) => [l.origin, l.destination, l.dots.map((d) => d.state).join(",")])).toEqual([
      ["DEHAM", "CNSHA", "on,on,on"],
      ["DEBRV", "SGSIN", "on,off,on"],
    ]);
  });

  it("orders the cards as the sheet does (by each carrier's first source row), unknown rows last", () => {
    const cards = carrierCards(view({
      carriers: [
        { mode: "FCL", carrier: "B Line", charges: ["OF"], included: [], first_row: 9, last_row: 11 },
        { mode: "FCL", carrier: "A Line", charges: ["OF"], included: [], first_row: 6, last_row: 8 },
      ],
      coverage: ["C Line", "B Line", "A Line"].map((carrier) => ({ mode: "FCL", carrier, origin: "DEHAM", destination: "CNSHA", before: [], after: ["22G1"], status: "added" })),
    }));
    expect(cards.map((c) => c.carrier)).toEqual(["A Line", "B Line", "C Line"]);
  });

  it("tags an issue in a few words for the inspector", () => {
    expect(issueTag("INGEST_HIDDEN_COLUMN_IGNORED", "warn")).toBe("hidden column");
    expect(issueTag("INGEST_NOTE_WITH_AMOUNT", "warn")).toBe("note with amount");
    expect(issueTag("INGEST_SOMETHING", "warn")).toBe("warning");
    expect(issueTag("INGEST_SOMETHING", "block")).toBe("blocking");
  });

  it("marks what a new sheet drops against the active one: a lane, or an equipment type on a lane", () => {
    const [card] = carrierCards(view({ coverage: [
      { mode: "FCL", carrier: "Northwind Lines", origin: "DEHAM", destination: "CNSHA", before: ["22G1", "42G1"], after: ["22G1"], status: "changed" },
      { mode: "FCL", carrier: "Northwind Lines", origin: "DEBRV", destination: "SGSIN", before: ["22G1"], after: [], status: "dropped" },
      { mode: "FCL", carrier: "Northwind Lines", origin: "DEHAM", destination: "CNNGB", before: [], after: ["45G1"], status: "added" },
    ] }));
    expect(card!.fresh).toBe(false);
    expect(card!.lanes.map((l) => [l.destination, l.status, l.dots.map((d) => d.state).join(",")])).toEqual([
      ["CNSHA", "changed", "on,dropped,off"],
      ["SGSIN", "dropped", "dropped,off,off"],
      ["CNNGB", "added", "off,off,on"],
    ]);
  });

  it("places a cell in its neighbourhood (column letters around it, the rows above and below) — positions only, no contents", () => {
    expect(columnIndex("A")).toBe(1);
    expect(columnIndex("AA")).toBe(27);
    expect(columnName(28)).toBe("AB");
    expect(cellNeighbourhood("FCL Q1!K5")).toEqual({ sheet: "FCL Q1", col: "K", row: 5, cols: ["H", "I", "J", "K", "L", "M", "N"], rows: [4, 5, 6] });
    expect(cellNeighbourhood("Rates!B1")).toEqual({ sheet: "Rates", col: "B", row: 1, cols: ["A", "B", "C", "D", "E", "F", "G"], rows: [1, 2, 3] });
    expect(cellNeighbourhood("FCL Q1!A1:C3")).toBeNull();
    expect(cellNeighbourhood(null)).toBeNull();
  });
});
