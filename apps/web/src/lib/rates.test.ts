import { describe, it, expect } from "vitest";
import {
  buildImportView,
  activationState,
  reviewerValidToBounds,
  checkReviewerValidTo,
  listRateImports,
  diffSummary,
  getRateImport,
  relatedSnapshots,
  listSnapshots,
  activateRateImport,
  rejectRateImport,
  rejectionReason,
  endDateNote,
  supersessionNote,
  IMPORT_PAGE_SIZE,
  MAPPING_IMPORT_LIMIT,
  SNAPSHOT_LIMIT,
  type RawImportRow,
  type ActivationFacts,
} from "./rates.js";
import type { RequestsReader } from "./dashboard.js";
import type { RpcCaller } from "./approve.js";
import { diffTariffs } from "../../../../packages/rates/src/diff.js";
import { checkReviewerValidTo as ratesCheckReviewerValidTo } from "../../../../packages/rates/src/validate.js";
import type { TariffWire, RateLineWire } from "../../../../packages/core/src/tariff/model.js";

const IMPORT_ID = "6f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f";

/** One FCL line with a single ocean-freight charge — enough for the diff (packages/rates diffTariffs). */
function line(id: string, origin: string, destination: string, equipment: string, rate: string): RateLineWire {
  return {
    id, offer_id: "o1", mode: "FCL", carrier: "Northwind Lines", origin: { unlocode: origin }, destination: { unlocode: destination },
    equipment, priority: 0, price_kind: "BUY", source_ref: `fcl-q1.xlsx!${id}`,
    charges: [{ id: "OF", code: "OF", description: "Ocean freight", category: "FREIGHT", basis: "PER_CONTAINER", rate, currency: "USD" }],
  };
}
function tariff(version: string, validFrom: string, validTo: string, lines: RateLineWire[]): TariffWire {
  return { id: "elbkai-fcl", tenant_id: "t1", version, source: { kind: "sheet", ref: "test" }, valid_from: validFrom, valid_to: validTo, port_groups: {}, lines };
}
const PREVIOUS = tariff("2026-Q4", "2026-10-01", "2026-12-31", [
  line("a", "CNSHA", "DEHAM", "22G1", "3000"),
  line("b", "CNSHA", "DEHAM", "45G1", "4000"),
  line("c", "CNNGB", "NLRTM", "22G1", "2000"),
]);
const NEXT = tariff("2027-Q1", "2027-01-01", "2027-03-31", [
  line("a", "CNSHA", "DEHAM", "22G1", "3900"), // +30 %
  line("b", "CNSHA", "DEHAM", "45G1", "3800"), // −5 %
  line("d", "SGSIN", "NLRTM", "22G1", "2500"), // added; CNNGB → NLRTM dropped
]);
/** The diff exactly as packages/rates produces it — what the upload path stores in rate_imports.diff. */
const REAL_DIFF = diffTariffs([PREVIOUS], [NEXT]);

const HEADS = [{ id: "elbkai-fcl", version: "2027-Q1", valid_from: "2027-01-01", valid_to: "2027-03-31", modes: ["FCL"], lines: 3 }];

function raw(over: Partial<RawImportRow> = {}): RawImportRow {
  return {
    id: IMPORT_ID,
    status: "ready",
    file_name: "elbkai-fcl-q1.xlsx",
    file_sha256: "a".repeat(64),
    mapping_id: "elbkai/meridian-fcl",
    mapping_version: 4,
    created_at: "2026-11-27T10:00:00+00:00",
    created_by: "rates-cli",
    issues: [],
    reconciliation: { source_rows: 3, mapped: 3, skipped: 0, rejected: 0, lines: 3 },
    diff: REAL_DIFF,
    diff_hash: "b".repeat(64),
    import_tariff_heads: HEADS,
    acknowledged_warning_codes: null,
    reviewer_valid_to: null,
    activated_by_email: null,
    activated_at: null,
    rejected_by_email: null,
    rejected_at: null,
    rejection_reason: null,
    superseded_at: null,
    ...over,
  };
}

describe("P2a C3 — an import's report as the reviewer sees it", () => {
  it("splits issues into blocking and warnings, grouped by code, each with its label and source cell", () => {
    const view = buildImportView(raw({
      status: "blocked",
      issues: [
        { code: "INGEST_UNKNOWN_PLACE", severity: "block", message: "place 'Ningbo*' is not a code, alias or group", cell: "Rates!B7" },
        { code: "INGEST_UNKNOWN_PLACE", severity: "block", message: "place 'Shekou (2)' is not a code, alias or group", cell: "Rates!B9" },
        { code: "INGEST_UFN", severity: "block", message: "valid until further notice", cell: "Rates!A2" },
        { code: "INGEST_NOTE_WITH_AMOUNT", severity: "warn", message: "note states USD 300", cell: "Rates!A14" },
      ],
    }));
    expect(view.blocking.map((g) => [g.code, g.items.map((i) => i.cell)])).toEqual([
      ["INGEST_UNKNOWN_PLACE", ["Rates!B7", "Rates!B9"]],
      ["INGEST_UFN", ["Rates!A2"]],
    ]);
    expect(view.blocking[0]!.label).toMatch(/unknown place/i);
    expect(view.blocking[0]!.items[0]!.message).toBe("place 'Ningbo*' is not a code, alias or group");
    expect(view.warnings.map((g) => g.code)).toEqual(["INGEST_NOTE_WITH_AMOUNT"]);
    expect(view.warnings[0]!.items[0]!.cell).toBe("Rates!A14");
    expect(view.facts.blocking_codes).toEqual(["INGEST_UFN", "INGEST_UNKNOWN_PLACE"]);
    expect(view.facts.warning_codes).toEqual(["INGEST_NOTE_WITH_AMOUNT"]);
  });

  it("an issue whose severity is not exactly 'warn' blocks — fail closed, as the database decides (ASSUMPTIONS N1)", () => {
    const view = buildImportView(raw({ issues: [{ code: "INGEST_ODD", severity: "Warn" }, { code: "INGEST_ODDER" }] }));
    expect(view.blocking.map((g) => g.code)).toEqual(["INGEST_ODD", "INGEST_ODDER"]);
    expect(view.warnings).toEqual([]);
    expect(view.blocking[0]!.items[0]).toEqual({ message: null, cell: null });
  });

  it("unreadable issues block activation instead of being shown as none", () => {
    for (const issues of [null, { code: "X" }, [{ severity: "warn" }], ["INGEST_UFN"]]) {
      const view = buildImportView(raw({ issues }));
      expect(view.facts.issues_readable).toBe(false);
      expect(activationState(view.facts, [], null).allowed).toBe(false);
    }
  });

  it("reads the stored diff exactly as packages/rates writes it: buckets, old → new, Δ, Δ% and lane coverage", () => {
    const view = buildImportView(raw());
    const diff = view.diff!;
    expect(diff.counts).toEqual(REAL_DIFF.counts);
    expect(diff.rows.map((r) => [r.bucket, r.key_text])).toEqual(REAL_DIFF.rows.map((r) => [r.bucket, r.key_text]));
    const jump = diff.rows[0]!;
    expect(jump.bucket).toBe("CHANGED");
    expect(jump.old?.amount).toBe("3000 USD");
    expect(jump.new?.amount).toBe("3900 USD");
    expect(jump.changes).toEqual([{ field: "rate", old: "3000", new: "3900", delta: "900", delta_pct: expect.stringMatching(/^30(\.0+)?$/) }]);
    expect(diff.coverage.map((c) => [c.origin, c.destination, c.status]).sort()).toEqual([
      ["CNNGB", "NLRTM", "dropped"],
      ["CNSHA", "DEHAM", "kept"],
      ["SGSIN", "NLRTM", "added"],
    ]);
    expect(diff.coverage.find((c) => c.status === "kept")).toMatchObject({ before: ["22G1", "45G1"], after: ["22G1", "45G1"] });
    expect(view.facts.diff_readable).toBe(true);
  });

  it("sorts diff rows by |Δ%| (largest first, exact decimals, none last) whatever order they were stored in", () => {
    const row = (key: string, bucket: string, pcts: (string | null)[]) => ({
      bucket, key_text: key, old: null, new: null, max_abs_delta_pct: null,
      changes: pcts.map((p) => ({ field: "rate", old: "1", new: "2", delta: "1", delta_pct: p })),
    });
    const diff = {
      counts: { ADDED: 1, REMOVED: 0, CHANGED: 4, VALIDITY_ONLY: 0, UNCHANGED: 2 },
      coverage: [],
      rows: [
        row("added", "ADDED", []),
        row("small", "CHANGED", ["12.00"]),
        row("drop", "CHANGED", ["-45.50"]),
        row("huge", "CHANGED", ["100000000000000000.01"]),
        row("mixed", "CHANGED", ["3", "-99.99"]),
      ],
    };
    const view = buildImportView(raw({ diff }));
    expect(view.diff!.rows.map((r) => [r.key_text, r.max_abs_delta_pct])).toEqual([
      ["huge", "100000000000000000.01"],
      ["mixed", "99.99"],
      ["drop", "45.50"],
      ["small", "12.00"],
      ["added", null],
    ]);
  });

  it("an open-ended (UFN) tariff's diff stays readable: its sides carry no valid_to", () => {
    const { valid_to: _none, ...open } = tariff("2026-12", "2026-12-01", "unused", [line("a", "CNSHA", "DEHAM", "22G1", "2950")]);
    const diff = JSON.parse(JSON.stringify(diffTariffs([], [open as TariffWire]))) as unknown;
    const view = buildImportView(raw({ status: "blocked", issues: [{ code: "INGEST_UFN", severity: "block" }], diff }));
    expect(view.diff?.rows[0]?.new).toMatchObject({ amount: "2950 USD", valid_from: "2026-12-01", valid_to: null });
    expect(view.facts.diff_readable).toBe(true);
  });

  it("a UFN side the producer sends as valid_to: null reads as open-ended; any other non-date is unreadable", () => {
    const { valid_to: _none, ...open } = tariff("2026-12", "2026-12-01", "unused", [line("a", "CNSHA", "DEHAM", "22G1", "2950")]);
    const diff = JSON.parse(JSON.stringify(diffTariffs([], [open as TariffWire]))) as { rows: { new: Record<string, unknown> }[] };
    diff.rows[0]!.new.valid_to = null; // DiffSide.valid_to: string | null (packages/rates, P2a review)
    const view = buildImportView(raw({ status: "blocked", issues: [{ code: "INGEST_UFN", severity: "block" }], diff }));
    expect(view.diff?.rows[0]?.new).toMatchObject({ valid_from: "2026-12-01", valid_to: null });
    expect(view.facts.diff_readable).toBe(true);
    diff.rows[0]!.new.valid_to = 20270228;
    expect(buildImportView(raw({ diff })).facts.diff_readable).toBe(false);
  });

  it("a diff that is not in the report shape is unreadable — and an unreadable diff cannot be activated", () => {
    for (const diff of [{}, { added: ["elbkai-fcl"], removed: [], changed: [] }, { ...REAL_DIFF, rows: [{ bucket: "CHANGED" }] }, { ...REAL_DIFF, counts: { ADDED: "1" } }]) {
      const view = buildImportView(raw({ diff }));
      expect(view.diff).toBeNull();
      expect(view.facts.diff_readable).toBe(false);
      expect(activationState(view.facts, [], null).reasons.join(" ")).toMatch(/diff could not be read/i);
    }
  });

  it("reconciliation: per-table outcomes (packages/rates TableReconciliation) add up to totals", () => {
    const table = (sheet: string, data_rows: number, mapped: number, skipped: number, rejected: number) => ({
      sheet, table: 1, data_rows, mapped, skipped, rejected, lines: mapped * 3,
      skipped_by_reason: skipped ? { note: skipped } : {}, rejected_by_code: rejected ? { INGEST_UNKNOWN_PLACE: rejected } : {},
      balanced: mapped + skipped + rejected === data_rows,
    });
    const view = buildImportView(raw({ reconciliation: { tables: [table("FCL Q1", 9, 8, 1, 0), table("LCL", 4, 2, 0, 2)] } }));
    expect(view.reconciliation).toMatchObject({ source_rows: 13, mapped: 10, skipped: 1, rejected: 2, lines: 30, balanced: true });
    expect(view.reconciliation!.tables.map((t) => [t.sheet, t.skipped_by_reason, t.rejected_by_code])).toEqual([
      ["FCL Q1", [["note", 1]], []],
      ["LCL", [], [["INGEST_UNKNOWN_PLACE", 2]]],
    ]);
  });

  it("reconciliation: a totals object reads too, and rows that do not add up are flagged", () => {
    expect(buildImportView(raw()).reconciliation).toMatchObject({ source_rows: 3, mapped: 3, skipped: 0, rejected: 0, lines: 3, balanced: true, tables: [] });
    expect(buildImportView(raw({ reconciliation: { source_rows: 5, mapped: 3, skipped: 0, rejected: 1 } })).reconciliation).toMatchObject({ balanced: false, lines: null });
    expect(buildImportView(raw({ reconciliation: { mapped: "3" } })).reconciliation).toBeNull();
  });

  it("the import's tariffs come from the database's tariff heads (never the full tariff jsonb)", () => {
    const view = buildImportView(raw());
    expect(view.tariffs).toEqual(HEADS);
    expect(view.facts.valid_froms).toEqual(["2027-01-01"]);
    expect(view.facts.tariff_count).toBe(1);
    expect(buildImportView(raw({ import_tariff_heads: [{ id: "x" }] })).tariffs).toBeNull();
  });

  it("carries the reviewer's act: who activated (with the codes and end date), or who rejected and why", () => {
    const activated = buildImportView(raw({
      status: "activated", activated_by_email: "rev@linkport.example", activated_at: "2026-11-27T11:00:00+00:00",
      acknowledged_warning_codes: ["INGEST_RATE_JUMP"], reviewer_valid_to: "2027-02-28",
    }));
    expect(activated.activation).toEqual({ by: "rev@linkport.example", at: "2026-11-27T11:00:00+00:00", acknowledged: ["INGEST_RATE_JUMP"], reviewer_valid_to: "2027-02-28" });
    const rejected = buildImportView(raw({ status: "rejected", rejected_by_email: "rev@linkport.example", rejected_at: "2026-11-27T12:00:00+00:00", rejection_reason: "wrong carrier" }));
    expect(rejected.rejection).toEqual({ by: "rev@linkport.example", at: "2026-11-27T12:00:00+00:00", reason: "wrong carrier" });
    expect(rejected.activation).toBeNull();
    expect(rejected.chip).toEqual({ cls: "esc", text: "Rejected" });
  });
});

const FACTS: ActivationFacts = {
  import_id: IMPORT_ID,
  status: "ready",
  blocking_codes: [],
  warning_codes: ["INGEST_HIDDEN_COLUMN_IGNORED", "INGEST_RATE_JUMP"],
  valid_froms: ["2027-01-01"],
  tariff_count: 1,
  issues_readable: true,
  diff_readable: true,
  tariffs_readable: true,
};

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

  it("an import without warnings activates with an empty acknowledgement", () => {
    expect(activationState({ ...FACTS, warning_codes: [] }, [], null).request).toEqual({ importId: IMPORT_ID, codes: [], validTo: null });
  });

  it("is disabled while any issue other than INGEST_UFN blocks — an end date never unblocks it", () => {
    const blocked = { ...FACTS, status: "blocked", warning_codes: [], blocking_codes: ["INGEST_UFN", "INGEST_UNKNOWN_PLACE"] };
    const state = activationState(blocked, [], "2027-02-28");
    expect(state.allowed).toBe(false);
    expect(state.reasons.join(" ")).toMatch(/blocking issues above \(1 kind\)/i);
    // the end date only matters once INGEST_UFN is the one blocker: no prompt for a field that is not shown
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

// ── data access: a recording fake of the narrow Supabase slice (as dashboard.test.ts) ─────────────
type Call = [string, ...unknown[]];
function fakeReader(respond: (calls: Call[]) => { data?: unknown; error?: unknown }) {
  const queries: Call[][] = [];
  const client = {
    from(table: string) {
      const calls: Call[] = [["from", table]];
      queries.push(calls);
      const record = (m: string) => (...args: unknown[]) => {
        calls.push([m, ...args]);
        return q;
      };
      const q: Record<string, unknown> = {
        select: record("select"),
        filter: record("filter"),
        order: record("order"),
        range: record("range"),
        or: record("or"),
        then<A, B>(ok?: (v: { data: unknown; error: unknown }) => A, ko?: (e: unknown) => B) {
          return Promise.resolve({ data: null, error: null, ...respond(calls) }).then(ok, ko);
        },
      };
      return q;
    },
  };
  return { client: client as unknown as RequestsReader, queries };
}
const method = (calls: Call[], m: string) => calls.filter((c) => c[0] === m).map((c) => c.slice(1));

const listRow = (id: string, created_at = "2026-11-27T10:00:00+00:00", over: Record<string, unknown> = {}) => ({
  id, status: "ready", file_name: `${id}.xlsx`, mapping_id: "elbkai/meridian-fcl", mapping_version: 4, created_at,
  import_blocking_count: 0, import_warning_count: 2, diff_counts: REAL_DIFF.counts, ...over,
});
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("P2a C3 — the imports list (RLS-scoped, keyset-paged)", () => {
  it("reads the newest imports first with the database's issue counts and the diff counts, never the jsonb bodies", async () => {
    const { client, queries } = fakeReader(() => ({ data: [listRow(uuid(1)), listRow(uuid(2), "2026-11-26T09:00:00+00:00", { status: "blocked", import_blocking_count: 3, import_warning_count: 0, diff_counts: null })] }));
    const page = await listRateImports(client);
    const calls = queries[0]!;
    expect(calls[0]).toEqual(["from", "rate_imports"]);
    const columns = String(method(calls, "select")[0]![0]);
    expect(columns).toMatch(/\bimport_blocking_count\b/);
    expect(columns).toMatch(/\bimport_warning_count\b/);
    expect(columns).toMatch(/diff_counts:diff->counts/);
    expect(columns).not.toMatch(/\bissues\b|\btariffs\b|\breconciliation\b|diff(?!_counts|->)/);
    expect(method(calls, "filter")).toEqual([]); // tenant scoping is RLS, not a filter here
    expect(method(calls, "order")).toEqual([["created_at", { ascending: false }], ["id", { ascending: false }]]);
    expect(method(calls, "range")).toEqual([[0, IMPORT_PAGE_SIZE]]);
    expect(page.items.map((i) => [i.id, i.chip.text, i.blocking, i.warnings])).toEqual([
      [uuid(1), "Ready", 0, 2],
      [uuid(2), "Blocked", 3, 0],
    ]);
    expect(page.items[0]!.diff).toEqual(REAL_DIFF.counts);
    expect(page.items[1]!.diff).toBeNull();
    expect(page.hasMore).toBe(false);
  });

  it("an older page is read by keyset after the previous page's last (created_at, id); a malformed cursor reads the first page", async () => {
    const { client, queries } = fakeReader(() => ({ data: [] }));
    await listRateImports(client, { after: `2026-11-27T10:00:00+00:00_${uuid(9)}`, page: 1 });
    expect(method(queries[0]!, "or")).toEqual([[`created_at.lt."2026-11-27T10:00:00+00:00",and(created_at.eq."2026-11-27T10:00:00+00:00",id.lt."${uuid(9)}")`]]);
    await listRateImports(client, { after: `2026-11-27T10:00:00Z_x"),id.gt.(0` });
    expect(method(queries[1]!, "or")).toEqual([]);
  });

  it("a full page plus the probe row has an older page; a newer page is read ascending and shown newest first", async () => {
    const rows = Array.from({ length: IMPORT_PAGE_SIZE + 1 }, (_, i) => listRow(uuid(i), `2026-11-${String(28 - Math.floor(i / 10)).padStart(2, "0")}T10:00:00+00:00`));
    const full = await listRateImports(fakeReader(() => ({ data: rows })).client);
    expect(full.items).toHaveLength(IMPORT_PAGE_SIZE);
    expect(full.hasMore).toBe(true);
    expect(full.older).toBe(`${rows[IMPORT_PAGE_SIZE - 1]!.created_at}_${rows[IMPORT_PAGE_SIZE - 1]!.id}`);

    const { client, queries } = fakeReader(() => ({ data: [listRow(uuid(2), "2026-11-28T10:00:00+00:00"), listRow(uuid(3), "2026-11-29T10:00:00+00:00")] }));
    const newer = await listRateImports(client, { before: `2026-11-27T10:00:00+00:00_${uuid(1)}`, page: 2 });
    expect(method(queries[0]!, "order")).toEqual([["created_at", { ascending: true }], ["id", { ascending: true }]]);
    expect(newer.items.map((i) => i.id)).toEqual([uuid(3), uuid(2)]);
    expect(newer.page).toBe(0); // nothing newer than this: it is the first page
  });

  it("a query error is thrown, never rendered as an empty list", async () => {
    await expect(listRateImports(fakeReader(() => ({ error: { message: "boom" } })).client)).rejects.toEqual({ message: "boom" });
  });

  it("diffSummary reads the counts in plain words", () => {
    expect(diffSummary(REAL_DIFF.counts)).toBe("2 changed · 1 added · 1 removed");
    expect(diffSummary({ ADDED: 0, REMOVED: 0, CHANGED: 0, VALIDITY_ONLY: 2, UNCHANGED: 5 })).toBe("2 validity only · 5 unchanged");
    expect(diffSummary({ ADDED: 0, REMOVED: 0, CHANGED: 0, VALIDITY_ONLY: 0, UNCHANGED: 5 })).toBe("no changes · 5 unchanged");
    expect(diffSummary(null)).toBe("—");
  });
});

const SNAP = (over: Record<string, unknown> = {}) => ({
  id: uuid(100), import_id: uuid(50), tariff_id: "elbkai-fcl", version: "2026-Q4", modes: ["FCL"], content_hash: "c".repeat(64),
  valid_from: "2026-10-01", valid_to: "2026-12-31", status: "active", activated_by_email: "rev@linkport.example",
  activated_at: "2026-10-01T08:00:00+00:00", superseded_from: null, superseded_by_import: null, ...over,
});

describe("P2a C3 — one import and the snapshots it touches", () => {
  it("reads one import by id (RLS-scoped) with the database's tariff heads; a non-uuid is never queried", async () => {
    const { client, queries } = fakeReader(() => ({ data: [raw()] }));
    const view = await getRateImport(client, IMPORT_ID);
    expect(view?.file_name).toBe("elbkai-fcl-q1.xlsx");
    expect(method(queries[0]!, "filter")).toEqual([["id", "eq", IMPORT_ID]]);
    const columns = String(method(queries[0]!, "select")[0]![0]);
    expect(columns).toMatch(/\bimport_tariff_heads\b/);
    expect(columns).not.toMatch(/\btariffs\b/);
    expect(await getRateImport(client, "not-a-uuid")).toBeNull();
    expect(queries).toHaveLength(1);
    expect(await getRateImport(fakeReader(() => ({ data: [] })).client, IMPORT_ID)).toBeNull();
  });

  /** The fake answers by table: the mapping's activated imports, then the snapshots. */
  const byTable = (imports: unknown[], snapshots: unknown[]) => (calls: Call[]) => ({ data: calls[0]![1] === "rate_imports" ? imports : snapshots });
  const PREV_IMPORT = uuid(50);
  const TWO_HEADS = [...HEADS, { ...HEADS[0]!, id: "elbkai-lcl", modes: ["LCL"], valid_from: "2026-12-15" }];

  it("an import awaiting review previews every active snapshot activation supersedes (0038): same tariff id, and the rest of its mapping", async () => {
    const sameId = SNAP(); // the mapping's previous sheet, the same tariff id
    const fromOtherMapping = SNAP({ id: uuid(103), import_id: uuid(60), tariff_id: "elbkai-lcl", version: "2026-Q3", modes: ["LCL"] });
    const dropped = SNAP({ id: uuid(102), tariff_id: "elbkai-reefer", version: "2026-Q4" }); // the previous sheet's, not in this one
    const { client, queries } = fakeReader(byTable([{ id: PREV_IMPORT }], [sameId, dropped, fromOtherMapping]));
    const s = await relatedSnapshots(client, buildImportView(raw({ import_tariff_heads: TWO_HEADS })));
    // the mapping's imports with active snapshots, read under the reviewer's own RLS like the import itself
    expect(queries[0]![0]).toEqual(["from", "rate_imports"]);
    expect(method(queries[0]!, "select")).toEqual([["id"]]);
    expect(method(queries[0]!, "filter")).toEqual([["mapping_id", "eq", "elbkai/meridian-fcl"], ["status", "eq", "activated"]]);
    expect(queries[1]![0]).toEqual(["from", "tariff_snapshots"]);
    expect(method(queries[1]!, "filter")).toEqual([["status", "eq", "active"]]);
    expect(method(queries[1]!, "or")).toEqual([[`tariff_id.in.("elbkai-fcl","elbkai-lcl"),import_id.in.(${PREV_IMPORT})`]]);
    expect(String(method(queries[1]!, "select")[0]![0])).not.toMatch(/\btariff\b(?!_id)/); // never the tariff jsonb
    expect(s.rows.map((r) => [r.head.id, r.replaces?.version ?? null, r.snapshot])).toEqual([
      ["elbkai-fcl", "2026-Q4", null], // replaced by the same tariff id, from its new valid_from
      ["elbkai-lcl", "2026-Q3", null], // the same tariff id from another mapping is replaced too
    ]);
    expect(s.retired.map((x) => [x.tariff_id, x.version, x.chip.text])).toEqual([["elbkai-reefer", "2026-Q4", "Active"]]);
    expect(s.retiredFrom).toBe("2026-12-15"); // the import's earliest valid_from (activate_rate_import's v_import_from)
    expect(s.truncated).toBe(false);
  });

  it("a mapping's first import supersedes only same-id snapshots: a new tariff id replaces nothing and nothing is retired", async () => {
    const { client, queries } = fakeReader(byTable([], [SNAP()]));
    const s = await relatedSnapshots(client, buildImportView(raw({ import_tariff_heads: TWO_HEADS })));
    expect(method(queries[1]!, "or")).toEqual([['tariff_id.in.("elbkai-fcl","elbkai-lcl")']]);
    expect(s.rows.map((r) => [r.head.id, r.replaces?.version ?? null])).toEqual([["elbkai-fcl", "2026-Q4"], ["elbkai-lcl", null]]);
    expect(s.retired).toEqual([]);
  });

  it("more of the mapping's imports or snapshots than the page reads is said (truncated), never dropped silently", async () => {
    const many = Array.from({ length: MAPPING_IMPORT_LIMIT + 1 }, (_, i) => ({ id: uuid(200 + i) }));
    const a = await relatedSnapshots(fakeReader(byTable(many, [])).client, buildImportView(raw()));
    expect(a.truncated).toBe(true);
    const lots = Array.from({ length: SNAPSHOT_LIMIT + 1 }, (_, i) => SNAP({ id: uuid(1000 + i), tariff_id: `old-${i}` }));
    const b = await relatedSnapshots(fakeReader(byTable([{ id: PREV_IMPORT }], lots)).client, buildImportView(raw()));
    expect([b.truncated, b.retired.length]).toEqual([true, SNAPSHOT_LIMIT]);
  });

  it("an activated import shows the snapshot it wrote, the one it superseded per tariff, and those of its mapping it retired", async () => {
    const own = SNAP({ id: uuid(101), import_id: IMPORT_ID, version: "2027-Q1", valid_from: "2027-01-01", valid_to: "2027-03-31" });
    const old = SNAP({ status: "superseded", superseded_from: "2027-01-01", superseded_by_import: IMPORT_ID });
    const retired = SNAP({ id: uuid(102), tariff_id: "elbkai-reefer", status: "superseded", superseded_from: "2027-01-01", superseded_by_import: IMPORT_ID });
    const { client, queries } = fakeReader(() => ({ data: [own, old, retired] }));
    const s = await relatedSnapshots(client, buildImportView(raw({ status: "activated", activated_at: "2026-11-27T11:00:00+00:00" })));
    expect(queries).toHaveLength(1);
    expect(method(queries[0]!, "or")).toEqual([[`import_id.eq.${IMPORT_ID},superseded_by_import.eq.${IMPORT_ID}`]]);
    expect(method(queries[0]!, "range")).toEqual([[0, SNAPSHOT_LIMIT]]);
    expect(s.rows).toHaveLength(1);
    expect(s.rows[0]!.snapshot?.version).toBe("2027-Q1");
    expect(s.rows[0]!.replaces).toMatchObject({ version: "2026-Q4", superseded_from: "2027-01-01", chip: { text: "Superseded" } });
    expect(s.retired.map((x) => [x.tariff_id, x.superseded_from])).toEqual([["elbkai-reefer", "2027-01-01"]]);
    expect(s.retiredFrom).toBeNull();
  });

  it("a rejected import, or one whose tariffs are unreadable, reads no snapshots", async () => {
    const { client, queries } = fakeReader(() => ({ data: [] }));
    const none = { retired: [], retiredFrom: null, truncated: false };
    expect(await relatedSnapshots(client, buildImportView(raw({ status: "rejected" })))).toEqual({ rows: HEADS.map((head) => ({ head, replaces: null, snapshot: null })), ...none });
    expect(await relatedSnapshots(client, buildImportView(raw({ import_tariff_heads: null })))).toEqual({ rows: [], ...none });
    expect(queries).toHaveLength(0);
  });

  it("a tariff id outside the database's id pattern, or an import id that is not a uuid, never reaches a query filter", async () => {
    const { client, queries } = fakeReader(byTable([{ id: 'x),tariff_id.neq.(0' }, { id: PREV_IMPORT }], []));
    await relatedSnapshots(client, buildImportView(raw({ import_tariff_heads: [{ ...HEADS[0]!, id: 'x"),status.eq.(superseded' }, HEADS[0]!] })));
    expect(method(queries[1]!, "or")).toEqual([[`tariff_id.in.("elbkai-fcl"),import_id.in.(${PREV_IMPORT})`]]);
  });
});

describe("P2a C3 — the snapshots view: active and superseded tariffs per mode", () => {
  it("reads at most SNAPSHOT_LIMIT snapshots, active first then newest, and groups them by mode", async () => {
    const data = [
      SNAP({ id: uuid(1), tariff_id: "linkport-air", modes: ["AIR"] }),
      SNAP({ id: uuid(2), tariff_id: "elbkai-mixed", modes: ["LCL", "FCL"] }),
      SNAP({ id: uuid(3), status: "superseded", superseded_from: "2027-01-01", superseded_by_import: uuid(51) }),
    ];
    const { client, queries } = fakeReader(() => ({ data }));
    const view = await listSnapshots(client);
    expect(method(queries[0]!, "order")).toEqual([["status", { ascending: true }], ["activated_at", { ascending: false }], ["tariff_id", { ascending: true }]]);
    expect(method(queries[0]!, "range")).toEqual([[0, SNAPSHOT_LIMIT]]);
    expect(view.groups.map((g) => [g.mode, g.snapshots.map((s) => s.id)])).toEqual([
      ["FCL", [uuid(2), uuid(3)]],
      ["LCL", [uuid(2)]],
      ["AIR", [uuid(1)]],
    ]);
    expect(view.groups[0]!.snapshots[1]).toMatchObject({ chip: { text: "Superseded" }, superseded_from: "2027-01-01", activated_by_email: "rev@linkport.example" });
    expect(view.truncated).toBe(false);
  });

  it("says so when more snapshots exist than it shows", async () => {
    const data = Array.from({ length: SNAPSHOT_LIMIT + 1 }, (_, i) => SNAP({ id: uuid(i) }));
    const view = await listSnapshots(fakeReader(() => ({ data })).client);
    expect(view.truncated).toBe(true);
    expect(view.groups[0]!.snapshots).toHaveLength(SNAPSHOT_LIMIT);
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
