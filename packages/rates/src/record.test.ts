import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { importRateFile, parseMappingYaml, type ImportTariff, type MappingSpec } from "./index.js";
import { importRecord, parseStoredImport, recordViolations } from "./record.js";
import { GOLDEN } from "./testing/golden/index.js";

/** P2a C2: what create_rate_import receives (0036 §4) is the report's own data, in the stored shapes a reader
 *  of rate_imports (the dashboard) parses — for every run of the golden set. */

const ingest = new URL("../../../evals/ingest/", import.meta.url);
const read = (id: string, name: string) => new Uint8Array(readFileSync(new URL(`${id}/${name}`, ingest)));
const mappingOf = (id: string, name: string): MappingSpec => {
  const m = parseMappingYaml(new TextDecoder().decode(read(id, name)));
  if (!m.ok) throw new Error(m.issues.map((i) => i.message).join("; "));
  return m.mapping;
};

describe("importRecord: an ImportReport as create_rate_import's arguments", () => {
  it("every golden run's record passes the RPC's checks and round-trips through the stored shapes unchanged", async () => {
    let runs = 0;
    for (const g of GOLDEN) {
      for (const run of g.runs) {
        const mapping = mappingOf(g.id, run.mapping);
        const file = { name: run.file, bytes: read(g.id, run.file) };
        const previous = run.previous ? (JSON.parse(new TextDecoder().decode(read(g.id, run.previous))) as ImportTariff[]) : [];
        const report = await importRateFile(file, mapping, {
          tenantId: g.tenant, asOf: g.as_of, catalog: run.catalog ?? g.catalog, previous,
          ...(run.reviewer?.valid_to ? { reviewerValidTo: run.reviewer.valid_to } : {}),
        });
        const record = importRecord(report, file, mapping, { tenantId: g.tenant, createdBy: "test" });
        expect({ run: `${g.id} ${run.name}`, violations: recordViolations(record) }).toEqual({ run: `${g.id} ${run.name}`, violations: [] });
        const stored = JSON.parse(JSON.stringify(record)) as typeof record; // what jsonb gives back
        const back = parseStoredImport({ issues: stored.p_issues, reconciliation: stored.p_reconciliation, diff: stored.p_diff });
        expect(back).toEqual({ ok: true, issues: report.issues, reconciliation: report.reconciliation, diff: report.diff });
        expect(stored.p_tariffs).toEqual(JSON.parse(JSON.stringify(report.result.tariffs)));
        expect(record.p_reconciliation).toEqual({ tables: report.result.reconciliation, totals: report.reconciliation.totals });
        runs += 1;
      }
    }
    expect(runs).toBe(21);
  }, 60_000);

  it("an open-ended (UFN) import stores its tariffs without valid_to, the INGEST_UFN beside them, and never the reviewer's preview", async () => {
    const g01 = GOLDEN.find((g) => g.id === "G01")!;
    const file = { name: "sheet.xlsx", bytes: read("G01", "sheet.xlsx") };
    const mapping = mappingOf("G01", "mapping.yaml");
    const report = await importRateFile(file, mapping, { tenantId: "linkport", asOf: g01.as_of, catalog: g01.catalog, reviewerValidTo: "2027-02-28" });
    const record = importRecord(report, file, mapping, { tenantId: "linkport", createdBy: "test" });
    expect(record.p_tariffs.map((t) => ["valid_to" in t, t.lines.some((l) => "valid_to" in l)])).toEqual([[false, false]]);
    expect(record.p_issues.map((i) => i.code)).toContain("INGEST_UFN");
    expect(JSON.stringify(record)).not.toContain("2027-02-28");
  });

  it("a refused file still records its sha256; a report for another tenant or mapping is refused", async () => {
    const file = { name: "adversarial.xlsm", bytes: read("G12", "adversarial.xlsm") };
    const mapping = mappingOf("G12", "mapping.yaml");
    const report = await importRateFile(file, mapping, { tenantId: "linkport", asOf: "2026-11-27", catalog: { charge_codes: ["OF"] } });
    const record = importRecord(report, file, mapping, { tenantId: "linkport", createdBy: "test" });
    expect([record.p_file_sha256.length, record.p_tariffs, record.p_issues.map((i) => i.code)]).toEqual([64, [], ["INGEST_FILE_TYPE", "INGEST_NO_LINES"]]);
    const g03 = await importRateFile({ name: "sheet.xlsx", bytes: read("G03", "sheet.xlsx") }, mappingOf("G03", "mapping.yaml"), { tenantId: "elbkai", asOf: "2026-11-27", catalog: { charge_codes: ["OF", "BAF", "ETS"] } });
    expect(() => importRecord(g03, file, mappingOf("G03", "mapping.yaml"), { tenantId: "linkport", createdBy: "test" })).toThrow(/tenant 'elbkai', not 'linkport'/);
    expect(() => importRecord(g03, file, mapping, { tenantId: "elbkai", createdBy: "test" })).toThrow(/another mapping/);
  });

  it("recordViolations names what the RPC refuses: an array reconciliation, a malformed issue, a foreign tenant, an open end without INGEST_UFN", async () => {
    const file = { name: "sheet.xlsx", bytes: read("G04", "sheet.xlsx") };
    const mapping = mappingOf("G04", "mapping.yaml");
    const report = await importRateFile(file, mapping, { tenantId: "linkport", asOf: "2026-11-27", catalog: { charge_codes: ["OF"] } });
    const ok = importRecord(report, file, mapping, { tenantId: "linkport", createdBy: "test" });
    expect(recordViolations(ok)).toEqual([]);
    const bad = structuredClone(ok);
    (bad as { p_reconciliation: unknown }).p_reconciliation = report.result.reconciliation;
    bad.p_issues = [...bad.p_issues, { code: "lower" as never, severity: "warn", message: "x" }];
    bad.p_tariffs = [{ ...bad.p_tariffs[0]!, tenant_id: "other" }];
    delete bad.p_tariffs[0]!.valid_to;
    expect(recordViolations(bad)).toEqual([
      "malformed issue {\"code\":\"lower\",\"severity\":\"warn\",\"message\":\"x\"}",
      "reconciliation and diff must be JSON objects",
      "tariff 'linkport-straits-lcl' belongs to another tenant (other)",
      "tariff 'linkport-straits-lcl' has no valid_to and the import no INGEST_UFN",
    ]);
  });
});
