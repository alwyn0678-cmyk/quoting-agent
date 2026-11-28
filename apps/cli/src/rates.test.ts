import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseStoredImport, type ImportRecord, type ImportReport } from "../../../packages/rates/src/index.js";
import { runRatesCli, type CliDeps, type RpcClient } from "./rates.js";

/** P2a C2: `npm run rates -- import …` — the offline report and exit code, and `--upload` storing exactly the
 *  report's data in create_rate_import's shapes (the ones the dashboard reads back). Activation is never here. */

const repo = new URL("../../../", import.meta.url);
const TENANT = "0e362000-0000-4000-8000-00000000c2c2";

function harness(env: Record<string, string> = {}, store = "ready") {
  const out: string[] = [];
  const written = new Map<string, string>();
  const calls: ImportRecord[] = [];
  const client: RpcClient = {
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
  return { run, out, written, calls, text: () => out.join("\n") };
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
    expect(t).toMatch(/diff against the previous snapshot: 67 added · 0 removed · 0 changed/);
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

describe("--upload: a draft import through create_rate_import, exactly the report's data", () => {
  const env = { SUPABASE_URL: "http://127.0.0.1:54321", SUPABASE_SERVICE_ROLE_KEY: "test-service-key" };
  it("needs the service role from the environment", async () => {
    const h = harness();
    expect(await h.run("import", ...g("G03"), "--upload", "--tenant", TENANT)).toBe(2);
    expect(h.text()).toMatch(/--upload needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY/);
    expect(h.calls).toEqual([]);
  });
  it("stores the DiffReport and the { tables, totals } reconciliation unchanged, and they round-trip through the shapes the dashboard parses", async () => {
    const h = harness(env, "ready");
    expect(await h.run("import", ...g("G02"), "--tenant", TENANT, "--previous", "evals/ingest/G02/previous.json", "--upload")).toBe(0);
    const report = JSON.parse([...h.written.values()][0]!) as ImportReport;
    const [record] = h.calls;
    expect(record!.p_diff).toEqual(report.diff);
    expect(record!.p_reconciliation).toEqual({ tables: report.result.reconciliation, totals: report.reconciliation.totals });
    expect(record!.p_issues).toEqual(report.issues);
    expect(record!.p_tariffs.every((t) => t.tenant_id === TENANT)).toBe(true);
    const back = parseStoredImport(JSON.parse(JSON.stringify({ issues: record!.p_issues, reconciliation: record!.p_reconciliation, diff: record!.p_diff })));
    expect(back).toEqual({ ok: true, issues: report.issues, reconciliation: report.reconciliation, diff: report.diff });
    expect(h.text()).toMatch(/uploaded: draft import 0e362000-0000-4000-8000-0000000000aa on 127\.0\.0\.1:54321, stored ready — a reviewer activates it in the dashboard/);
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
