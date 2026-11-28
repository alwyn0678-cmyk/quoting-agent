import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describeMutationError, describeRateImportError, RATE_RPC_REFUSALS } from "./flash.js";

describe("P0 — reviewer actions report failures instead of swallowing them", () => {
  it("a state conflict (another reviewer won the race) is explained, not alarming", () => {
    const msg = describeMutationError("approve", { code: "P0001", message: "approve_request: x not approvable" });
    expect(msg).toMatch(/already been handled/i);
  });
  it("a check violation from the RPC's tenant/state guard reads the same way", () => {
    expect(describeMutationError("archive", { code: "23514", message: "not archivable" })).toMatch(/already been handled/i);
  });
  it("an approval refused because the request changed since it was viewed asks the reviewer to reload (review R2 #5)", () => {
    const msg = describeMutationError("approve", { code: "QA409", message: "approve_request: x changed since you viewed it" });
    expect(msg).toMatch(/changed since you viewed it/i);
    expect(msg).toMatch(/reload/i);
  });
  it("any other failure says what failed and what to do", () => {
    const msg = describeMutationError("requeue", new Error("fetch failed"));
    expect(msg).toMatch(/couldn't re-run/i);
    expect(msg).toMatch(/try again/i);
  });
  it("never leaks raw database text to the page", () => {
    expect(describeMutationError("approve", { code: "XX000", message: "relation secret_table does not exist" })).not.toMatch(/secret_table/);
  });
});

describe("P2a C3 — rate-import activation and rejection refusals read as plain English", () => {
  it("the stale-diff refusal (QA409) says the import changed since it was opened, and to reload", () => {
    const msg = describeRateImportError("activate", {
      code: "QA409",
      message: "activate_rate_import: a tariff of x was activated again after this import was created — re-run the import so its diff is current",
    });
    expect(msg).toMatch(/^This import changed since you opened it — reload/);
    expect(msg).toMatch(/re-run the import/i);
  });

  it("each refusal the RPCs raise gets its own message, without the database text", () => {
    const cases: [string, RegExp][] = [
      ["activate_rate_import: 6f0c has warnings the reviewer has not acknowledged: INGEST_RATE_JUMP", /acknowledge every warning/i],
      ["activate_rate_import: 6f0c is blocked by INGEST_UNKNOWN_PLACE", /blocking issues/i],
      ["activate_rate_import: the reviewer end date 2028-01-06 is more than 400 days after tariff x's valid_from 2026-12-01", /more than 400 days/i],
      ["activate_rate_import: tariff x would end (2026-11-30) before it starts (2026-12-01)", /before a tariff's start/i],
      ["activate_rate_import: tariff x version v1 was already activated — a new snapshot needs a new version", /already active/i],
      ["activate_rate_import: 6f0c is rejected, not activatable", /already activated, rejected or superseded/i],
      ["reject_rate_import: 6f0c is activated — an activated import is superseded by a newer one, never rejected", /can no longer be rejected/i],
      ["reject_rate_import: a rejection needs a reason (1–1000 characters)", /needs a reason/i],
      ["activate_rate_import: 6f0c is not an import of the caller's tenant", /not visible to your account/i],
    ];
    for (const [message, expected] of cases) {
      const msg = describeRateImportError(message.startsWith("reject") ? "reject" : "activate", { code: "23514", message });
      expect(msg).toMatch(expected);
      expect(msg).not.toMatch(/activate_rate_import|reject_rate_import|6f0c|INGEST_/);
    }
  });

  it("two activations racing on one tariff (the one-active unique index) are explained", () => {
    expect(describeRateImportError("activate", { code: "23505", message: 'duplicate key value violates unique constraint "tariff_snapshots_one_active"' })).toMatch(/at the same moment/i);
  });

  it("an unrecognised state conflict reads as already handled; anything else says what failed", () => {
    expect(describeRateImportError("activate", { code: "23514", message: "something new" })).toMatch(/already been handled or changed/i);
    const msg = describeRateImportError("reject", new Error("fetch failed"));
    expect(msg).toMatch(/couldn't reject this import/i);
    expect(msg).not.toMatch(/fetch failed/);
  });

  it("every refusal fragment matched here is raised by a migration (guards drift between the SQL and the messages)", () => {
    const sql = MIGRATIONS.join("\n");
    const missing = RATE_RPC_REFUSALS.map(([fragment]) => fragment).filter((f) => !sql.includes(f));
    expect(missing).toEqual([]);
  });

  it("every refusal activate_rate_import / reject_rate_import raises, in any migration, has its own message (QA409 and QA403 are matched by code)", () => {
    const unmatched = RPC_REFUSALS_IN_SQL.filter((r) => !r.byCode && !RATE_RPC_REFUSALS.some(([fragment]) => r.text.includes(fragment)));
    expect(RPC_REFUSALS_IN_SQL.length).toBeGreaterThan(20); // the scan found the refusals of 0036, 0038 and 0039
    expect(unmatched.map((r) => r.text)).toEqual([]);
  });
});

describe("P2a final review — the refusals 0038 and 0039 added, and the stale import's mapping", () => {
  it("each new activation refusal gets its own message, never the database text", () => {
    const cases: [string, RegExp][] = [
      ["activate_rate_import: line air:l2 of tariff air ends (2027-06-30) after the reviewer end date 2027-02-28 — the line would outlast its tariff",
        /a line of this sheet ends after that end date/i],
      ["activate_rate_import: line air:l2 of tariff air starts (2027-03-01) after the reviewer end date 2027-02-28 — the line would end before it starts",
        /a line without an end date starts after that end date/i],
      ["activate_rate_import: no tariff of 6f0c is open-ended, so a reviewer end date would fill nothing — re-run the import",
        /none of its tariffs is open-ended/i],
      ["activate_rate_import: tariff air of 6f0c carries no canonical_hash (loadTariff's content hash, which quote receipts name) — re-run the import",
        /made by an older version of the import tool/i],
    ];
    for (const [message, expected] of cases) {
      const msg = describeRateImportError("activate", { code: "23514", message });
      expect(msg).toMatch(expected);
      expect(msg).not.toMatch(/activate_rate_import|6f0c|air:l2|canonical_hash|INGEST_/);
    }
    // a line that would end before it starts is not the generic "end date before a tariff's start"
    expect(describeRateImportError("activate", { code: "23514", message: cases[1]![0] })).not.toMatch(/before a tariff's start/i);
  });

  it("the stale refusals (QA409) name the import's mapping, say why, and say to reload and re-run", () => {
    const base = describeRateImportError("activate", {
      code: "QA409",
      message: "activate_rate_import: the active snapshots of mapping sup/linkport changed after import 6f0c was created, so its diff base is stale — re-run the import so its diff is current",
    }, { mappingId: "sup/linkport" });
    expect(base).toMatch(/^This import changed since you opened it — reload/);
    expect(base).toMatch(/another import of mapping sup\/linkport was activated/i);
    expect(base).toMatch(/re-run the import/i);
    const sameId = describeRateImportError("activate", {
      code: "QA409",
      message: "activate_rate_import: a tariff of 6f0c was activated again after this import was created, through another mapping than sup/linkport — re-run the import so its diff is current",
    }, { mappingId: "sup/linkport" });
    expect(sameId).toMatch(/^This import changed since you opened it — reload/);
    expect(sameId).toMatch(/through another mapping/i);
    expect(sameId).toContain("mapping sup/linkport");
    for (const m of [base, sameId]) expect(m).not.toMatch(/activate_rate_import|6f0c/);
  });

  it("without a readable mapping id the stale message stands, naming no mapping", () => {
    const stale = { code: "QA409", message: "activate_rate_import: … diff base is stale …" };
    expect(describeRateImportError("activate", stale)).toMatch(/^This import changed since you opened it — reload.*of its mapping/);
    expect(describeRateImportError("activate", stale, { mappingId: "<b>x</b>" })).not.toContain("<b>");
  });
});

describe("P3a-1 — a viewer's refused act (QA403, migration 0040) says why and what to do, never the database text", () => {
  it("approve, activate and reject each name the viewer role and point to the owner", () => {
    const approve = describeMutationError("approve", { code: "QA403", message: "approve_request: the viewer role cannot approve a reply — approving needs the reviewer or owner role" });
    expect(approve).toBe("Your account has the viewer role: it can read requests but not approve them — ask the owner for the reviewer role.");
    for (const action of ["activate", "reject"] as const) {
      const msg = describeRateImportError(action, { code: "QA403", message: `${action}_rate_import: the viewer role cannot ${action} an import` });
      expect(msg).toBe(`Your account has the viewer role: it can read rate imports but not ${action} them — ask the owner for the reviewer role.`);
    }
  });

  it("the role refusal is raised with QA403 by all three RPCs in 0040 (so the code, not the text, decides)", () => {
    const sql = readFileSync(join(MIGRATIONS_DIR, "0040_company_settings_roles.sql"), "utf8");
    for (const fn of ["approve_request", "activate_rate_import", "reject_rate_import"]) {
      expect(sql).toMatch(new RegExp(`raise exception '${fn}: the % role cannot [^']*'[^;]*'QA403'`));
    }
  });
});

// apps/web builds as CommonJS (no import.meta): resolve from this file's directory
const MIGRATIONS_DIR = join(__dirname, "../../../../supabase/migrations");
const MIGRATIONS = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort().map((f) => readFileSync(join(MIGRATIONS_DIR, f), "utf8"));
/** Every `raise exception 'activate_rate_import: …'` / `'reject_rate_import: …'` literal in the migrations,
 *  and whether that raise uses the stale code QA409 or the role code QA403 (described by code, not by text). */
const RPC_REFUSALS_IN_SQL = MIGRATIONS.flatMap((sql) =>
  [...sql.matchAll(/raise exception '((?:activate|reject)_rate_import: (?:[^']|'')*)'([^;]*);/g)].map((m) => ({
    text: m[1]!.replace(/''/g, "'"),
    byCode: m[2]!.includes("'QA409'") || m[2]!.includes("'QA403'"),
  })),
);
