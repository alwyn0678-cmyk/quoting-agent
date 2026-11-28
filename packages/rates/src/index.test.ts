import { describe, expect, it } from "vitest";
import { importRateFile, parseMappingYaml, type MappingSpec } from "./index.js";
import { G03_CATALOG, G03_MAPPING, G03_SHEETS } from "./testing/golden/g03.js";
import { xlsxBytes } from "./testing/workbook.js";

/** P2a: one import end to end, offline — what the CLI prints and the dashboard stores as a draft import. */

const mapping = (): MappingSpec => {
  const m = parseMappingYaml(G03_MAPPING);
  if (!m.ok) throw new Error("mapping");
  return m.mapping;
};
const options = { tenantId: "elbkai", asOf: "2026-11-27", catalog: G03_CATALOG };

describe("importRateFile: file → grid → fingerprint → interpreter → diff → activation state", () => {
  it("G03 as uploaded: 25 lines, a first-import diff of 67 added charges, two warnings to acknowledge", async () => {
    const r = await importRateFile({ name: "elbkai-fcl-q1.xlsx", bytes: await xlsxBytes(G03_SHEETS) }, mapping(), options);
    expect([r.file.name, r.file.sha256?.length, r.mapping.id, r.mapping.version, r.mapping.fingerprint.length]).toEqual(["elbkai-fcl-q1.xlsx", 64, "elbkai/fcl-wide", 1, 64]);
    expect(r.result.tariffs[0]!.lines).toHaveLength(25);
    expect(r.diff.counts.ADDED).toBe(67);
    expect([r.activation.status, r.activation.unacknowledged]).toEqual(["needs_acknowledgement", ["INGEST_HIDDEN_COLUMN_IGNORED", "INGEST_NOTE_WITH_AMOUNT"]]);
    const acked = await importRateFile({ name: "elbkai-fcl-q1.xlsx", bytes: await xlsxBytes(G03_SHEETS) }, mapping(), { ...options, acknowledged: ["INGEST_HIDDEN_COLUMN_IGNORED", "INGEST_NOTE_WITH_AMOUNT"] });
    expect(acked.activation.status).toBe("ready");
  });
  it("a macro workbook is refused before it is opened, and the import is blocked with nothing to activate", async () => {
    const r = await importRateFile({ name: "elbkai-fcl-q1.xlsm", bytes: await xlsxBytes(G03_SHEETS) }, mapping(), options);
    expect([r.file.sha256, r.result.issues.map((i) => i.code), r.activation.status]).toEqual([null, ["INGEST_FILE_TYPE"], "blocked"]);
  });
  it("a template whose fingerprint does not fit the file is not run: INGEST_MAPPING_MISMATCH says why", async () => {
    const other = await xlsxBytes([{ name: "Tarif", rows: [["bis kg", "Zone 1"]] }]);
    const r = await importRateFile({ name: "moorlinde.xlsx", bytes: other }, mapping(), options);
    expect(r.result.issues.map((i) => i.code)).toEqual(["INGEST_MAPPING_MISMATCH", "INGEST_MAPPING_MISMATCH", "INGEST_MAPPING_MISMATCH", "INGEST_MAPPING_MISMATCH"]);
    expect(r.result.issues[0]!.message).toMatch(/elbkai\/fcl-wide@1 does not fit this file: no sheet name matches/);
    expect(r.activation.status).toBe("blocked");
  });
  it("stores ONE complete issue list: the interpreter's, the diff's warnings against the previous snapshot and INGEST_NO_LINES", async () => {
    const bytes = await xlsxBytes(G03_SHEETS);
    const first = await importRateFile({ name: "elbkai-fcl-q1.xlsx", bytes }, mapping(), options);
    const previous = structuredClone(first.result.tariffs);
    previous[0]!.lines[0]!.charges[0]!.rate = "1400"; // 1400 → 1850: +32.14 %
    previous[0]!.lines.push({ ...structuredClone(previous[0]!.lines[1]!), id: "old-nyc", destination: { unlocode: "USNYC" } });
    const r = await importRateFile({ name: "elbkai-fcl-q1.xlsx", bytes }, mapping(), { ...options, previous });
    expect(r.issues.map((i) => i.code)).toEqual(["INGEST_NOTE_WITH_AMOUNT", "INGEST_HIDDEN_COLUMN_IGNORED", "INGEST_RATE_JUMP", "INGEST_LANE_DROPPED"]);
    expect(r.activation.unacknowledged).toEqual(["INGEST_HIDDEN_COLUMN_IGNORED", "INGEST_LANE_DROPPED", "INGEST_NOTE_WITH_AMOUNT", "INGEST_RATE_JUMP"]);
    const refused = await importRateFile({ name: "elbkai-fcl-q1.xlsm", bytes }, mapping(), options);
    expect(refused.issues.map((i) => [i.code, i.severity])).toEqual([["INGEST_FILE_TYPE", "block"], ["INGEST_NO_LINES", "block"]]);
  });
  it("stores the reconciliation as an object: the per-table counts and their totals", async () => {
    const r = await importRateFile({ name: "elbkai-fcl-q1.xlsx", bytes: await xlsxBytes(G03_SHEETS) }, mapping(), options);
    expect(r.reconciliation).toEqual({ tables: r.result.reconciliation, totals: { mapped: 9, skipped: 1, rejected: 0, lines: 25 } });
  });
});
