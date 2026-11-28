import { describe, expect, it } from "vitest";
import type { RateLineWire, TariffWire } from "../../core/src/tariff/model.js";
import { diffTariffs } from "./diff.js";
import { G03_CATALOG, G03_MAPPING, G03_SHEETS } from "./testing/golden/g03.js";
import { codesOf, importSheets } from "./testing/import.js";
import type { SheetSpec } from "./testing/workbook.js";
import {
  BLOCKING_CODES, MAX_REVIEWER_SPAN_DAYS, RATE_JUMP_PCT, WARNING_CODES, activationReport, checkReviewerValidTo, diffWarnings, importIssues,
  previewReviewerValidTo,
} from "./validate.js";

/** P2a A5: activation checks (research D6) — every code blocks or warns, the reviewer's end date for an
 *  open validity, and the activation state an import is in. */

describe("every D6 code is blocking or a warning", () => {
  it("blocking: file, mapping and data, validity and loader codes (D6 'B'), plus the reader's and ours", () => {
    expect([...BLOCKING_CODES].sort()).toEqual([
      // D6 B, file
      "INGEST_FILE_TYPE", "INGEST_TOO_LARGE", "INGEST_FORMULA_CELL",
      // D6 B, mapping and data
      "INGEST_DATE_ORDER_UNDECLARED", "INGEST_UNMAPPED_COLUMN", "INGEST_UNPARSEABLE_CELL", "INGEST_UNKNOWN_PLACE",
      "INGEST_UNKNOWN_CHARGE_CODE",
      "INGEST_NUMBER_AMBIGUOUS", // P2a review: a lone separator before three digits, undeclared
      "INGEST_SUBJECT_TO_UNRESOLVED", "INGEST_RANGE_SHARED_ENDPOINT", "INGEST_CURRENCY_CONFLICT", "INGEST_DUPLICATE_IN_FILE",
      "INGEST_CONSTANT_SOURCE_CHANGED", // P2a final review: a constant's note cell no longer reads as confirmed
      // D6 B, validity and loader
      "INGEST_UFN", "INGEST_NO_VALIDITY", "INGEST_ROW_RECONCILIATION", "INGEST_LOADER_ERROR",
      // each file check its own code; the mapping against the file; the reviewer's date; no currency; nothing to activate
      "INGEST_FILE_SIGNATURE", "INGEST_FILE_TOO_BIG", "INGEST_FILE_UNREADABLE", "INGEST_MAPPING_INVALID", "INGEST_MAPPING_MISMATCH",
      "INGEST_REVIEWER_VALID_TO", "INGEST_CURRENCY_MISSING", "INGEST_NO_LINES",
    ].sort());
  });
  it("warnings: D6 'W', plus a hidden row ignored and a formula's cached value used", () => {
    expect([...WARNING_CODES].sort()).toEqual([
      "INGEST_RATE_JUMP", "INGEST_LANE_DROPPED", "INGEST_EXPIRED_ROWS", "INGEST_HIDDEN_COLUMN_IGNORED", "INGEST_HIDDEN_SHEET_IGNORED",
      "INGEST_TABLE_IGNORED", "INGEST_NOTE_IGNORED", "INGEST_NOTE_WITH_AMOUNT",
      "INGEST_HIDDEN_ROW_IGNORED", "INGEST_FORMULA_CACHED",
      "INGEST_CHARGE_REMOVED", "INGEST_CURRENCY_CHANGED", // P2a review: the diff's change warnings
      "INGEST_BREAK_BLANK", // P2a review: a blank break cell, said
      "INGEST_PLACE_UNVERIFIED", // C5: a port code no installed list could check
    ].sort());
  });
  it("the thresholds are the logged ones: a 25 % rate jump, a 400-day reviewer span", () => {
    expect([RATE_JUMP_PCT, MAX_REVIEWER_SPAN_DAYS]).toEqual(["25", 400]);
  });
});

describe("the reviewer's end date for an open or end-less validity (D6)", () => {
  it("up to 400 days after the start is accepted; one day more, a date before the start or a non-ISO date is refused", () => {
    expect(checkReviewerValidTo("2026-12-01", "2028-01-05")).toBeNull();
    expect(checkReviewerValidTo("2026-12-01", "2026-12-01")).toBeNull();
    for (const d of ["2028-01-06", "2026-11-30", "28.02.2027"]) {
      const refused = { code: "INGEST_REVIEWER_VALID_TO", severity: "block", cell: "reviewer:valid_to" };
      expect(checkReviewerValidTo("2026-12-01", d)).toMatchObject(refused);
    }
  });

  const UFN_SHEET: SheetSpec[] = [{
    name: "FAK",
    rows: [
      ["valid from 1st December 2026 / valid till Until Further Notice"], ["POL", "POD", "40' HC"],
      ["Shanghai", "Rotterdam", "USD 2,950"], ["Ningbo", "Rotterdam", "USD 2,990"],
    ],
  }];
  const UFN_MAPPING = `
mapping: test/fak
version: 1
match: {}
tariff:
  id: aurora-fak
  mode: FCL
  price_kind: BUY
  carrier: { const: Aurora Shipping }
  validity: { from: { cell: A1, pattern: "valid from (.+?) /" }, to: { cell: A1, pattern: "valid till (.+)$" } }
tables:
  - sheet: FAK
    header_rows: [2]
    data: { start_row: 3 }
    columns: { origin: { header: POL, parse: place }, destination: { header: POD, parse: place } }
    unpivot: { columns: { "40' HC": 45G1 }, charge: { code: OF, category: FREIGHT, basis: PER_CONTAINER } }
numbers: { decimal: ".", thousands: ",", three_digit_group: thousands }
`;
  const go = () => importSheets(UFN_SHEET, UFN_MAPPING, { catalog: { charge_codes: ["OF"] } });

  it("'Until Further Notice' keeps the rows: the lines and their tariff are open-ended, and INGEST_UFN blocks (G01 shape)", async () => {
    const r = await go();
    expect(codesOf(r)).toEqual(["INGEST_UFN @FAK!A1"]);
    expect(r.rows.map((o) => o.status)).toEqual(["MAPPED", "MAPPED"]);
    const t = r.tariffs[0]!;
    expect([t.valid_from, "valid_to" in t, t.lines.map((l) => [l.valid_from, "valid_to" in l, l.charges[0]!.rate])]).toEqual([
      "2026-12-01", false, [["2026-12-01", false, "2950"], ["2026-12-01", false, "2990"]],
    ]);
    expect(r.lines.map((p) => p.validity)).toEqual([{ from: "FAK!A1", to: "FAK!A1" }, { from: "FAK!A1", to: "FAK!A1" }]);
    expect(activationReport(r, null).status).toBe("blocked");
  });
  it("the reviewer's 2027-02-28 previews what activation stores — the tariff's and every open line's end filled, UFN resolved — and changes nothing stored", async () => {
    const r = await go();
    const p = previewReviewerValidTo(r.tariffs, importIssues(r, null), "2027-02-28");
    expect([p.tariffs[0]!.valid_to, p.tariffs[0]!.lines.map((l) => l.valid_to)]).toEqual(["2027-02-28", ["2027-02-28", "2027-02-28"]]);
    expect([p.issues, p.activation.status]).toEqual([[], "ready"]);
    expect("valid_to" in r.tariffs[0]!).toBe(false);
  });
  it("the 400 days run from the tariff's valid_from (the earliest line's), as the RPC measures them; past them the date is refused", async () => {
    const r = await go();
    r.tariffs[0]!.lines[1]!.valid_from = "2027-01-01"; // the tariff still starts 2026-12-01
    // 384 days after the later line, 415 after the tariff
    const late = previewReviewerValidTo(r.tariffs, importIssues(r, null), "2028-01-20");
    const lateCodes = late.issues.map((i) => i.code).sort();
    expect([late.tariffs, lateCodes, late.activation.status]).toEqual([[], ["INGEST_REVIEWER_VALID_TO", "INGEST_UFN"], "blocked"]);
    expect(previewReviewerValidTo(r.tariffs, importIssues(r, null), "2028-01-05").activation.status).toBe("ready");
  });
  it("a reviewer's date resolves INGEST_UFN only: an import that states its validity refuses it; a missing start is never the reviewer's", async () => {
    const g03 = await importSheets(G03_SHEETS, G03_MAPPING, { catalog: G03_CATALOG });
    const stated = previewReviewerValidTo(g03.tariffs, importIssues(g03, null), "2027-02-28");
    expect(stated.issues.map((i) => i.code)).toContain("INGEST_REVIEWER_VALID_TO");
    const noStartMapping = UFN_MAPPING.replace(`from: { cell: A1, pattern: "valid from (.+?) /" }, `, "");
    const noStart = await importSheets(UFN_SHEET, noStartMapping, { catalog: { charge_codes: ["OF"] } });
    const noValidity = codesOf(noStart).filter((c) => c.startsWith("INGEST_NO_VALIDITY"));
    expect([noValidity, noStart.tariffs]).toEqual([["INGEST_NO_VALIDITY @FAK!A3", "INGEST_NO_VALIDITY @FAK!A4"], []]);
  });
});

describe("the activation state: blocked, needs acknowledgement, ready", () => {
  it("G03 needs its two warnings acknowledged by code, then is ready", async () => {
    const r = await importSheets(G03_SHEETS, G03_MAPPING, { catalog: G03_CATALOG });
    const before = activationReport(r, null);
    const warnings = ["INGEST_HIDDEN_COLUMN_IGNORED", "INGEST_NOTE_WITH_AMOUNT"];
    expect([before.status, before.unacknowledged, before.blocking]).toEqual(["needs_acknowledgement", warnings, []]);
    expect(activationReport(r, null, ["INGEST_HIDDEN_COLUMN_IGNORED"]).unacknowledged).toEqual(["INGEST_NOTE_WITH_AMOUNT"]);
    expect(activationReport(r, null, ["INGEST_HIDDEN_COLUMN_IGNORED", "INGEST_NOTE_WITH_AMOUNT"]).status).toBe("ready");
  });
  it("any blocking issue blocks, whatever is acknowledged; an import with no line can never be activated", async () => {
    const r = await importSheets(G03_SHEETS, G03_MAPPING, { catalog: { charge_codes: ["OF"] } });
    const a = activationReport(r, null, ["INGEST_HIDDEN_COLUMN_IGNORED", "INGEST_NOTE_WITH_AMOUNT"]);
    expect([a.status, [...new Set(a.blocking.map((i) => i.code))]]).toEqual(["blocked", ["INGEST_UNKNOWN_CHARGE_CODE"]]);
    const empty = activationReport({ tariffs: [], rows: [], issues: [], lines: [], reconciliation: [] }, null);
    expect([empty.status, empty.blocking.map((i) => i.code)]).toEqual(["blocked", ["INGEST_NO_LINES"]]);
  });
  it("the diff's warnings join the import's: a rate jump over 25 % and a dropped lane must be acknowledged too", async () => {
    const r = await importSheets(G03_SHEETS, G03_MAPPING, { catalog: G03_CATALOG });
    const prev = structuredClone(r.tariffs);
    prev[0]!.lines[0]!.charges[0]!.rate = "1400"; // 1400 → 1850 is +32.14 %
    prev[0]!.lines.push({ ...structuredClone(prev[0]!.lines[1]!), id: "old-nyc", destination: { unlocode: "USNYC" } });
    const report = activationReport(r, diffTariffs(prev, r.tariffs, r.lines), ["INGEST_HIDDEN_COLUMN_IGNORED", "INGEST_NOTE_WITH_AMOUNT"]);
    expect(report.status).toBe("needs_acknowledgement");
    expect(report.unacknowledged).toEqual(["INGEST_LANE_DROPPED", "INGEST_RATE_JUMP"]);
    const jump = report.warnings.find((w) => w.code === "INGEST_RATE_JUMP");
    expect(jump).toMatchObject({ cell: "FCL Q1!G6", message: expect.stringMatching(/rate 1400 → 1850 \(32\.14 %, over 25 %\)/) });
    prev[0]!.lines[0]!.charges[0]!.rate = "1480"; // 1480 → 1850 is +25 % exactly: not over the threshold
    expect(activationReport(r, diffTariffs(prev, r.tariffs, r.lines)).warnings.some((w) => w.code === "INGEST_RATE_JUMP")).toBe(false);
  });
});

describe("the diff's change warnings: what the active snapshot had and this import changes (P2a review)", () => {
  const charge = (over: object) => ({
    id: "OF", code: "OF", description: "Ocean freight", category: "FREIGHT" as const, basis: "PER_CONTAINER" as const,
    rate: "100", currency: "USD", ...over,
  });
  const BAF = charge({ id: "BAF", code: "BAF", description: "BAF", category: "SURCHARGE", rate: "40" });
  const tariff = (lines: Partial<RateLineWire>[]): TariffWire => ({
    id: "T", tenant_id: "x", version: "v", source: { kind: "test", ref: "t" }, valid_from: "2027-01-01", valid_to: "2027-03-31",
    port_groups: {},
    lines: lines.map((l, i) => ({
      id: `L${i}`, offer_id: "O", mode: "FCL", carrier: "C", origin: { unlocode: "DEHAM" }, destination: { unlocode: "CNSHA" },
      equipment: "22G1",
      priority: 0, price_kind: "BUY", source_ref: `Rates!E${i + 2}`, charges: [charge({})], ...l,
    })) as RateLineWire[],
  });
  const warned = (prev: TariffWire, next: TariffWire) =>
    diffWarnings(diffTariffs([prev], [next])).map((w) => `${w.code}${w.cell ? ` @${w.cell}` : ""}: ${w.message}`);

  it("a charge the active snapshot had and a kept line no longer has is INGEST_CHARGE_REMOVED (a line gone is the lane's warning)", () => {
    expect(warned(tariff([{ charges: [charge({}), BAF] }]), tariff([{}]))).toEqual([
      "INGEST_CHARGE_REMOVED: FCL · C · DEHAM · CNSHA · 22G1 · BAF · BUY: "
        + "40 USD in the active snapshot (Rates!E2) is not in this import",
    ]);
    const gone = warned(tariff([{ charges: [charge({}), BAF] }, { equipment: "45G1" }]), tariff([{ equipment: "45G1" }]));
    expect(gone.map((w) => w.split(":")[0])).toEqual(["INGEST_LANE_DROPPED"]);
  });
  it("a currency change for the same key is INGEST_CURRENCY_CHANGED, with the new cell", () => {
    expect(warned(tariff([{}]), tariff([{ charges: [charge({ currency: "EUR" })] }]))).toEqual([
      "INGEST_CURRENCY_CHANGED @Rates!E2: FCL · C · DEHAM · CNSHA · 22G1 · OF · BUY: currency USD → EUR (100 USD → 100 EUR)",
    ]);
  });
  it("a rate of 0 that is now non-zero, or the reverse, is INGEST_RATE_JUMP", () => {
    expect(warned(tariff([{ charges: [charge({ rate: "0" })] }]), tariff([{}]))).toEqual([
      "INGEST_RATE_JUMP @Rates!E2: FCL · C · DEHAM · CNSHA · 22G1 · OF · BUY: rate 0 → 100 (from 0)",
    ]);
    expect(warned(tariff([{}]), tariff([{ charges: [charge({ rate: "0" })] }]))).toEqual([
      "INGEST_RATE_JUMP @Rates!E2: FCL · C · DEHAM · CNSHA · 22G1 · OF · BUY: rate 100 → 0 (-100 %, over 25 %)",
    ]);
  });
  it("an equipment type dropped from a kept lane is INGEST_LANE_DROPPED with what was dropped; one only added is not", () => {
    const both = tariff([{}, { equipment: "45G1" }]);
    expect(warned(both, tariff([{}]))).toEqual([
      "INGEST_LANE_DROPPED: FCL · C · DEHAM → CNSHA drops 45G1 (the active snapshot has 22G1, 45G1; this import 22G1)",
    ]);
    expect(warned(tariff([{}]), both)).toEqual([]);
  });
  it("the reviewer's probe: G03 with a BAF 40 gone that the snapshot had warns, and the warning must be acknowledged", async () => {
    const r = await importSheets(G03_SHEETS, G03_MAPPING, { catalog: G03_CATALOG });
    const prev = structuredClone(r.tariffs);
    const line = prev[0]!.lines.find((l) => l.equipment === "45G1" && l.charges.some((c) => c.code === "BAF"))!;
    r.tariffs[0]!.lines.find((l) => l.id === line.id)!.charges = line.charges.filter((c) => c.code !== "BAF");
    const report = activationReport(r, diffTariffs(prev, r.tariffs, r.lines), ["INGEST_HIDDEN_COLUMN_IGNORED", "INGEST_NOTE_WITH_AMOUNT"]);
    expect([report.status, report.unacknowledged]).toEqual(["needs_acknowledgement", ["INGEST_CHARGE_REMOVED"]]);
  });
});
