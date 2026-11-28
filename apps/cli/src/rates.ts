import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { ensureLocalUnlocode } from "../../../packages/agents/src/sources/unlocode.js";
import { isIsoDate } from "../../../packages/core/src/time/dates.js";
import {
  importRateFile, importRecord, parseMappingYaml, recordViolations,
  type Catalog, type ImportRecord, type ImportReport, type ImportTariff, type Issue, type MappingSpec,
} from "../../../packages/rates/src/index.js";

export const USAGE = `usage: npm run rates -- import <file> --mapping <file.yaml> [options]

  Imports a rate sheet (.xlsx / .csv) through a saved mapping, offline, and prints the report: status,
  blocking issues with their cells, warnings to acknowledge, the reconciliation, the diff, and the path of
  the full JSON report. Exit code 1 when the import is blocked, 2 on a usage or file error.

  --tenant <id>        the tenant the tariffs are for (default: local); with --upload, the tenant's uuid
  --as-of <date>       the import's as-of date, YYYY-MM-DD (default: today, UTC)
  --valid-to <date>    preview only: what activation would store with this reviewer end date for an
                       open-ended ("until further notice") import — never stored, never applied
  --previous <file>    the active snapshot to diff against (a tariff JSON, or an array of them)
  --catalog <file>     the tenant's charge catalogue {"charge_codes": [...], "fuel_rules": {...}, "tariffs": [...]}
                       (default: the mapping's own codes, so an unknown charge code cannot be caught)
  --upload             store the import as a draft (create_rate_import) with SUPABASE_URL and
                       SUPABASE_SERVICE_ROLE_KEY from the environment. Activation is never the CLI's:
                       a reviewer activates in the dashboard.

  A port code outside the curated list is checked against the UN/LOCODE list once \`npm run data:unlocode\`
  has installed it; without the list it is imported with the warning INGEST_PLACE_UNVERIFIED.`;

/** What `create_rate_import` is called through (a Supabase client, or a test double). */
export interface RpcClient {
  rpc(fn: "create_rate_import", args: ImportRecord): PromiseLike<{ data: unknown; error: { message: string } | null }>;
  status(importId: string): PromiseLike<string | null>;
}

export interface CliDeps {
  env: Readonly<Record<string, string | undefined>>;
  readFile(path: string): Uint8Array;
  writeFile(path: string, text: string): void;
  today(): string;
  connect(url: string, serviceKey: string): RpcClient;
  out(line: string): void;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every charge code a mapping declares: the default catalogue when none is given. */
export function mappingCodes(m: MappingSpec): string[] {
  const codes = new Set<string>();
  for (const t of m.tables) {
    for (const shape of [t.unpivot, t.freight, t.breaks, t.bands, t.band_columns]) if (shape) codes.add(shape.charge.code);
    for (const c of Object.values(t.long?.charges ?? {})) codes.add(c.code);
    for (const c of t.charges) codes.add(c.code);
  }
  for (const c of m.constants) codes.add(c.code);
  return [...codes].sort();
}

const issueLine = (i: Issue) => `    ${i.code}${i.cell ? `  ${i.cell}` : ""}  ${i.message}`;
const day = (t: ImportTariff) => `${t.valid_from} → ${t.valid_to ?? "open (until further notice)"}`;

/** The offline report, as printed. */
export function formatReport(r: ImportReport, ctx: { tenant: string; asOf: string; catalogNote: string | null; reportPath: string }): string[] {
  const out: string[] = [];
  const statusText = { blocked: "BLOCKED", needs_acknowledgement: "NEEDS ACKNOWLEDGEMENT", ready: "READY" } as const;
  out.push(`rates import  ${r.file.name}  (${r.file.bytes} bytes${r.file.sha256 ? `, sha256 ${r.file.sha256.slice(0, 12)}…` : ""})`);
  out.push(`  mapping ${r.mapping.id}@${r.mapping.version} · tenant ${ctx.tenant} · as of ${ctx.asOf}`);
  if (ctx.catalogNote) out.push(`  ${ctx.catalogNote}`);
  out.push("");
  out.push(`status: ${statusText[r.activation.status]}${r.activation.unacknowledged.length > 0 && r.activation.status !== "blocked" ? ` (acknowledge: ${r.activation.unacknowledged.join(", ")})` : ""}`);
  out.push(`blocking issues: ${r.activation.blocking.length}`);
  for (const i of r.activation.blocking) out.push(issueLine(i));
  out.push(`warnings (a named reviewer acknowledges each code before activation): ${r.activation.warnings.length}`);
  for (const i of r.activation.warnings) out.push(issueLine(i));
  out.push("reconciliation:");
  for (const t of r.reconciliation.tables) {
    const reasons = [...Object.entries(t.skipped_by_reason), ...Object.entries(t.rejected_by_code)].map(([k, n]) => `${k} ${n}`).join(", ");
    out.push(`    table ${t.table} '${t.sheet}': ${t.data_rows} rows = ${t.mapped} mapped + ${t.skipped} skipped + ${t.rejected} rejected → ${t.lines} lines${reasons ? ` (${reasons})` : ""}  ${t.balanced ? "adds up" : "DOES NOT ADD UP"}`);
  }
  const tt = r.reconciliation.totals;
  out.push(`    total: ${tt.mapped} mapped + ${tt.skipped} skipped + ${tt.rejected} rejected → ${tt.lines} lines`);
  out.push(`tariffs: ${r.result.tariffs.length}`);
  for (const t of r.result.tariffs) out.push(`    ${t.id}  ${[...new Set(t.lines.map((l) => l.mode))].join("/")}  ${t.lines.length} lines  ${day(t)}  version ${t.version}`);
  const c = r.diff.counts;
  out.push(`diff against the previous snapshot: ${c.ADDED} added · ${c.REMOVED} removed · ${c.CHANGED} changed · ${c.VALIDITY_ONLY} validity only · ${c.UNCHANGED} unchanged`);
  for (const row of r.diff.rows.filter((x) => x.bucket === "CHANGED").slice(0, 10)) {
    out.push(`    ${row.key_text}: ${row.changes.map((ch) => `${ch.field} ${ch.old} → ${ch.new}${ch.delta_pct ? ` (${ch.delta_pct} %)` : ""}`).join("; ")}  ${row.new?.source ?? ""}`);
  }
  const dropped = r.diff.coverage.filter((l) => l.status === "dropped");
  if (dropped.length > 0) out.push(`    lanes dropped: ${dropped.map((l) => `${l.origin} → ${l.destination} (${l.carrier})`).join(", ")}`);
  if (r.preview) {
    const p = r.preview;
    out.push(`preview with the reviewer's valid_to ${p.valid_to} (not stored; the database applies the reviewer's date at activation):`);
    out.push(`    would be ${statusText[p.activation.status]}; ${p.tariffs.reduce((n, t) => n + t.lines.length, 0)} lines would end ${p.valid_to} where open`);
    for (const i of p.activation.blocking) out.push(issueLine(i));
  }
  out.push(`report: ${ctx.reportPath}`);
  return out;
}

/** `npm run rates -- …` with its effects injected; returns the exit code. */
export async function runRatesCli(argv: readonly string[], deps: CliDeps): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv], allowPositionals: true,
      options: {
        mapping: { type: "string" }, tenant: { type: "string" }, "as-of": { type: "string" }, "valid-to": { type: "string" },
        previous: { type: "string" }, catalog: { type: "string" }, upload: { type: "boolean" }, help: { type: "boolean" },
      },
    });
  } catch (e) {
    deps.out(`${e instanceof Error ? e.message : String(e)}\n\n${USAGE}`);
    return 2;
  }
  const { values: v, positionals } = parsed;
  if (v.help) {
    deps.out(USAGE);
    return 0;
  }
  const [command, path, ...rest] = positionals;
  const fail = (why: string): number => {
    deps.out(`${why}\n\n${USAGE}`);
    return 2;
  };
  if (command !== "import" || !path || rest.length > 0 || !v.mapping) return fail("expected: import <file> --mapping <file.yaml>");
  const asOf = v["as-of"] ?? deps.today();
  if (!isIsoDate(asOf)) return fail(`--as-of '${asOf}' is not a date (YYYY-MM-DD)`);
  if (v["valid-to"] !== undefined && !isIsoDate(v["valid-to"])) return fail(`--valid-to '${v["valid-to"]}' is not a date (YYYY-MM-DD)`);
  const tenant = v.tenant ?? "local";
  if (v.upload && !UUID.test(tenant)) return fail("--upload needs --tenant <the tenant's uuid>");

  const load = (p: string, what: string): Uint8Array | null => {
    try {
      return deps.readFile(p);
    } catch {
      deps.out(`cannot read the ${what} '${p}'`);
      return null;
    }
  };
  const json = (p: string, what: string): unknown => {
    const b = load(p, what);
    if (!b) return undefined;
    try {
      return JSON.parse(new TextDecoder().decode(b));
    } catch {
      deps.out(`the ${what} '${p}' is not JSON`);
      return undefined;
    }
  };
  const bytes = load(path, "rate file");
  const mappingBytes = load(v.mapping, "mapping");
  if (!bytes || !mappingBytes) return 2;
  const m = parseMappingYaml(new TextDecoder().decode(mappingBytes));
  if (!m.ok) {
    deps.out(`the mapping '${v.mapping}' does not validate:`);
    for (const i of m.issues) deps.out(issueLine(i));
    return 2;
  }
  let previous: ImportTariff[] = [];
  if (v.previous) {
    const p = json(v.previous, "previous snapshot");
    if (p === undefined) return 2;
    previous = (Array.isArray(p) ? p : [p]) as ImportTariff[];
  }
  let catalog: Catalog = { charge_codes: mappingCodes(m.mapping) };
  let catalogNote: string | null = `no --catalog: charge codes are checked against the mapping's own (${catalog.charge_codes.join(", ")}), so INGEST_UNKNOWN_CHARGE_CODE cannot fire`;
  if (v.catalog) {
    const c = json(v.catalog, "catalogue") as Catalog | undefined;
    if (c === undefined) return 2;
    if (!Array.isArray(c.charge_codes)) {
      deps.out(`the catalogue '${v.catalog}' has no "charge_codes" list`);
      return 2;
    }
    catalog = c;
    catalogNote = null;
  }

  const file = { name: basename(path), bytes };
  const report = await importRateFile(file, m.mapping, {
    tenantId: tenant, asOf, catalog, previous, ...(v["valid-to"] !== undefined ? { reviewerValidTo: v["valid-to"] } : {}),
  });
  const reportPath = join(tmpdir(), "quoteagent-rates", `${basename(path).replace(/[^A-Za-z0-9._-]/g, "_")}.${(report.file.sha256 ?? "unread").slice(0, 8)}.report.json`);
  deps.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  for (const line of formatReport(report, { tenant, asOf, catalogNote, reportPath })) deps.out(line);

  if (v.upload) {
    const url = deps.env.SUPABASE_URL ?? "";
    const key = deps.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
    if (!url || !key) {
      deps.out("--upload needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment");
      return 2;
    }
    const record = importRecord(report, file, m.mapping, { tenantId: tenant, createdBy: "rates-cli" });
    const violations = recordViolations(record);
    if (violations.length > 0) {
      deps.out(`not uploaded — the import would be refused: ${violations.join("; ")}`);
      return 2;
    }
    const client = deps.connect(url, key);
    const { data, error } = await client.rpc("create_rate_import", record);
    if (error || typeof data !== "string") {
      deps.out(`upload failed: ${error?.message ?? "no import id returned"}`);
      return 2;
    }
    deps.out(`uploaded: draft import ${data} on ${new URL(url).host}, stored ${(await client.status(data)) ?? "?"} — a reviewer activates it in the dashboard`);
  }
  return report.activation.status === "blocked" ? 1 : 0;
}

/** The real effects: files, the clock, a Supabase client with the service role. */
export const realDeps = (): CliDeps => ({
  env: process.env,
  readFile: (p) => new Uint8Array(readFileSync(p)),
  writeFile: (p, text) => {
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, text);
  },
  today: () => new Date().toISOString().slice(0, 10),
  connect: (url, key) => {
    const sb = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
    return {
      rpc: (fn, args) => sb.rpc(fn, args),
      status: async (id) => ((await sb.from("rate_imports").select("status").eq("id", id).maybeSingle()).data as { status: string } | null)?.status ?? null,
    };
  },
  out: (line) => console.log(line),
});

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  ensureLocalUnlocode(); // the downloaded UN/LOCODE port list, when present (ASSUMPTIONS.md C5)
  process.exitCode = await runRatesCli(process.argv.slice(2), realDeps());
}
