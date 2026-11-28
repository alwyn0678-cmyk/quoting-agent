import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadTariff, type TariffWire } from "../../../packages/core/src/tariff/model.js";
import { diffTariffs, parseStoredImport, type ImportRecord, type ImportReport } from "../../../packages/rates/src/index.js";
import { runRatesCli, type CliDeps, type RpcClient } from "./rates.js";

/** P2a C2: `npm run rates -- import …` — the offline report and exit code, and `--upload` storing exactly the
 *  report's data in create_rate_import's shapes (the ones the dashboard reads back). Activation is never here. */

const repo = new URL("../../../", import.meta.url);
const TENANT = "0e362000-0000-4000-8000-00000000c2c2";

/** get_mapping_active_snapshots' rows for these tariffs (snapshot ids and database hashes made up). */
const snapshotRows = (tariffs: readonly TariffWire[]) => tariffs.map((t, i) => {
  const loaded = loadTariff(t);
  return {
    snapshot_id: `0e362000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, tariff_id: t.id, version: t.version, tariff: t,
    content_hash: createHash("sha256").update(JSON.stringify(t)).digest("hex"), canonical_hash: loaded.ok ? loaded.tariff.content_hash : null,
    valid_from: t.valid_from, valid_to: t.valid_to,
  };
});

function harness(env: Record<string, string> = {}, store = "ready", active: { data: unknown; error: { message: string; code?: string } | null } = { data: [], error: null }) {
  const out: string[] = [];
  const written = new Map<string, string>();
  const calls: ImportRecord[] = [];
  const reads: [string, string][] = [];
  const client: RpcClient = {
    activeSnapshots: async (tenantId, mappingId) => {
      reads.push([tenantId, mappingId]);
      return active;
    },
    rpc: async (_fn, args) => {
      calls.push(args);
      return { data: "0e362000-0000-4000-8000-0000000000aa", error: null };
    },
    status: async () => store,
  };
  const deps: CliDeps = {
    env, out: (l) => out.push(l), today: () => "2026-11-27",
    readFile: (p) => new Uint8Array(readFileSync(new URL(p, repo))),
    writeFile: (p, t) => written.set(p, t),
    connect: () => client,
  };
  const run = (...argv: string[]) => runRatesCli(argv, deps);
  return { run, out, written, calls, reads, text: () => out.join("\n") };
}
const g = (id: string, file = "sheet.xlsx") => [`evals/ingest/${id}/${file}`, "--mapping", `evals/ingest/${id}/mapping.yaml`];

describe("the offline report", () => {
  it("G03: status, warnings with their cells, the reconciliation, the diff and the JSON report path; not blocked → exit 0", async () => {
    const h = harness();
    expect(await h.run("import", ...g("G03"), "--tenant", "elbkai")).toBe(0);
    const t = h.text();
    expect(t).toMatch(/status: NEEDS ACKNOWLEDGEMENT \(acknowledge: INGEST_HIDDEN_COLUMN_IGNORED, INGEST_NOTE_WITH_AMOUNT\)/);
    expect(t).toMatch(/INGEST_HIDDEN_COLUMN_IGNORED {2}FCL Q1!K5/);
    expect(t).toMatch(/table 1 'FCL Q1': 10 rows = 9 mapped \+ 1 skipped \+ 0 rejected → 25 lines \(note 1\) {2}adds up/);
    expect(t).toMatch(/diff against nothing — offline without --previous.*\n {4}67 added · 0 removed · 0 changed/);
    expect(t).toMatch(/no --catalog: charge codes are checked against the mapping's own \(BAF, ETS, OF\)/);
    const [path, json] = [...h.written][0]!;
    expect(t).toContain(`report: ${path}`);
    expect((JSON.parse(json) as ImportReport).result.tariffs[0]!.lines).toHaveLength(25);
  });
  it("G01 with --valid-to: blocked (exit 1), the reviewer's date only previewed — the stored tariff stays open", async () => {
    const h = harness();
    expect(await h.run("import", ...g("G01"), "--tenant", "linkport", "--valid-to", "2027-02-28")).toBe(1);
    expect(h.text()).toMatch(/INGEST_UFN {2}FAK Asia-Europe!A2/);
    expect(h.text()).toMatch(/linkport-aurora-fak {2}FCL {2}16 lines {2}2026-12-01 → open \(until further notice\)/);
    expect(h.text()).toMatch(/preview with the reviewer's valid_to 2027-02-28 \(not stored.*\n {4}would be BLOCKED; 16 lines would end 2027-02-28/);
    const report = JSON.parse([...h.written.values()][0]!) as ImportReport;
    expect(["valid_to" in report.result.tariffs[0]!, report.preview!.tariffs[0]!.valid_to]).toEqual([false, "2027-02-28"]);
  });
  it("G02 with --previous: the diff's changed rows, Δ % and cells", async () => {
    const h = harness();
    expect(await h.run("import", ...g("G02"), "--tenant", "linkport", "--previous", "evals/ingest/G02/previous.json")).toBe(0);
    expect(h.text()).toMatch(/diff against --previous evals\/ingest\/G02\/previous\.json \(1 tariff\) — an offline preview/);
    expect(h.text()).toMatch(/0 added · 0 removed · 4 changed · 0 validity only · 26 unchanged/);
    expect(h.text()).toMatch(/OF · BUY: rate \d+ → \d+ \(-?[\d.]+ %\) {2}BAS \+ Surcharges!J\d+/);
  });
  it("usage and input errors exit 2: no mapping, a bad date, an invalid mapping, an --upload tenant that is not a uuid", async () => {
    expect(await harness().run("import", "evals/ingest/G03/sheet.xlsx")).toBe(2);
    expect(await harness().run("import", ...g("G03"), "--as-of", "27.11.2026")).toBe(2);
    expect(await harness().run("import", "evals/ingest/G03/sheet.xlsx", "--mapping", "evals/ingest/G03/expected.json")).toBe(2);
    const h = harness();
    expect(await h.run("import", ...g("G03"), "--upload", "--tenant", "elbkai")).toBe(2);
    expect(h.text()).toMatch(/--upload needs --tenant <the tenant's uuid>/);
  });
});

describe("--upload: the import through create_rate_import, exactly the report's data, diffed against the database", () => {
  const env = { SUPABASE_URL: "http://127.0.0.1:54321", SUPABASE_SERVICE_ROLE_KEY: "test-service-key" };
  const g02Previous = (tenant: string) => (JSON.parse(readFileSync(new URL("evals/ingest/G02/previous.json", repo), "utf8")) as TariffWire[])
    .map((t) => ({ ...t, tenant_id: tenant, lines: t.lines }));
  it("needs the service role from the environment", async () => {
    const h = harness();
    expect(await h.run("import", ...g("G03"), "--upload", "--tenant", TENANT)).toBe(2);
    expect(h.text()).toMatch(/--upload needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY/);
    expect([h.calls, h.reads]).toEqual([[], []]);
  });
  it("--previous is for offline previews only: with --upload it is refused, nothing read or stored", async () => {
    const h = harness(env);
    expect(await h.run("import", ...g("G02"), "--tenant", TENANT, "--previous", "evals/ingest/G02/previous.json", "--upload")).toBe(2);
    expect(h.text()).toMatch(/--previous is for offline previews: --upload diffs against the database's active snapshots of the mapping/);
    expect([h.calls, h.reads]).toEqual([[], []]);
  });
  it("H2: the diff and every change warning are computed against get_mapping_active_snapshots, which is the stored diff base", async () => {
    const rows = snapshotRows(g02Previous(TENANT));
    const h = harness(env, "ready", { data: rows, error: null });
    expect(await h.run("import", ...g("G02"), "--tenant", TENANT, "--upload")).toBe(0);
    expect(h.reads).toEqual([[TENANT, "linkport/northwind-ratesheet"]]);
    const report = JSON.parse([...h.written.values()][0]!) as ImportReport;
    expect(report.diff).toEqual(diffTariffs(g02Previous(TENANT), report.result.tariffs, report.result.lines));
    expect(report.diff.counts).toMatchObject({ ADDED: 0, REMOVED: 0, CHANGED: 4, UNCHANGED: 26 });
    expect(h.text()).toMatch(/diff against the active snapshots of mapping linkport\/northwind-ratesheet on 127\.0\.0\.1:54321: linkport-northwind@m1-g02-prev \(snapshot 0e362000…\)/);
    const [record] = h.calls;
    expect(record!.p_diff_base).toEqual({ mapping_id: "linkport/northwind-ratesheet", snapshots: [{ id: rows[0]!.snapshot_id, content_hash: rows[0]!.content_hash }] });
    expect(record!.p_diff).toEqual(report.diff);
  });
  it("no active snapshot: 'no previous snapshot — first import for this mapping', and an empty diff base", async () => {
    const h = harness(env);
    expect(await h.run("import", ...g("G03"), "--tenant", TENANT, "--upload")).toBe(0);
    expect(h.text()).toMatch(/no previous snapshot — first import for this mapping\n {4}67 added/);
    expect(h.calls[0]!.p_diff_base).toEqual({ mapping_id: "elbkai/fcl-wide", snapshots: [] });
  });
  it("fails closed when the active snapshots cannot be read (migration 0039 missing, an error, a snapshot that does not load): nothing is stored", async () => {
    const missing = harness(env, "ready", { data: null, error: { message: "Could not find the function", code: "PGRST202" } });
    expect(await missing.run("import", ...g("G03"), "--tenant", TENANT, "--upload")).toBe(2);
    expect(missing.text()).toMatch(/the database has no get_mapping_active_snapshots \(migration 0039\): nothing is uploaded/);
    const broken = harness(env, "ready", { data: [{ ...snapshotRows(g02Previous(TENANT))[0]!, canonical_hash: "b".repeat(64) }], error: null });
    expect(await broken.run("import", ...g("G02"), "--tenant", TENANT, "--upload")).toBe(2);
    expect(broken.text()).toMatch(/cannot use the active snapshots of mapping linkport\/northwind-ratesheet: snapshot .* not its canonical_hash/);
    expect([missing.calls, broken.calls, missing.written.size, broken.written.size]).toEqual([[], [], 0, 0]);
  });
  it("stores the DiffReport and the { tables, totals } reconciliation unchanged, and they round-trip through the shapes the dashboard parses", async () => {
    const h = harness(env, "ready", { data: snapshotRows(g02Previous(TENANT)), error: null });
    expect(await h.run("import", ...g("G02"), "--tenant", TENANT, "--upload")).toBe(0);
    const report = JSON.parse([...h.written.values()][0]!) as ImportReport;
    const [record] = h.calls;
    expect(record!.p_diff).toEqual(report.diff);
    expect(record!.p_reconciliation).toEqual({ tables: report.result.reconciliation, totals: report.reconciliation.totals });
    expect(record!.p_issues).toEqual(report.issues);
    expect(record!.p_tariffs.every((t) => t.tenant_id === TENANT && /^[0-9a-f]{64}$/.test(t.canonical_hash ?? ""))).toBe(true);
    expect(record!.p_provenance).toEqual({ lines: report.result.lines });
    const back = parseStoredImport(JSON.parse(JSON.stringify({ issues: record!.p_issues, reconciliation: record!.p_reconciliation, diff: record!.p_diff })));
    expect(back).toEqual({ ok: true, issues: report.issues, reconciliation: report.reconciliation, diff: report.diff });
    expect(h.text()).toMatch(/uploaded: import 0e362000-0000-4000-8000-0000000000aa on 127\.0\.0\.1:54321, stored ready — a reviewer activates it in the dashboard/);
  });
  it("a blocked import is uploaded too (the reviewer sees why) and still exits 1; a UFN import is stored open, without the --valid-to preview", async () => {
    const h = harness(env, "blocked");
    expect(await h.run("import", ...g("G01"), "--tenant", TENANT, "--valid-to", "2027-02-28", "--upload")).toBe(1);
    const [record] = h.calls;
    expect(record!.p_issues.filter((i) => i.severity === "block").map((i) => i.code)).toContain("INGEST_UFN");
    expect(JSON.stringify(record)).not.toContain("2027-02-28");
    expect(record!.p_reconciliation.totals).toEqual({ mapped: 4, skipped: 0, rejected: 0, lines: 16 });
  });
});
