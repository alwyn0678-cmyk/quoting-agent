import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadTariff, type TariffWire } from "../../core/src/tariff/model.js";
import { importRateFile, parseMappingYaml, type ActiveSnapshots, type ImportTariff, type MappingSpec } from "./index.js";
import { ProvenanceRecordSchema, importRecord, parseActiveSnapshots, parseStoredImport, recordViolations } from "./record.js";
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
const dbHash = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex"); // stands in for the database's
/** Active snapshots of a mapping, as parseActiveSnapshots gives them (ids and database hashes made up). */
const activeOf = (mappingId: string, tariffs: readonly ImportTariff[] = []): ActiveSnapshots => ({
  mapping_id: mappingId,
  snapshots: tariffs.map((t, i) => ({
    id: `0e36f000-0000-4000-8000-${String(i).padStart(12, "0")}`, tariff_id: t.id, version: t.version, content_hash: dbHash(t), tariff: t as TariffWire,
  })),
});

describe("importRecord: an ImportReport as create_rate_import's arguments", () => {
  it("every golden run's record passes the RPC's checks and round-trips through the stored shapes unchanged", async () => {
    let runs = 0;
    for (const g of GOLDEN) {
      for (const run of g.runs) {
        const mapping = mappingOf(g.id, run.mapping);
        const file = { name: run.file, bytes: read(g.id, run.file) };
        const previous = run.previous ? (JSON.parse(new TextDecoder().decode(read(g.id, run.previous))) as ImportTariff[]) : [];
        const report = await importRateFile(file, mapping, {
          tenantId: g.tenant, asOf: g.as_of, catalog: run.catalog ?? g.catalog, active: activeOf(mapping.mapping, previous),
          ...(run.reviewer?.valid_to ? { reviewerValidTo: run.reviewer.valid_to } : {}),
        });
        const record = importRecord(report, file, mapping, { tenantId: g.tenant, createdBy: "test" });
        expect({ run: `${g.id} ${run.name}`, violations: recordViolations(record) }).toEqual({ run: `${g.id} ${run.name}`, violations: [] });
        const stored = JSON.parse(JSON.stringify(record)) as typeof record; // what jsonb gives back
        const back = parseStoredImport({ issues: stored.p_issues, reconciliation: stored.p_reconciliation, diff: stored.p_diff });
        expect(back).toEqual({ ok: true, issues: report.issues, reconciliation: report.reconciliation, diff: report.diff });
        expect(stored.p_tariffs.map(({ canonical_hash: _, ...t }) => t)).toEqual(JSON.parse(JSON.stringify(report.result.tariffs)));
        expect(record.p_reconciliation).toEqual({ tables: report.result.reconciliation, totals: report.reconciliation.totals });
        expect(ProvenanceRecordSchema.parse(stored.p_provenance)).toEqual({ lines: JSON.parse(JSON.stringify(report.result.lines)) });
        runs += 1;
      }
    }
    expect(runs).toBe(22);
  }, 60_000);

  it("an open-ended (UFN) import stores its tariffs without valid_to, the INGEST_UFN beside them, and never the reviewer's preview", async () => {
    const g01 = GOLDEN.find((g) => g.id === "G01")!;
    const file = { name: "sheet.xlsx", bytes: read("G01", "sheet.xlsx") };
    const mapping = mappingOf("G01", "mapping.yaml");
    const report = await importRateFile(file, mapping, {
      tenantId: "linkport", asOf: g01.as_of, catalog: g01.catalog, reviewerValidTo: "2027-02-28", active: activeOf(mapping.mapping),
    });
    const record = importRecord(report, file, mapping, { tenantId: "linkport", createdBy: "test" });
    expect(record.p_tariffs.map((t) => ["valid_to" in t, t.lines.some((l) => "valid_to" in l)])).toEqual([[false, false]]);
    expect(record.p_issues.map((i) => i.code)).toContain("INGEST_UFN");
    expect(JSON.stringify(record)).not.toContain("2027-02-28");
  });

  it("a refused file still records its sha256; a report for another tenant or mapping is refused", async () => {
    const file = { name: "adversarial.xlsm", bytes: read("G12", "adversarial.xlsm") };
    const mapping = mappingOf("G12", "mapping.yaml");
    const report = await importRateFile(file, mapping, {
      tenantId: "linkport", asOf: "2026-11-27", catalog: { charge_codes: ["OF"] }, active: activeOf(mapping.mapping),
    });
    const record = importRecord(report, file, mapping, { tenantId: "linkport", createdBy: "test" });
    expect([record.p_file_sha256.length, record.p_tariffs, record.p_issues.map((i) => i.code)]).toEqual([64, [], ["INGEST_FILE_TYPE", "INGEST_NO_LINES"]]);
    const g03 = await importRateFile({ name: "sheet.xlsx", bytes: read("G03", "sheet.xlsx") }, mappingOf("G03", "mapping.yaml"), {
      tenantId: "elbkai", asOf: "2026-11-27", catalog: { charge_codes: ["OF", "BAF", "ETS"] }, active: activeOf("elbkai/fcl-wide"),
    });
    expect(() => importRecord(g03, file, mappingOf("G03", "mapping.yaml"), { tenantId: "linkport", createdBy: "test" })).toThrow(/tenant 'elbkai', not 'linkport'/);
    expect(() => importRecord(g03, file, mapping, { tenantId: "elbkai", createdBy: "test" })).toThrow(/another mapping/);
  });

  it("recordViolations names what the RPC refuses: an array reconciliation, a malformed issue, a foreign tenant, an open end without INGEST_UFN", async () => {
    const file = { name: "sheet.xlsx", bytes: read("G04", "sheet.xlsx") };
    const mapping = mappingOf("G04", "mapping.yaml");
    const report = await importRateFile(file, mapping, {
      tenantId: "linkport", asOf: "2026-11-27", catalog: { charge_codes: ["OF"] }, active: activeOf(mapping.mapping),
    });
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
      "tariff 'linkport-straits-lcl' canonical_hash is not its loadTariff content hash",
    ]);
  });
});

describe("what the record adds for the database (P2a final review): provenance, the core hash, the diff base", () => {
  /** null: diffed offline (no database base). */
  const g03 = async (active: ActiveSnapshots | null = activeOf("elbkai/fcl-wide")) => {
    const file = { name: "sheet.xlsx", bytes: read("G03", "sheet.xlsx") };
    const mapping = mappingOf("G03", "mapping.yaml");
    const report = await importRateFile(file, mapping, {
      tenantId: "elbkai", asOf: "2026-11-27", catalog: { charge_codes: ["OF", "BAF", "ETS"] }, ...(active ? { active } : {}),
    });
    return { file, mapping, report };
  };

  it("M3: p_provenance carries every line's and every charge's source cell and the included ('incl.') codes, and round-trips", async () => {
    const { file, mapping, report } = await g03();
    const record = importRecord(report, file, mapping, { tenantId: "elbkai", createdBy: "test" });
    const lines = ProvenanceRecordSchema.parse(JSON.parse(JSON.stringify(record.p_provenance))).lines;
    expect(lines).toHaveLength(25);
    expect(lines).toEqual(report.result.lines);
    const hanse = lines.filter((l) => l.included.includes("BAF"));
    expect(hanse.length).toBeGreaterThan(0);
    expect(lines[0]).toMatchObject({ cell: expect.stringMatching(/^FCL Q1!/), charges: { OF: expect.stringMatching(/^FCL Q1!/) } });
  });

  it("L6: every tariff carries canonical_hash, loadTariff's content hash; an open-ended (UFN) one null, its end being the reviewer's", async () => {
    const { file, mapping, report } = await g03();
    const record = importRecord(report, file, mapping, { tenantId: "elbkai", createdBy: "test" });
    const loaded = loadTariff(report.result.tariffs[0]);
    expect(record.p_tariffs.map((t) => t.canonical_hash)).toEqual([loaded.ok ? loaded.tariff.content_hash : "?"]);
    const ufnFile = { name: "sheet.xlsx", bytes: read("G01", "sheet.xlsx") };
    const g01 = mappingOf("G01", "mapping.yaml");
    const ufn = await importRateFile(ufnFile, g01, { tenantId: "linkport", asOf: "2026-11-27", catalog: { charge_codes: ["OF"] }, active: activeOf(g01.mapping) });
    expect(importRecord(ufn, ufnFile, g01, { tenantId: "linkport", createdBy: "test" }).p_tariffs.map((t) => t.canonical_hash)).toEqual([null]);
  });

  it("H2: p_diff_base names the active snapshots the diff was computed against; a report diffed offline is never stored", async () => {
    const { file, mapping, report } = await g03(activeOf("elbkai/fcl-wide", JSON.parse(new TextDecoder().decode(read("G02", "previous.json")))));
    const record = importRecord(report, file, mapping, { tenantId: "elbkai", createdBy: "test" });
    expect(record.p_diff_base).toEqual({ mapping_id: "elbkai/fcl-wide", snapshots: [{ id: "0e36f000-0000-4000-8000-000000000000", content_hash: expect.stringMatching(/^[0-9a-f]{64}$/) }] });
    expect(report.diff_base).toEqual({ mapping_id: "elbkai/fcl-wide", snapshots: [expect.objectContaining({ tariff_id: "linkport-northwind", version: "m1-g02-prev" })] });
    const offline = await g03(null);
    expect(offline.report.diff_base).toBeNull();
    expect(() => importRecord(offline.report, file, mapping, { tenantId: "elbkai", createdBy: "test" })).toThrow(/diffed against the database's active snapshots/);
    await expect(importRateFile(file, mapping, {
      tenantId: "elbkai", asOf: "2026-11-27", catalog: { charge_codes: ["OF"] }, active: activeOf("elbkai/other"),
    })).rejects.toThrow(/active snapshots of mapping elbkai\/other/);
  });

  it("recordViolations names a canonical_hash that is not the tariff's, a diff base of another mapping, provenance naming no line", async () => {
    const { file, mapping, report } = await g03();
    const bad = structuredClone(importRecord(report, file, mapping, { tenantId: "elbkai", createdBy: "test" }));
    bad.p_tariffs[0]!.canonical_hash = "0".repeat(64);
    bad.p_diff_base = { mapping_id: "elbkai/other", snapshots: [{ id: "x", content_hash: "y" }] };
    bad.p_provenance.lines[0] = { ...bad.p_provenance.lines[0]!, line_id: "nope" };
    expect(recordViolations(bad)).toEqual([
      "tariff 'elbkai-fcl-q1' canonical_hash is not its loadTariff content hash",
      "the diff base is for mapping elbkai/other, not elbkai/fcl-wide",
      "diff base snapshot {\"id\":\"x\",\"content_hash\":\"y\"} needs a uuid id and a sha256 content_hash",
      "provenance line nope of tariff elbkai-fcl-q1 names no line of the import",
    ]);
  });
});

describe("parseActiveSnapshots: get_mapping_active_snapshots' rows as the diff's base (fail closed)", () => {
  const tariff = JSON.parse(new TextDecoder().decode(read("G02", "previous.json")))[0] as TariffWire;
  const loaded = loadTariff(tariff);
  const core = loaded.ok ? loaded.tariff.content_hash : "";
  const row = (over: Record<string, unknown> = {}) => ({
    snapshot_id: "0e36f000-0000-4000-8000-000000000001", tariff_id: tariff.id, version: tariff.version, tariff,
    content_hash: "a".repeat(64), canonical_hash: core, valid_from: tariff.valid_from, valid_to: tariff.valid_to, ...over,
  });
  const opts = { tenantId: "linkport", mappingId: "linkport/northwind-ratesheet" };
  it("rows that load strictly and hash to their canonical_hash are the base; none is a first import", () => {
    const r = parseActiveSnapshots([row(), row({ canonical_hash: null })], opts);
    expect(r).toEqual({ ok: true, active: { mapping_id: opts.mappingId, snapshots: [
      { id: "0e36f000-0000-4000-8000-000000000001", tariff_id: tariff.id, version: tariff.version, content_hash: "a".repeat(64), tariff },
      { id: "0e36f000-0000-4000-8000-000000000001", tariff_id: tariff.id, version: tariff.version, content_hash: "a".repeat(64), tariff },
    ] } });
    expect(parseActiveSnapshots([], opts)).toEqual({ ok: true, active: { mapping_id: opts.mappingId, snapshots: [] } });
  });
  it("a row that is not an array element of that shape, does not load, hashes otherwise, or names another tariff or tenant is refused", () => {
    const errors = (rows: unknown) => { const r = parseActiveSnapshots(rows, opts); return r.ok ? [] : r.errors; };
    expect(errors({})).toEqual(["get_mapping_active_snapshots did not return an array"]);
    expect(errors([row({ content_hash: "x" })])[0]).toMatch(/row 1: content_hash/);
    expect(errors([row({ tariff: { ...tariff, lines: [] } })])[0]).toMatch(/snapshot 0e36f000-0000-4000-8000-000000000001 does not load: lines/);
    expect(errors([row({ canonical_hash: "b".repeat(64) })])).toEqual([
      `snapshot 0e36f000-0000-4000-8000-000000000001: its tariff hashes to ${core}, not its canonical_hash ${"b".repeat(64)}`,
    ]);
    expect(errors([row({ tariff_id: "other" })])[0]).toMatch(/is tariff linkport-northwind@m1-g02-prev, not other@m1-g02-prev/);
    expect(errors([row({ tariff: { ...tariff, tenant_id: "elbkai" } })])[0]).toMatch(/belongs to tenant elbkai, not linkport/);
  });
});
