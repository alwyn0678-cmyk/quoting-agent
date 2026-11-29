import { describe, it, expect } from "vitest";
import {
  parseImportReport,
  activationState,
  reviewerValidToBounds,
  checkReviewerValidTo,
  listRateImports,
  diffSummary,
  getRateImport,
  listSnapshots,
  countPendingImports,
  activateRateImport,
  rejectRateImport,
  rejectionReason,
  endDateNote,
  supersessionNote,
  formatDeltaPct,
  buildRibbon,
  supersessionRows,
  reviewMode,
  forbiddenKeysIn,
  diffQuery,
  diffPager,
  DIFF_FIRST_ROWS,
  DIFF_PAGE_ROWS,
  LANES_FIRST,
  LANES_ALL,
  FORBIDDEN_RATE_KEYS,
  IMPORT_PAGE_SIZE,
  SNAPSHOT_LIMIT,
  RIBBON_MAX_CELLS,
  type ActivationFacts,
  type ChangeView,
  type RpcReader,
} from "./rates.js";
import type { RpcCaller } from "./approve.js";
import { checkReviewerValidTo as ratesCheckReviewerValidTo } from "../../../../packages/rates/src/validate.js";

const IMPORT_ID = "6f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f";
const SNAP = (n: number) => `5a000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** rate_import_report's output (migration 0042) for a ready import — the shape the SQL proof dash_rate_reads.sql pins. */
function report(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    import: {
      id: IMPORT_ID, status: "ready", file_name: "elbkai-fcl-q1.xlsx", file_sha256: "b27da82060d5" + "0".repeat(52),
      mapping_id: "elbkai/fcl-wide", mapping_version: 2, created_at: "2026-11-28T06:36:00+00:00", created_by: "rates-cli",
      acknowledged_warning_codes: null, reviewer_valid_to: null, activated_by_email: null, activated_at: null,
      rejected_by_email: null, rejected_at: null, rejection_reason: null, superseded_at: null,
    },
    issues: [
      { code: "INGEST_NOTE_WITH_AMOUNT", severity: "warn", cell: "FCL Q1!A14", cell_withheld: false },
      { code: "INGEST_HIDDEN_COLUMN_IGNORED", severity: "warn", cell: "FCL Q1!K5", cell_withheld: false },
      { code: "INGEST_HIDDEN_COLUMN_IGNORED", severity: "warn", cell: null, cell_withheld: true },
    ],
    issue_total: 3,
    blocking_codes: [],
    warning_codes: ["INGEST_HIDDEN_COLUMN_IGNORED", "INGEST_NOTE_WITH_AMOUNT"],
    reconciliation: {
      tables: [{ sheet: "FCL Q1", table: 1, data_rows: 10, mapped: 9, skipped: 1, rejected: 0, lines: 25,
        skipped_by_reason: [["note", 1]], rejected_by_code: [], balanced: true }],
      counts: { source_rows: null, mapped: 9, skipped: 1, rejected: 0, lines: 25 },
    },
    rows: [6, 7, 8, 9, 10, 11, 12, 13, 15].map((row) => ({ sheet: "FCL Q1", table: 1, row, lines: row === 8 || row === 11 ? 2 : 3 })),
    tariffs: [{ id: "elbkai-fcl-q1", version: "m2-b27da82060d5", valid_from: "2027-01-01", valid_to: "2027-03-31", modes: ["FCL"], lines: 25, charges: 67 }],
    carriers: [
      { mode: "FCL", carrier: "Northwind Lines", charges: ["OF", "BAF", "ETS"], included: [], first_row: 6, last_row: 8 },
      { mode: "FCL", carrier: "Hanse Ocean Carriers", charges: ["OF", "ETS"], included: ["BAF"], first_row: 9, last_row: 11 },
    ],
    diff_counts: { ADDED: 1, REMOVED: 1, CHANGED: 3, VALIDITY_ONLY: 0, UNCHANGED: 4 },
    row_counts: { ADDED: 1, REMOVED: 1, CHANGED: 3, VALIDITY_ONLY: 0 },
    rows_total: 5,
    coverage_total: 7,
    diff_rows: [
      { bucket: "CHANGED", mode: "FCL", carrier: "Northwind Lines", origin: "DEHAM", destination: "CNSHA", equipment: "22G1", charge: "OF",
        old_valid: { from: "2026-10-01", to: "2026-12-31" }, new_valid: { from: "2027-01-01", to: "2027-03-31" },
        source_cell: "FCL Q1!G6", source_withheld: false, prev_cell: "FCL Q4!G6",
        changes: [{ field: "rate", kind: "amount", delta_pct: "5.3", direction: "up", na: null, was: null, now: null }], max_abs_delta_pct: "5.3" },
      { bucket: "CHANGED", mode: "FCL", carrier: "Northwind Lines", origin: "DEHAM", destination: "CNSHA", equipment: "22G1", charge: "BAF",
        old_valid: { from: "2026-10-01", to: "2026-12-31" }, new_valid: { from: "2027-01-01", to: "2027-03-31" },
        source_cell: null, source_withheld: true, prev_cell: null,
        changes: [{ field: "currency", kind: "term", delta_pct: null, direction: null, na: null, was: "USD", now: "EUR" },
                  { field: "rate", kind: "amount", delta_pct: null, direction: null, na: "currency_changed", was: null, now: null }],
        max_abs_delta_pct: null },
      { bucket: "CHANGED", mode: "FCL", carrier: "Northwind Lines", origin: "DEHAM", destination: "CNSHA", equipment: "22G1", charge: "THC",
        old_valid: { from: "2026-10-01", to: "2026-12-31" }, new_valid: { from: "2027-01-01", to: null },
        source_cell: "FCL Q1!N6", source_withheld: false, prev_cell: null,
        changes: [{ field: "zone_rates", kind: "structure", delta_pct: null, direction: null, na: null, was: null, now: null }], max_abs_delta_pct: null },
      { bucket: "ADDED", mode: "FCL", carrier: "Hanse Ocean Carriers", origin: "DEHAM", destination: "MYPKG", equipment: "45G1", charge: "OF",
        old_valid: null, new_valid: { from: "2027-01-01", to: "2027-03-31" }, source_cell: "FCL Q1!I10", source_withheld: false, prev_cell: null,
        changes: [], max_abs_delta_pct: null },
      { bucket: "REMOVED", mode: "FCL", carrier: "Northwind Lines", origin: "DEBRV", destination: "SGSIN", equipment: "22G1", charge: "OF",
        old_valid: { from: "2026-10-01", to: "2026-12-31" }, new_valid: null, source_cell: "FCL Q4!G8", source_withheld: false, prev_cell: null,
        changes: [], max_abs_delta_pct: null },
    ],
    coverage: [
      { mode: "FCL", carrier: "Hanse Ocean Carriers", origin: "DEHAM", destination: "MYPKG", before: [], after: ["22G1", "42G1", "45G1"], status: "added" },
      { mode: "FCL", carrier: "Northwind Lines", origin: "DEBRV", destination: "SGSIN", before: ["22G1"], after: [], status: "dropped" },
      { mode: "FCL", carrier: "Northwind Lines", origin: "DEHAM", destination: "CNSHA", before: ["22G1", "42G1"], after: ["22G1", "42G1", "45G1"], status: "changed" },
    ],
    supersedes: {
      snapshots: [
        { role: "replaces", id: SNAP(1), import_id: SNAP(9), tariff_id: "elbkai-fcl-q1", version: "m1-aaaa", modes: ["FCL"], valid_from: "2026-10-01",
          valid_to: "2026-12-31", status: "active", activated_by_email: "reviewer@quoteagent.local", activated_at: "2026-10-01T08:00:00+00:00",
          superseded_from: null, superseded_by_import: null, reviewer_valid_to: null, lines: 24, file_name: "elbkai-fcl-q4.xlsx" },
        { role: "retires", id: SNAP(2), import_id: SNAP(9), tariff_id: "elbkai-fcl-spot", version: "s1", modes: ["FCL"], valid_from: "2026-10-01",
          valid_to: "2026-12-31", status: "active", activated_by_email: "reviewer@quoteagent.local", activated_at: "2026-10-01T08:00:00+00:00",
          superseded_from: null, superseded_by_import: null, reviewer_valid_to: null, lines: 3, file_name: "elbkai-fcl-q4.xlsx" },
      ],
      retired_from: "2027-01-01",
      truncated: false,
    },
    ...over,
  };
}

/** Every key at any depth of a parsed value (what a component — and the browser — could receive). */
function keysDeep(x: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(x)) for (const v of x) keysDeep(v, out);
  else if (x && typeof x === "object") for (const [k, v] of Object.entries(x)) (out.add(k), keysDeep(v, out));
  return out;
}

const FACTS: ActivationFacts = {
  import_id: IMPORT_ID, status: "ready", blocking_codes: [], warning_codes: ["INGEST_HIDDEN_COLUMN_IGNORED", "INGEST_RATE_JUMP"],
  valid_froms: ["2027-01-01"], tariff_count: 1, issues_readable: true, diff_readable: true, tariffs_readable: true,
};

describe("Stage 2 — Δ% as the reviewer reads it (the database computes it; this only words it)", () => {
  const amount = (over: Partial<ChangeView>): ChangeView => ({ field: "rate", kind: "amount", delta_pct: null, direction: null, na: null, was: null, now: null, ...over });

  it("signs the server's one-decimal Δ% with a true minus, and never shows a rounded-away move as no move", () => {
    expect(formatDeltaPct(amount({ delta_pct: "5.3", direction: "up" }))).toBe("+5.3%");
    expect(formatDeltaPct(amount({ delta_pct: "-12.0", direction: "down" }))).toBe("−12.0%");
    expect(formatDeltaPct(amount({ delta_pct: "0.0", direction: "up" }))).toBe("+<0.1%");
    expect(formatDeltaPct(amount({ delta_pct: "0.0", direction: "down" }))).toBe("−<0.1%");
    expect(formatDeltaPct(amount({ delta_pct: "0.0", direction: "same" }))).toBe("0.0%");
    expect(formatDeltaPct(amount({ delta_pct: "150.0", direction: "up" }))).toBe("+150.0%");
  });

  it("says why there is no Δ% — never a number the database did not compute", () => {
    expect(formatDeltaPct(amount({ na: "added" }))).toBe("new");
    expect(formatDeltaPct(amount({ na: "removed" }))).toBe("removed");
    expect(formatDeltaPct(amount({ na: "currency_changed" }))).toBe("currency changed");
    expect(formatDeltaPct(amount({ na: "no_base" }))).toBe("no base");
    expect(formatDeltaPct(amount({ na: "not_numeric" }))).toBe("—");
    // a malformed pct (not the server's one-decimal form) is not shown as a figure
    expect(formatDeltaPct(amount({ delta_pct: "5.26", direction: "up" }))).toBe("—");
    expect(formatDeltaPct(amount({ delta_pct: "1900 USD", direction: "up" }))).toBe("—");
  });

  it("words terms as codes and structures as changed, without values", () => {
    expect(formatDeltaPct({ field: "currency", kind: "term", delta_pct: null, direction: null, na: null, was: "USD", now: "EUR" })).toBe("USD → EUR");
    expect(formatDeltaPct({ field: "basis", kind: "term", delta_pct: null, direction: null, na: null, was: null, now: "PER_TEU" })).toBe("? → PER_TEU");
    expect(formatDeltaPct({ field: "zone_rates", kind: "structure", delta_pct: null, direction: null, na: null, was: null, now: null })).toBe("changed");
    expect(formatDeltaPct({ field: null, kind: "other", delta_pct: null, direction: null, na: null, was: null, now: null })).toBe("changed");
  });
});

describe("Stage 2 — the report payload is an allowlist (no amount reaches a component, whatever the payload carries)", () => {
  it("parses rate_import_report's output into the review's view", () => {
    const v = parseImportReport(report())!;
    expect(v).not.toBeNull();
    expect(v).toMatchObject({ id: IMPORT_ID, status: "ready", file_name: "elbkai-fcl-q1.xlsx", mapping_id: "elbkai/fcl-wide", mapping_version: 2, issue_total: 3 });
    expect(v.chip).toEqual({ cls: "await", text: "Ready" });
    expect(v.warnings.map((g) => [g.code, g.items.map((i) => i.cell)])).toEqual([
      ["INGEST_NOTE_WITH_AMOUNT", ["FCL Q1!A14"]],
      ["INGEST_HIDDEN_COLUMN_IGNORED", ["FCL Q1!K5", null]],
    ]);
    expect(v.warnings[1]!.items[1]).toEqual({ cell: null, withheld: true });
    expect(v.blocking).toEqual([]);
    expect(v.reconciliation).toMatchObject({ source_rows: 10, mapped: 9, skipped: 1, rejected: 0, lines: 25, balanced: true });
    expect(v.tariffs).toEqual([{ id: "elbkai-fcl-q1", version: "m2-b27da82060d5", valid_from: "2027-01-01", valid_to: "2027-03-31", modes: ["FCL"], lines: 25, charges: 67 }]);
    expect(v.carriers[1]).toEqual({ mode: "FCL", carrier: "Hanse Ocean Carriers", charges: ["OF", "ETS"], included: ["BAF"], first_row: 9, last_row: 11 });
    expect(v.diff!.counts).toEqual({ ADDED: 1, REMOVED: 1, CHANGED: 3, VALIDITY_ONLY: 0, UNCHANGED: 4 });
    expect(v.diff!.rows_total).toBe(5);
    expect(v.diff!.row_counts).toEqual({ ADDED: 1, REMOVED: 1, CHANGED: 3, VALIDITY_ONLY: 0 });
    expect(v.diff!.coverage_total).toBe(7);
    expect("diff_hash" in v).toBe(false);
    expect(v.diff!.rows[0]).toMatchObject({ bucket: "CHANGED", charge: "OF", source_cell: "FCL Q1!G6", prev_cell: "FCL Q4!G6", max_abs_delta_pct: "5.3" });
    expect(v.diff!.rows[1]).toMatchObject({ source_cell: null, source_withheld: true });
    expect(v.diff!.rows[2]!.new_valid).toEqual({ from: "2027-01-01", to: null });
    expect(v.diff!.coverage).toHaveLength(3);
    expect(v.supersedes.snapshots.map((s) => [s.tariff_id, s.role])).toEqual([["elbkai-fcl-q1", "replaces"], ["elbkai-fcl-spot", "retires"]]);
    expect(v.facts).toEqual({ ...FACTS, warning_codes: ["INGEST_HIDDEN_COLUMN_IGNORED", "INGEST_NOTE_WITH_AMOUNT"] });
  });

  it("drops every money / raw key a payload might carry, at any depth — and their values", () => {
    const leaky = report({
      amount: "2950 USD",
      tariff: { lines: [{ charges: [{ rate: "2950" }] }] },
      import: { ...(report().import as object), rate: "2950", diff_hash: "d".repeat(64), activation: { snapshots: [{ content_hash: "x" }] } },
      issues: [{ code: "INGEST_RATE_JUMP", severity: "warn", cell: "FCL Q1!G6", cell_withheld: false, message: "rate 1900 → 2950" }],
      diff_rows: [{ ...(report().diff_rows as object[])[0], amount: "2950 USD", old: { amount: "1900 USD" }, new: { amount: "2950 USD" },
        changes: [{ field: "rate", kind: "amount", delta_pct: "5.3", direction: "up", na: null, was: "1900", now: "2950", old: "1900", new: "2950", delta: "1050" }] }],
      tariffs: [{ id: "t", version: "v", valid_from: "2027-01-01", valid_to: "2027-03-31", modes: ["FCL"], lines: 1, charges: 1, rate: "2950", buy: { minor: "295000" } }],
      supersedes: { snapshots: [{ ...(report().supersedes as { snapshots: object[] }).snapshots[0], tariff: { lines: [] }, provenance: {}, content_hash: "h", canonical_hash: "h" }], retired_from: null, truncated: false },
    });
    expect(forbiddenKeysIn(leaky).length).toBeGreaterThan(0); // the payload is leaky …
    const v = parseImportReport(leaky)!;
    expect(v).not.toBeNull();
    const keys = keysDeep(v);
    for (const k of FORBIDDEN_RATE_KEYS) expect(keys.has(k), `the parsed view carries the key "${k}"`).toBe(false);
    expect(forbiddenKeysIn(v)).toEqual([]); // … the view is not
    // and no stored amount survives as a value (term values of an amount change are dropped too)
    expect(JSON.stringify(v)).not.toMatch(/2950|1900|1050|295000/);
  });

  it("FORBIDDEN_RATE_KEYS names the money keys of the stored shapes (packages/rates DiffSide / DiffChange / ChargeWire)", () => {
    for (const k of ["amount", "rate", "min", "max", "delta", "old", "new", "buy", "sell", "minor", "message", "tariff", "provenance", "breaks", "bands", "zone_rates", "diff_hash"]) {
      expect(FORBIDDEN_RATE_KEYS).toContain(k);
    }
  });

  it("fails closed: unreadable issues, diff or tariffs make the import unactivatable — never shown as none", () => {
    const noIssues = parseImportReport(report({ issues: "nope" }))!;
    expect(noIssues.facts.issues_readable).toBe(false);
    expect(activationState(noIssues.facts, noIssues.facts.warning_codes, null).allowed).toBe(false);
    const noDiff = parseImportReport(report({ diff_counts: null }))!;
    expect(noDiff.diff).toBeNull();
    expect(activationState(noDiff.facts, noDiff.facts.warning_codes, null).allowed).toBe(false);
    const noTariffs = parseImportReport(report({ tariffs: [{ id: 3 }] }))!;
    expect(noTariffs.tariffs).toBeNull();
    expect(activationState(noTariffs.facts, noTariffs.facts.warning_codes, null).allowed).toBe(false);
    // a code list that does not parse blocks (it is what the database checks)
    expect(parseImportReport(report({ warning_codes: [7] }))!.facts.issues_readable).toBe(false);
    // a malformed diff row is dropped, the counts still say how many there are
    const oneBad = parseImportReport(report({ diff_rows: [{ bucket: "SIDEWAYS" }, ...(report().diff_rows as object[]).slice(1)] }))!;
    expect(oneBad.diff!.rows).toHaveLength(4);
    expect(parseImportReport(null)).toBeNull();
    expect(parseImportReport({ import: { id: "not-a-uuid" } })).toBeNull();
  });

  it("an unknown severity blocks (the database's rule, ASSUMPTIONS N1)", () => {
    const v = parseImportReport(report({ issues: [{ code: "INGEST_X", severity: "info", cell: null, cell_withheld: false }], blocking_codes: ["INGEST_X"], warning_codes: [] }))!;
    expect(v.blocking.map((g) => g.code)).toEqual(["INGEST_X"]);
    expect(v.facts.blocking_codes).toEqual(["INGEST_X"]);
  });

  it("carries the reviewer's act: who activated (with the codes and end date), or who rejected and why", () => {
    const act = parseImportReport(report({ import: { ...(report().import as object), status: "activated", activated_by_email: "r@x.test",
      activated_at: "2026-11-28T07:00:00+00:00", acknowledged_warning_codes: ["INGEST_NOTE_WITH_AMOUNT"], reviewer_valid_to: "2027-06-30" } }))!;
    expect(act.activation).toEqual({ by: "r@x.test", at: "2026-11-28T07:00:00+00:00", acknowledged: ["INGEST_NOTE_WITH_AMOUNT"], reviewer_valid_to: "2027-06-30" });
    expect(act.chip.text).toBe("Activated");
    const rej = parseImportReport(report({ import: { ...(report().import as object), status: "rejected", rejected_by_email: "r@x.test",
      rejected_at: "2026-11-28T07:00:00+00:00", rejection_reason: "wrong carrier sheet" } }))!;
    expect(rej.rejection).toEqual({ by: "r@x.test", at: "2026-11-28T07:00:00+00:00", reason: "wrong carrier sheet" });
  });
});

describe("Stage 2 — the row ribbon: one cell per source row", () => {
  const recon = (over: Record<string, unknown> = {}) => ({ sheet: "FCL Q1", table: 1, data_rows: 10, mapped: 9, skipped: 1, rejected: 0, lines: 25,
    skipped_by_reason: [["note", 1]] as [string, number][], rejected_by_code: [] as [string, number][], balanced: true, ...over });
  const mapped = [6, 7, 8, 9, 10, 11, 12, 13, 15].map((row) => ({ sheet: "FCL Q1", table: 1, row, lines: 3 }));
  const note = { code: "INGEST_NOTE_WITH_AMOUNT", severity: "warn" as const, cell: "FCL Q1!A14" };
  const header = { code: "INGEST_HIDDEN_COLUMN_IGNORED", severity: "warn" as const, cell: "FCL Q1!K5" };

  it("numbers every row: mapped rows from their lines' cells, a skipped row from the issue that names it", () => {
    const [t] = buildRibbon([recon()], mapped, [note, header]);
    expect(t!.cells).toHaveLength(10);
    expect(t!.exact).toBe(true);
    expect(t!.cells.map((c) => c.row)).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
    expect(t!.cells[8]).toEqual({ row: 14, kind: "skipped", label: "note", via: "FCL Q1!A14" });
    expect(t!.cells[0]).toEqual({ row: 6, kind: "mapped", lines: 3 });
  });

  it("a skipped row after the last mapped one is numbered too; a column-level issue (a header cell) never locates a row", () => {
    // Q2: rows 6–12 mapped, the note on row 13; the hidden column's header cell K5 sits just above the table
    const q2 = [6, 7, 8, 9, 10, 11, 12].map((row) => ({ sheet: "FCL Q2", table: 1, row, lines: 3 }));
    const [t] = buildRibbon([recon({ sheet: "FCL Q2", data_rows: 8, mapped: 7 })], q2,
      [{ code: "INGEST_NOTE_WITH_AMOUNT", severity: "warn", cell: "FCL Q2!A13" }, { code: "INGEST_HIDDEN_COLUMN_IGNORED", severity: "warn", cell: "FCL Q2!K5" }]);
    expect(t!.exact).toBe(true);
    expect(t!.cells.map((c) => c.row)).toEqual([6, 7, 8, 9, 10, 11, 12, 13]);
    expect(t!.cells.at(-1)).toEqual({ row: 13, kind: "skipped", label: "note", via: "FCL Q2!A13" });
    // the same sheet without the note's issue: two blocks fit (5–12 or 6–13), none is pinned — unnumbered
    const [u] = buildRibbon([recon({ sheet: "FCL Q2", data_rows: 8, mapped: 7 })], q2, [{ code: "INGEST_HIDDEN_COLUMN_IGNORED", severity: "warn", cell: "FCL Q2!K5" }]);
    expect(u!.exact).toBe(false);
  });

  it("when the issues do not account for every skipped or rejected row, those rows are shown without a number — never guessed", () => {
    const [t] = buildRibbon([recon({ data_rows: 11, skipped: 2, skipped_by_reason: [["note", 1], ["blank", 1]] })], mapped, [note]);
    expect(t!.cells).toHaveLength(11);
    expect(t!.exact).toBe(false);
    expect(t!.cells.filter((c) => c.row === null).map((c) => c.kind)).toEqual(["skipped", "skipped"]);
    expect(t!.cells.filter((c) => c.kind === "mapped").map((c) => c.row)).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 15]);
  });

  it("a rejected row is numbered by its blocking issue's cell; an issue outside the table's rows never numbers one", () => {
    const [t] = buildRibbon([recon({ skipped: 0, rejected: 1, skipped_by_reason: [], rejected_by_code: [["INGEST_UNKNOWN_PLACE", 1]] })], mapped,
      [{ code: "INGEST_UNKNOWN_PLACE", severity: "block", cell: "FCL Q1!C14" }, { code: "INGEST_UNKNOWN_PLACE", severity: "block", cell: "FCL Q1!C40" }]);
    expect(t!.cells[8]).toEqual({ row: 14, kind: "rejected", label: "INGEST_UNKNOWN_PLACE", via: "FCL Q1!C14" });
  });

  it("without the lines' cells (an import stored before 0038) every row is a cell, unnumbered", () => {
    const [t] = buildRibbon([recon()], [], [note]);
    expect(t!.cells).toHaveLength(10);
    expect(t!.cells.every((c) => c.row === null)).toBe(true);
    expect(t!.cells.filter((c) => c.kind === "mapped")).toHaveLength(9);
  });

  it("two tables on one sheet keep their own rows (the line id names the table)", () => {
    const two = buildRibbon([recon({ data_rows: 2, mapped: 2, skipped: 0, skipped_by_reason: [] }), recon({ table: 2, data_rows: 1, mapped: 1, skipped: 0, skipped_by_reason: [] })],
      [{ sheet: "FCL Q1", table: 1, row: 6, lines: 1 }, { sheet: "FCL Q1", table: 1, row: 7, lines: 1 }, { sheet: "FCL Q1", table: 2, row: 30, lines: 2 }], []);
    expect(two.map((t) => t.cells.map((c) => c.row))).toEqual([[6, 7], [30]]);
  });

  it("a table too long for a ribbon becomes a proportional bar (counts only)", () => {
    const [t] = buildRibbon([recon({ data_rows: RIBBON_MAX_CELLS + 1, mapped: RIBBON_MAX_CELLS, skipped: 1 })], [], []);
    expect(t!.compact).toBe(true);
    expect(t!.cells).toEqual([]);
  });
});

describe("Stage 2 review fix — the diff pages through the server", () => {
  it("reads the bucket, offset and lane cap from the URL — untrusted, so anything else is the first page of all rows", () => {
    expect(diffQuery({})).toEqual({ bucket: "all", offset: 0, limit: DIFF_FIRST_ROWS, lanes: LANES_FIRST });
    expect(diffQuery({ b: "removed" })).toEqual({ bucket: "removed", offset: 0, limit: DIFF_FIRST_ROWS, lanes: LANES_FIRST });
    expect(diffQuery({ b: "changed", rows: "all", o: "200" })).toEqual({ bucket: "changed", offset: 200, limit: DIFF_PAGE_ROWS, lanes: LANES_FIRST });
    expect(diffQuery({ lanes: "all" }).lanes).toBe(LANES_ALL);
    for (const bad of [{ b: "SIDEWAYS" }, { o: "-5" }, { o: "1e9" }, { o: "abc" }, { b: ["removed", "added"] }]) {
      const q = diffQuery(bad as Record<string, string | string[] | undefined>);
      expect(q.offset).toBe(0);
      expect(["all", "removed"]).toContain(q.bucket);
    }
    expect(diffQuery({ b: ["removed", "added"] }).bucket).toBe("removed");
  });

  it("pages a bucket's rows: the range shown and the previous / next offsets, from the server's total", () => {
    expect(diffPager(67, 0, DIFF_FIRST_ROWS)).toEqual({ from: 1, to: 12, prev: null, next: 12 });
    expect(diffPager(67, 12, 50)).toEqual({ from: 13, to: 62, prev: 0, next: 62 });
    expect(diffPager(67, 62, 50)).toEqual({ from: 63, to: 67, prev: 12, next: null });
    expect(diffPager(0, 0, 12)).toEqual({ from: 0, to: 0, prev: null, next: null });
  });

  it("every REMOVED row is reachable: the removed bucket's pages cover its server count", () => {
    const total = 15;
    const seen: number[] = [];
    for (let o: number | null = 0; o !== null; o = diffPager(total, o, 4).next) {
      const pg = diffPager(total, o, 4);
      for (let i = pg.from; i <= pg.to; i++) seen.push(i);
    }
    expect(seen).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
  });
});

describe("Stage 2 — what activation supersedes, per tariff", () => {
  it("before activation: each tariff with the snapshot it replaces; the mapping's other active snapshots retire from the earliest start", () => {
    const v = parseImportReport(report())!;
    const s = supersessionRows(v);
    expect(s.rows.map((r) => [r.head.id, r.replaces?.version ?? null, r.written])).toEqual([["elbkai-fcl-q1", "m1-aaaa", null]]);
    expect(s.retired.map((x) => x.tariff_id)).toEqual(["elbkai-fcl-spot"]);
    expect(s.retiredFrom).toBe("2027-01-01");
  });

  it("after activation: the snapshot each tariff wrote and the one it replaced", () => {
    const base = report().supersedes as { snapshots: Record<string, unknown>[] };
    const v = parseImportReport(report({
      import: { ...(report().import as object), status: "activated", activated_by_email: "r@x.test", activated_at: "2026-11-28T07:00:00+00:00", acknowledged_warning_codes: [] },
      supersedes: { snapshots: [
        { ...base.snapshots[0], role: "replaced", status: "superseded", superseded_from: "2027-01-01", superseded_by_import: IMPORT_ID },
        { ...base.snapshots[0], role: "written", id: SNAP(3), import_id: IMPORT_ID, version: "m2-b27da82060d5" },
      ], retired_from: null, truncated: false },
    }))!;
    const s = supersessionRows(v);
    expect(s.rows.map((r) => [r.replaces?.version, r.written?.version])).toEqual([["m1-aaaa", "m2-b27da82060d5"]]);
    expect(s.retiredFrom).toBeNull();
  });
});

describe("Stage 2 — viewers read; only reviewers and owners act", () => {
  it("a pending import is actionable for a reviewer or owner and read-only for a viewer or a user with no role", () => {
    expect(reviewMode("reviewer", "ready")).toBe("act");
    expect(reviewMode("owner", "blocked")).toBe("act");
    expect(reviewMode("viewer", "ready")).toBe("read-only");
    expect(reviewMode(null, "ready")).toBe("read-only");
  });
  it("an import that is no longer pending is closed for everyone", () => {
    for (const status of ["activated", "superseded", "rejected"]) {
      expect(reviewMode("owner", status)).toBe("closed");
      expect(reviewMode("viewer", status)).toBe("closed");
    }
    expect(reviewMode("reviewer", "draft")).toBe("read-only");
  });
});

describe("P2a final review — what the Activate panel says activation does (activate_rate_import, 0038–0039)", () => {
  it("the reviewer's end date fills only the open-ended end dates; an end the sheet states is kept", () => {
    const note = endDateNote({ min: "2026-12-01", max: "2028-01-05" });
    expect(note).toMatch(/fills only the open-ended end dates/);
    expect(note).toMatch(/an end the sheet states is kept/);
    expect(note).not.toMatch(/replaces every tariff/i);
    expect(note).toContain("Between 2026-12-01 and 2028-01-05");
  });

  it("activating retires the mapping's whole active set, by name — the set the preview lists", () => {
    const note = supersessionNote("sup/linkport");
    expect(note).toMatch(/the whole active set of mapping sup\/linkport/);
    expect(note).toMatch(/listed above/);
    expect(note).toMatch(/same tariff id.*from that tariff's start date/);
    expect(note).toMatch(/every other one from this import's earliest start/);
  });
});

describe("P2a C3 — when Activate is enabled (the same rule in the browser and the server action)", () => {
  it("is disabled until every warning code is acknowledged, then sends exactly the import's warning codes", () => {
    expect(activationState(FACTS, [], null)).toMatchObject({ allowed: false, request: null });
    expect(activationState(FACTS, [], null).reasons.join(" ")).toMatch(/acknowledge.*2 warnings/i);
    expect(activationState(FACTS, ["INGEST_RATE_JUMP"], null).reasons.join(" ")).toMatch(/acknowledge.*1 warning\b/i);
    const ok = activationState(FACTS, ["INGEST_RATE_JUMP", "INGEST_HIDDEN_COLUMN_IGNORED", "INGEST_FORGED"], null);
    expect(ok).toMatchObject({ allowed: true, reasons: [], needs_end_date: false });
    expect(ok.request).toEqual({ importId: IMPORT_ID, codes: ["INGEST_HIDDEN_COLUMN_IGNORED", "INGEST_RATE_JUMP"], validTo: null });
  });

  it("each acknowledgement counts on its own: one of two leaves Activate locked", () => {
    expect(activationState(FACTS, ["INGEST_HIDDEN_COLUMN_IGNORED"], null)).toMatchObject({ allowed: false, request: null });
    expect(activationState(FACTS, ["INGEST_HIDDEN_COLUMN_IGNORED"], null).left).toBe(1);
    expect(activationState(FACTS, ["INGEST_HIDDEN_COLUMN_IGNORED", "INGEST_RATE_JUMP"], null).left).toBe(0);
  });

  it("an import without warnings activates with an empty acknowledgement", () => {
    expect(activationState({ ...FACTS, warning_codes: [] }, [], null).request).toEqual({ importId: IMPORT_ID, codes: [], validTo: null });
  });

  it("is disabled while any issue other than INGEST_UFN blocks — an end date never unblocks it", () => {
    const blocked = { ...FACTS, status: "blocked", warning_codes: [], blocking_codes: ["INGEST_UFN", "INGEST_UNKNOWN_PLACE"] };
    const state = activationState(blocked, [], "2027-02-28");
    expect(state.allowed).toBe(false);
    expect(state.reasons.join(" ")).toMatch(/blocking issues (above|below) \(1 kind\)/i);
    expect(activationState(blocked, [], null).reasons.join(" ")).not.toMatch(/end date/i);
    expect(activationState({ ...blocked, blocking_codes: ["INGEST_NO_VALIDITY"] }, [], "2027-02-28").allowed).toBe(false);
  });

  it("INGEST_UFN alone: asks for an end date, and activates with a valid one", () => {
    const ufn = { ...FACTS, status: "blocked", warning_codes: [], blocking_codes: ["INGEST_UFN"], valid_froms: ["2026-12-01"] };
    const none = activationState(ufn, [], null);
    expect(none).toMatchObject({ allowed: false, needs_end_date: true, end_date_bounds: { min: "2026-12-01", max: "2028-01-05" } });
    expect(none.reasons.join(" ")).toMatch(/end date/i);
    expect(activationState(ufn, [], "2028-01-06").allowed).toBe(false);
    expect(activationState(ufn, [], "2027-02-28").request).toEqual({ importId: IMPORT_ID, codes: [], validTo: "2027-02-28" });
  });

  it("an end date is never sent for an import that states its validity (the database refuses it)", () => {
    expect(activationState({ ...FACTS, warning_codes: [] }, [], "2027-02-28").request).toEqual({ importId: IMPORT_ID, codes: [], validTo: null });
  });

  it("is disabled for an import that is not ready or blocked, or carries no tariffs", () => {
    for (const status of ["draft", "activated", "superseded", "rejected"]) {
      expect(activationState({ ...FACTS, status, warning_codes: [] }, [], null).allowed).toBe(false);
    }
    expect(activationState({ ...FACTS, warning_codes: [], tariff_count: 0 }, [], null).allowed).toBe(false);
    expect(activationState({ ...FACTS, warning_codes: [], tariffs_readable: false }, [], null).allowed).toBe(false);
  });
});

describe("P2a C3 — the reviewer's end date for an open-ended (UFN) validity", () => {
  it("lies between the latest tariff start and 400 days after the earliest (proof p2a_rate_import_activate.sql)", () => {
    expect(reviewerValidToBounds(["2026-12-01"])).toEqual({ min: "2026-12-01", max: "2028-01-05" });
    expect(reviewerValidToBounds(["2027-01-15", "2026-12-01"])).toEqual({ min: "2027-01-15", max: "2028-01-05" });
    expect(reviewerValidToBounds([])).toBeNull();
  });

  it("accepts a calendar date inside the bounds and explains anything else", () => {
    const froms = ["2026-12-01"];
    expect(checkReviewerValidTo(froms, "2026-12-01")).toBeNull();
    expect(checkReviewerValidTo(froms, "2028-01-05")).toBeNull();
    expect(checkReviewerValidTo(froms, "2028-01-06")).toMatch(/at most 400 days/i);
    expect(checkReviewerValidTo(froms, "2026-11-30")).toMatch(/before/i);
    for (const bad of ["", "2027-02-30", "2027-2-3", "28/02/2027", "2027-02-28T00:00:00Z"]) {
      expect(checkReviewerValidTo(froms, bad)).toMatch(/calendar date/i);
    }
    expect(checkReviewerValidTo(["2026-01-01", "2027-06-01"], "2027-06-01")).toMatch(/no end date fits/i);
  });

  it("agrees with packages/rates checkReviewerValidTo for one tariff (apps/web carries no runtime cross-package import)", () => {
    const from = "2026-12-01";
    for (const to of ["2026-11-30", "2026-12-01", "2027-02-28", "2027-12-31", "2028-01-05", "2028-01-06", "2027-02-29", "nope"]) {
      expect(checkReviewerValidTo([from], to) === null).toBe(ratesCheckReviewerValidTo(from, to) === null);
    }
  });
});

// ── data access: the read RPCs (0042), through a recording fake ──────────────────────────────────
function fakeRpcReader(respond: (fn: string, args: Record<string, unknown>) => { data?: unknown; error?: unknown }) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const client: RpcReader = {
    rpc: (fn, args = {}) => {
      calls.push({ fn, args });
      return Promise.resolve({ data: null, error: null, ...respond(fn, args) });
    },
  };
  return { client, calls };
}
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const listItem = (id: string, created_at = "2026-11-27T10:00:00+00:00", over: Record<string, unknown> = {}) => ({
  id, status: "ready", file_name: `${id}.xlsx`, mapping_id: "elbkai/fcl-wide", mapping_version: 2, created_at, activated_at: null,
  blocking: 0, warnings: 2, diff_counts: { ADDED: 67, REMOVED: 0, CHANGED: 0, VALIDITY_ONLY: 0, UNCHANGED: 0 },
  tariffs: 1, lines: 25, valid_from: "2027-01-01", valid_to: "2027-03-31", ...over,
});

describe("Stage 2 — the imports list (rate_import_list, keyset-paged)", () => {
  it("reads the newest page first through the RPC, with the database's counts", async () => {
    const f = fakeRpcReader(() => ({ data: [listItem(uuid(2)), listItem(uuid(1), "2026-11-26T10:00:00+00:00", { status: "blocked", blocking: 1, diff_counts: null })] }));
    const page = await listRateImports(f.client);
    expect(f.calls).toEqual([{ fn: "rate_import_list", args: { p_limit: IMPORT_PAGE_SIZE } }]);
    expect(page.items.map((i) => [i.id, i.chip.text, i.blocking, i.warnings, i.lines])).toEqual([[uuid(2), "Ready", 0, 2, 25], [uuid(1), "Blocked", 1, 2, 25]]);
    expect(page.items[1]!.diff).toBeNull();
    expect(page.hasMore).toBe(false);
    expect(forbiddenKeysIn(page)).toEqual([]);
  });

  it("an older page passes the cursor; a newer page reads ascending and is shown newest first; a malformed cursor reads the first page", async () => {
    const cursor = `2026-11-27T10:00:00.000Z_${uuid(5)}`;
    const f = fakeRpcReader(() => ({ data: [] }));
    await listRateImports(f.client, { after: cursor, page: 1 });
    await listRateImports(f.client, { before: cursor, page: 2 });
    await listRateImports(f.client, { after: "garbage" });
    expect(f.calls.map((c) => c.args)).toEqual([
      { p_limit: IMPORT_PAGE_SIZE, p_older_ts: "2026-11-27T10:00:00.000Z", p_older_id: uuid(5) },
      { p_limit: IMPORT_PAGE_SIZE, p_newer_ts: "2026-11-27T10:00:00.000Z", p_newer_id: uuid(5) },
      { p_limit: IMPORT_PAGE_SIZE },
    ]);
    const asc = fakeRpcReader(() => ({ data: [listItem(uuid(6), "2026-11-28T10:00:00+00:00"), listItem(uuid(7), "2026-11-29T10:00:00+00:00")] }));
    const page = await listRateImports(asc.client, { before: cursor, page: 2 });
    expect(page.items.map((i) => i.id)).toEqual([uuid(7), uuid(6)]);
  });

  it("a full page plus the probe row says there is an older page", async () => {
    const rows = Array.from({ length: IMPORT_PAGE_SIZE + 1 }, (_, n) => listItem(uuid(100 - n)));
    const page = await listRateImports(fakeRpcReader(() => ({ data: rows })).client);
    expect(page.items).toHaveLength(IMPORT_PAGE_SIZE);
    expect(page.hasMore).toBe(true);
    expect(page.older).toMatch(new RegExp(`_${uuid(100 - IMPORT_PAGE_SIZE + 1)}$`));
  });

  it("an RPC error is thrown, never rendered as an empty list; an item that does not parse is dropped", async () => {
    await expect(listRateImports(fakeRpcReader(() => ({ error: { code: "QA403" } })).client)).rejects.toEqual({ code: "QA403" });
    const page = await listRateImports(fakeRpcReader(() => ({ data: [{ id: "x" }, listItem(uuid(1))] })).client);
    expect(page.items.map((i) => i.id)).toEqual([uuid(1)]);
  });

  it("diffSummary reads the counts in plain words", () => {
    expect(diffSummary({ ADDED: 1, REMOVED: 1, CHANGED: 2, VALIDITY_ONLY: 0, UNCHANGED: 3 })).toBe("2 changed · 1 added · 1 removed · 3 unchanged");
    expect(diffSummary({ ADDED: 0, REMOVED: 0, CHANGED: 0, VALIDITY_ONLY: 0, UNCHANGED: 0 })).toBe("no changes");
    expect(diffSummary(null)).toBe("—");
  });
});

describe("Stage 2 — one import's report and the snapshots (rate_import_report / rate_snapshot_list)", () => {
  it("reads one import through the RPC; a non-uuid never reaches it; another tenant's (QA404) reads as not found", async () => {
    const f = fakeRpcReader(() => ({ data: report() }));
    expect((await getRateImport(f.client, IMPORT_ID))!.id).toBe(IMPORT_ID);
    await getRateImport(f.client, IMPORT_ID, { bucket: "removed", offset: 100, limit: DIFF_PAGE_ROWS, lanes: LANES_ALL });
    expect(f.calls).toEqual([
      { fn: "rate_import_report", args: { p_import_id: IMPORT_ID, p_bucket: "all", p_offset: 0, p_limit: DIFF_FIRST_ROWS, p_lanes: LANES_FIRST } },
      { fn: "rate_import_report", args: { p_import_id: IMPORT_ID, p_bucket: "removed", p_offset: 100, p_limit: DIFF_PAGE_ROWS, p_lanes: LANES_ALL } },
    ]);
    const none = fakeRpcReader(() => ({ data: report() }));
    expect(await getRateImport(none.client, "../etc")).toBeNull();
    expect(none.calls).toEqual([]);
    expect(await getRateImport(fakeRpcReader(() => ({ error: { code: "QA404" } })).client, IMPORT_ID)).toBeNull();
    await expect(getRateImport(fakeRpcReader(() => ({ error: { code: "QA401" } })).client, IMPORT_ID)).rejects.toEqual({ code: "QA401" });
  });

  it("groups the snapshots by mode (a multi-mode tariff under each), active first, and says when there are more", async () => {
    const s = (n: number, modes: string[], status = "active") => ({ id: SNAP(n), import_id: SNAP(90), tariff_id: `t${n}`, version: "v1", modes,
      valid_from: "2027-01-01", valid_to: "2027-03-31", status, activated_by_email: "r@x.test", activated_at: "2026-11-28T07:00:00+00:00",
      superseded_from: null, superseded_by_import: null, reviewer_valid_to: null, lines: 4, file_name: "f.xlsx",
      tariff: { lines: [{ charges: [{ rate: "2950" }] }] } });
    const f = fakeRpcReader(() => ({ data: { snapshots: [s(1, ["FCL"]), s(2, ["LTL", "FTL"]), s(3, ["FCL"], "superseded")], truncated: true } }));
    const view = await listSnapshots(f.client);
    expect(f.calls).toEqual([{ fn: "rate_snapshot_list", args: { p_limit: SNAPSHOT_LIMIT } }]);
    expect(view.groups.map((g) => [g.mode, g.snapshots.map((x) => x.tariff_id)])).toEqual([["FCL", ["t1", "t3"]], ["LTL", ["t2"]], ["FTL", ["t2"]]]);
    expect(view.truncated).toBe(true);
    expect(view.groups[0]!.snapshots[0]!.chip).toEqual({ cls: "sent", text: "Active" });
    expect(JSON.stringify(view)).not.toMatch(/2950/);
    expect(forbiddenKeysIn(view)).toEqual([]);
  });

  it("counts the imports awaiting a decision (rate_imports_pending); an error reads as no count, never a crash", async () => {
    expect(await countPendingImports(fakeRpcReader(() => ({ data: 2 })).client)).toBe(2);
    expect(await countPendingImports(fakeRpcReader(() => ({ error: { code: "QA403" } })).client)).toBeNull();
    expect(await countPendingImports(fakeRpcReader(() => ({ data: "2" })).client)).toBeNull();
  });
});

function fakeRpc(error: unknown = null) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const client = { rpc: (fn: string, args: Record<string, unknown>) => (calls.push({ fn, args }), Promise.resolve({ error })) };
  return { client: client as RpcCaller, calls };
}

describe("P2a C3 — the reviewer's act goes through the RPCs only", () => {
  it("activate sends the import id and the acknowledged codes; the end date only when there is one", async () => {
    const f = fakeRpc();
    await activateRateImport(f.client, { importId: IMPORT_ID, codes: ["INGEST_RATE_JUMP"], validTo: null });
    await activateRateImport(f.client, { importId: IMPORT_ID, codes: [], validTo: "2027-02-28" });
    expect(f.calls).toEqual([
      { fn: "activate_rate_import", args: { p_import_id: IMPORT_ID, p_acknowledged_warning_codes: ["INGEST_RATE_JUMP"] } },
      { fn: "activate_rate_import", args: { p_import_id: IMPORT_ID, p_acknowledged_warning_codes: [], p_reviewer_valid_to: "2027-02-28" } },
    ]);
  });

  it("reject sends the reason; an RPC error is thrown, never swallowed", async () => {
    const f = fakeRpc();
    await rejectRateImport(f.client, IMPORT_ID, "wrong carrier");
    expect(f.calls).toEqual([{ fn: "reject_rate_import", args: { p_import_id: IMPORT_ID, p_reason: "wrong carrier" } }]);
    await expect(rejectRateImport(fakeRpc({ code: "23514" }).client, IMPORT_ID, "x")).rejects.toEqual({ code: "23514" });
    await expect(activateRateImport(fakeRpc({ code: "QA409" }).client, { importId: IMPORT_ID, codes: [], validTo: null })).rejects.toEqual({ code: "QA409" });
  });

  it("a rejection needs a reason of 1–1000 characters (the RPC's rule), trimmed", () => {
    expect(rejectionReason("  wrong carrier \n")).toEqual({ ok: true, reason: "wrong carrier" });
    expect(rejectionReason("   ")).toMatchObject({ ok: false, message: expect.stringMatching(/reason/i) });
    expect(rejectionReason("é".repeat(1000))).toMatchObject({ ok: true });
    expect(rejectionReason("x".repeat(1001))).toMatchObject({ ok: false, message: expect.stringMatching(/1000/) });
  });
});
