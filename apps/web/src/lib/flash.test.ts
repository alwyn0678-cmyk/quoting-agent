import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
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

  it("every refusal fragment matched here is raised by migration 0036 (guards drift between the SQL and the messages)", () => {
    // apps/web builds as CommonJS (no import.meta): resolve from this file's directory
    const sql = readFileSync(join(__dirname, "../../../../supabase/migrations/0036_rate_ingestion.sql"), "utf8");
    const missing = RATE_RPC_REFUSALS.map(([fragment]) => fragment).filter((f) => !sql.includes(f));
    expect(missing).toEqual([]);
  });
});
