import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { runRatesCli, realDeps } from "../apps/cli/src/rates.js";
import { readMockWorld, redateMockWorld, tenantRuntime } from "../packages/agents/src/mock-world/load.js";
import { SupabaseCanonicalTariffSource } from "../packages/agents/src/sources/canonical.js";
import { CompositeTariffSource } from "../packages/agents/src/sources/composite.js";
import { StaticTariffSource } from "../packages/agents/src/sources/tariff-source.js";
import { price, type PriceInput } from "../packages/core/src/pricing/engine.js";
import type { PricingResult } from "../packages/core/src/pricing/types.js";
import { normalizeCargo } from "../packages/core/src/request/normalize.js";
import type { Cargo } from "../packages/core/src/request/schema.js";
import { loadTariff, type TariffMode, type TariffWire } from "../packages/core/src/tariff/model.js";
import {
  closeTariff, importRateFile, importRecord, parseActiveSnapshots, parseMappingYaml, recordViolations,
  type Catalog, type ImportRecord, type ImportReport,
} from "../packages/rates/src/index.js";
import { G03_MAPPING, G03_SHEETS } from "../packages/rates/src/testing/golden/g03.js";
import { xlsxBytes, type CellSpec } from "../packages/rates/src/testing/workbook.js";

/**
 * The rate-ingestion end to end (npm run eval:ingest-e2e; P2a final review), on the LOCAL Supabase stack — its
 * keys from SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY, else from `supabase status -o env`
 * (never a .env):
 *   1. G03, G05 (the corrected sheet, until further notice) and G07 go the producer's way:
 *      get_mapping_active_snapshots → importRateFile → importRecord → create_rate_import (service role, 0039's
 *      overload), stored ready or blocked with the record's provenance and diff base;
 *   2. a reviewer activates each — G05 with an end date, written on its snapshot, its tariff and every line;
 *   3. get_tariff_snapshots → the production CompositeTariffSource prices one request per sheet; the totals equal
 *      the same tariffs priced from a StaticTariffSource, and each receipt's hash is the record's canonical_hash;
 *   4. a Q2 sheet of G03's mapping (tariff renamed, two lanes dropped) through the CLI's --upload is diffed
 *      against the active Q1 — INGEST_LANE_DROPPED, REMOVED rows — and stores Q1's snapshot as its base; a stale
 *      base is refused; activating Q2 supersedes Q1 by mapping from Q2's start.
 * Skips (exit 0) while the tree has no migration 0039; with it, a database without get_mapping_active_snapshots
 * fails. Per-run tenant; the rows stay (service_role cannot delete evidence); the seeded user is removed.
 */

const REPO = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, REPO));

function localKeys(): { url: string; anon: string; service: string } {
  let { SUPABASE_URL: url = "", SUPABASE_ANON_KEY: anon = "", SUPABASE_SERVICE_ROLE_KEY: service = "" } = process.env;
  if (!url || !anon || !service) {
    const out = execFileSync("supabase", ["status", "-o", "env"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const kv = new Map(out.split("\n").flatMap((l) => {
      const m = /^([A-Z_]+)="?(.*?)"?$/.exec(l.trim());
      return m ? [[m[1]!, m[2]!] as const] : [];
    }));
    [url, anon, service] = [kv.get("API_URL") ?? "", kv.get("ANON_KEY") ?? "", kv.get("SERVICE_ROLE_KEY") ?? ""];
  }
  if (!url || !anon || !service) throw new Error("no local stack keys: set SUPABASE_URL / _ANON_KEY / _SERVICE_ROLE_KEY or run `supabase start`");
  if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error(`eval:ingest-e2e runs on the local stack only, not ${new URL(url).host}`);
  return { url, anon, service };
}

const { url, anon, service } = localKeys();
const admin = createClient(url, service, { auth: { autoRefreshToken: false, persistSession: false } });
const T = randomUUID();
const EMAIL = "ingest-e2e-reviewer@test.local";
const PW = "Test-INGEST-e2e-41c7a9";
const AS_OF = "2026-11-27";
let pass = true;
const check = (label: string, ok: boolean, detail?: unknown): void => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${ok || detail === undefined ? "" : `  — ${JSON.stringify(detail).slice(0, 400)}`}`);
  if (!ok) pass = false;
};
const must = <R extends { error: { message: string } | null }>(r: R, what: string): R => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r;
};

async function deleteUser(): Promise<void> {
  const { data } = await admin.auth.admin.listUsers({ page: 1, perPage: 200 });
  const u = data?.users.find((x) => x.email === EMAIL);
  if (u) await admin.auth.admin.deleteUser(u.id);
}

/** The diff base as rate_imports stores it: the record's, ids sorted. */
const sortedBase = (b: ImportRecord["p_diff_base"]) => ({ ...b, snapshots: [...b.snapshots].sort((x, y) => (x.id < y.id ? -1 : 1)) });
const storedBaseMatches = (stored: unknown, b: ImportRecord["p_diff_base"]): boolean => {
  const s = stored as { mapping_id?: string; snapshots?: unknown } | null;
  return !!s && (s.mapping_id === undefined || s.mapping_id === b.mapping_id) && isDeepStrictEqual(s.snapshots, sortedBase(b).snapshots);
};

interface Produced { id: string; report: ImportReport; record: ImportRecord }

/** The producer's path, as `rates import --upload` takes it, for an in-memory file and mapping. */
async function produce(name: string, bytes: Uint8Array, mappingYaml: string, catalog: Catalog, reviewerValidTo?: string): Promise<Produced> {
  const m = parseMappingYaml(mappingYaml);
  if (!m.ok) throw new Error(`${name}: ${m.issues.map((i) => i.message).join("; ")}`);
  const rows = must(await admin.rpc("get_mapping_active_snapshots", { p_tenant_id: T, p_mapping_id: m.mapping.mapping }), "get_mapping_active_snapshots");
  const active = parseActiveSnapshots(rows.data, { tenantId: T, mappingId: m.mapping.mapping });
  if (!active.ok) throw new Error(`${name}: ${active.errors.join("; ")}`);
  const file = { name, bytes };
  const report = await importRateFile(file, m.mapping, {
    tenantId: T, asOf: AS_OF, catalog, active: active.active, ...(reviewerValidTo ? { reviewerValidTo } : {}),
  });
  const record = importRecord(report, file, m.mapping, { tenantId: T, createdBy: "eval:ingest-e2e" });
  const violations = recordViolations(record);
  if (violations.length > 0) throw new Error(`${name}: ${violations.join("; ")}`);
  const { data } = must(await admin.rpc("create_rate_import", record), `create_rate_import ${name}`);
  return { id: data as string, report, record };
}

const cargo = (c: Partial<Cargo>): Cargo => ({
  containers: [], pieces: [], stated_total_weight: null, stated_total_volume: null, commodity: null, dangerous_goods: null,
  temperature_controlled: null, ...c,
});
const piece = (qty: number, kg: string, stackable: boolean | null) => ({
  qty, length: { value: "120", unit: "cm" as const }, width: { value: "80", unit: "cm" as const }, height: { value: "100", unit: "cm" as const },
  weight_each: { value: kg, unit: "kg" as const }, stackable,
});
const totals = (r: PricingResult): string => (r.kind === "priced"
  ? r.candidates.map((o) => `${o.carrier}:${o.totals.quote.minor}${o.totals.quote.currency}`).join(" ")
  : `${r.kind}:${"reason" in r ? r.reason : ""}`);

/** G03's next quarter: the sheet renamed FCL Q2, valid 01.04.–30.06.2027, two lanes gone; its mapping v3 names tariff elbkai-fcl-q2. */
async function q2Files(dir: string): Promise<{ sheet: string; mapping: string; catalog: string }> {
  const rows = G03_SHEETS[0]!.rows!.map((r) => [...r]);
  const data = rows.slice(5).filter((r) => r[1] !== "Bremerhaven" || r[2] === "HCMC"); // drops Singapore and Jebel Ali
  const q2: CellSpec[][] = [["Elbkai Logistik – Seefracht FCL Q2/2027 (Einkauf)"], ...rows.slice(1, 5),
    ...data.map((r) => (r.length > 1 ? r.map((v, i) => (i === 4 ? "01.04.2027" : i === 5 ? "30.06.2027" : v)) : r))];
  const note = q2.findIndex((r) => typeof r[0] === "string" && r[0].startsWith("***")) + 1;
  const sheet = join(dir, "elbkai-fcl-q2.xlsx");
  writeFileSync(sheet, await xlsxBytes([{ name: "FCL Q2", rows: q2, merges: [`A${note}:N${note}`], hiddenCols: ["K"] }]));
  const mapping = join(dir, "elbkai-fcl-q2.yaml");
  writeFileSync(mapping, G03_MAPPING.replace("version: 2", "version: 3").replace("id: elbkai-fcl-q1", "id: elbkai-fcl-q2").replaceAll("FCL Q1", "FCL Q2"));
  const catalog = join(dir, "catalog.json");
  writeFileSync(catalog, JSON.stringify({ charge_codes: ["OF", "BAF", "ETS"] }));
  return { sheet, mapping, catalog };
}

async function main(): Promise<void> {
  console.log(`eval:ingest-e2e against ${new URL(url).host}`);
  const probe = await admin.rpc("get_mapping_active_snapshots", { p_tenant_id: T, p_mapping_id: "probe" });
  if (probe.error?.code === "PGRST202") {
    const inTree = readdirSync(new URL("supabase/migrations/", REPO)).some((f) => f.startsWith("0039_"));
    console.log(inTree ? "  FAIL  the database has no get_mapping_active_snapshots: apply migration 0039"
      : "SKIP  eval:ingest-e2e — needs migration 0039 (get_mapping_active_snapshots, create_rate_import's diff base), not in this tree yet");
    process.exit(inTree ? 1 : 0);
  }
  await deleteUser();
  must(await admin.from("tenants").insert({ id: T, name: `eval:ingest-e2e ${new Date().toISOString()}` }), "seed tenant");
  const { data: u, error: ue } = await admin.auth.admin.createUser({ email: EMAIL, password: PW, email_confirm: true });
  if (ue || !u.user) throw ue ?? new Error("createUser");
  must(await admin.from("profiles").upsert({ user_id: u.user.id, tenant_id: T }), "seed profile");
  const reviewer: SupabaseClient = createClient(url, anon, { auth: { autoRefreshToken: false, persistSession: false } });
  must(await reviewer.auth.signInWithPassword({ email: EMAIL, password: PW }), "sign in");
  const activate = async (p: Produced, validTo?: string) => reviewer.rpc("activate_rate_import", {
    p_import_id: p.id, p_acknowledged_warning_codes: p.report.activation.unacknowledged, ...(validTo ? { p_reviewer_valid_to: validTo } : {}),
  });
  const dir = mkdtempSync(join(tmpdir(), "ingest-e2e-"));
  try {
    console.log("1. G03, G05 (corrected) and G07: importRateFile → the record → create_rate_import");
    const catalogOf = (id: string) => (JSON.parse(read(`evals/ingest/${id}/expected.json`).toString("utf8")) as { catalog: Catalog }).catalog;
    const golden = async (id: string, file: string, validTo?: string) =>
      produce(file, new Uint8Array(read(`evals/ingest/${id}/${file}`)), read(`evals/ingest/${id}/mapping.yaml`).toString("utf8"), catalogOf(id), validTo);
    const cases = { G03: await golden("G03", "sheet.xlsx"), G05: await golden("G05", "sheet-fixed.xlsx", "2027-01-31"), G07: await golden("G07", "sheet.xlsx") };
    for (const [id, p] of Object.entries(cases)) {
      const row = must(await admin.from("rate_imports").select("*").eq("id", p.id).single(), `read ${id}`).data as Record<string, unknown>;
      const want = p.report.activation.status === "blocked" ? "blocked" : "ready";
      check(`${id}: stored ${want}, its provenance and its diff base (a first import: none) as the record sent them`,
        row.status === want && isDeepStrictEqual(row.provenance, JSON.parse(JSON.stringify(p.record.p_provenance)))
          && storedBaseMatches(row.diff_base, p.record.p_diff_base) && p.record.p_diff_base.snapshots.length === 0,
        { status: row.status, keys: Object.keys(row), diff_base: row.diff_base });
    }

    console.log("2. a reviewer activates each (G05 with the end date 2027-01-31)");
    for (const [id, p] of Object.entries(cases)) {
      const act = await activate(p, id === "G05" ? "2027-01-31" : undefined);
      check(`${id}: activated`, act.error === null, act.error?.message);
    }
    const snaps = must(await admin.from("tariff_snapshots").select("*").eq("tenant_id", T), "read snapshots").data as Record<string, unknown>[];
    const snapOf = (p: Produced) => snaps.find((s) => s.import_id === p.id)!;
    const g05 = snapOf(cases.G05) as { valid_to: string; reviewer_valid_to: string; canonical_hash: unknown; tariff: TariffWire };
    check("G05: the reviewer's end date is written on the snapshot, its tariff and every line",
      g05.valid_to === "2027-01-31" && g05.reviewer_valid_to === "2027-01-31" && g05.tariff.valid_to === "2027-01-31"
        && g05.tariff.lines.every((l) => l.valid_to === "2027-01-31") && loadTariff(g05.tariff).ok, { valid_to: g05.valid_to });
    for (const id of ["G03", "G07"] as const) {
      const s = snapOf(cases[id]) as { canonical_hash: unknown; provenance: { lines?: unknown[] } };
      const lines = cases[id].record.p_provenance.lines.filter((l) => l.tariff_id === cases[id].record.p_tariffs[0]!.id);
      check(`${id}: the snapshot keeps the record's canonical_hash and its lines' provenance`,
        s.canonical_hash === cases[id].record.p_tariffs[0]!.canonical_hash && isDeepStrictEqual(s.provenance.lines, JSON.parse(JSON.stringify(lines))),
        { canonical_hash: s.canonical_hash });
    }

    console.log("3. get_tariff_snapshots → the production composite source prices as the static tariffs do");
    const world0 = readMockWorld();
    const g07Zone = Object.values(cases.G07.report.result.tariffs[0]!.zone_tables ?? {}).flat().find((z) => z.id === "EK-DE-1") as
      { prefixes?: string[]; ranges?: { from: string }[] } | undefined;
    const prefix = g07Zone?.prefixes?.[0] ?? g07Zone?.ranges?.[0]?.from ?? "";
    const requests: { id: keyof typeof cases; tenant: string; asOf: string; input: PriceInput; closeOn?: string }[] = [
      { id: "G03", tenant: "elbkai", asOf: "2027-01-15", input: { mode: "FCL", origin: "DEHAM", destination: "CNSHA", ready_date: null,
        cargo: normalizeCargo(cargo({ containers: [{ type_raw: "40HC", qty: 2 }] })) } },
      { id: "G05", tenant: "lumenstrait", asOf: "2026-12-15", closeOn: "2027-01-31", input: { mode: "AIR", origin: "SIN", destination: "FRA", ready_date: null,
        cargo: normalizeCargo(cargo({ pieces: [piece(3, "140", null)] })) } },
      { id: "G07", tenant: "elbkai", asOf: "2026-12-15", input: { mode: "LTL", origin: "DE-20095", destination: `DE-${prefix.padEnd(5, "0")}`, ready_date: null,
        cargo: normalizeCargo(cargo({ pieces: [piece(2, "180", true)] })) } },
    ];
    for (const q of requests) {
      const p = cases[q.id];
      const ctx = tenantRuntime(redateMockWorld(world0, q.asOf).world, q.tenant).context(q.asOf);
      const lane = { mode: q.input.mode as TariffMode, origin: q.input.origin, destination: q.input.destination, asOf: q.asOf };
      const hosted = new CompositeTariffSource([{ snapshot: async () => [] }, new SupabaseCanonicalTariffSource(admin, () => q.asOf)]);
      const stat = new StaticTariffSource({ [T]: p.report.result.tariffs.map((t) => (q.closeOn ? closeTariff(t, q.closeOn) : (t as TariffWire))) });
      const [a, b] = [price(q.input, await hosted.snapshot(T, lane), ctx), price(q.input, await stat.snapshot(T), ctx)];
      const receipt = a.kind === "priced" ? a.candidates[0]!.legs[0]!.lines[0]!.receipt : null;
      const loaded = loadTariff(q.closeOn ? closeTariff(p.report.result.tariffs[0]!, q.closeOn) : p.report.result.tariffs[0]);
      const core = p.record.p_tariffs[0]!.canonical_hash ?? (loaded.ok ? loaded.tariff.content_hash : "");
      check(`${q.id}: hosted ${totals(a)} = static ${totals(b)}; the receipt names the tariff's core hash`,
        a.kind === "priced" && totals(a) === totals(b) && receipt?.content_hash === core, { hosted: totals(a), static: totals(b) });
    }

    console.log("4. a Q2 sheet of G03's mapping through the CLI's --upload, against the active Q1; then supersession by mapping");
    const q1 = snapOf(cases.G03) as { id: string; content_hash: string };
    const files = await q2Files(dir);
    const out: string[] = [];
    let q2report: ImportReport | null = null;
    const code = await runRatesCli(["import", files.sheet, "--mapping", files.mapping, "--catalog", files.catalog, "--tenant", T, "--as-of", AS_OF, "--upload"], {
      ...realDeps(), env: { SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: service }, out: (l) => out.push(l),
      writeFile: (_p, text) => { q2report = JSON.parse(text) as ImportReport; },
    });
    const q2id = /uploaded: import ([0-9a-f-]{36})/.exec(out.join("\n"))?.[1];
    if (!q2report || !q2id) throw new Error(`Q2 upload: ${out.slice(-3).join(" | ")}`);
    const q2 = q2report as ImportReport;
    const dropped = q2.issues.filter((i) => i.code === "INGEST_LANE_DROPPED");
    check("the CLI diffs Q2 against the active Q1: INGEST_LANE_DROPPED for the two lanes gone, REMOVED rows, and says so",
      code === 0 && dropped.length === 2 && q2.diff.counts.REMOVED > 0 && out.some((l) => l.startsWith("diff against the active snapshots of mapping elbkai/fcl-wide")),
      { code, dropped: dropped.map((i) => i.message), counts: q2.diff.counts });
    const q2row = must(await admin.from("rate_imports").select("diff_base, status").eq("id", q2id).single(), "read Q2").data as { diff_base: unknown };
    const base = { mapping_id: "elbkai/fcl-wide", snapshots: [{ id: q1.id, content_hash: q1.content_hash }] };
    check("its stored diff base is Q1's snapshot, as get_mapping_active_snapshots gave it", storedBaseMatches(q2row.diff_base, base), q2row.diff_base);
    const q2mapping = parseMappingYaml(readFileSync(files.mapping, "utf8"));
    if (!q2mapping.ok) throw new Error("the Q2 mapping does not validate");
    const q2file = { name: "elbkai-fcl-q2.xlsx", bytes: new Uint8Array(readFileSync(files.sheet)) };
    const q2p: Produced = { id: q2id, report: q2, record: importRecord(q2, q2file, q2mapping.mapping, { tenantId: T, createdBy: "rates-cli" }) };
    const actQ2 = await activate(q2p);
    const superseded = (actQ2.data as { superseded?: { id: string; cause: string; superseded_from: string }[] } | null)?.superseded ?? [];
    check("activating Q2 supersedes Q1 by mapping (renamed tariff) from Q2's start",
      actQ2.error === null && superseded.some((s) => s.id === q1.id && /not in the new sheet of mapping elbkai\/fcl-wide/.test(s.cause) && s.superseded_from === "2027-04-01"),
      actQ2.error?.message ?? superseded);
    const inEffect = async (asOf: string) => ((must(await admin.rpc("get_tariff_snapshots", { p_tenant_id: T, p_mode: "FCL", p_as_of: asOf }), "get_tariff_snapshots").data ?? []) as { tariff_id: string }[])
      .map((s) => s.tariff_id).sort();
    const [feb, apr] = [await inEffect("2027-02-15"), await inEffect("2027-04-15")];
    // get_tariff_snapshots returns every ACTIVE snapshot (started or not — the matcher picks by date, so a
    // not-yet-valid rate escalates rate_not_yet_valid instead of looking like a missing lane) plus superseded
    // ones still in effect at as-of: on 15 Feb that is Q1 (in effect) and Q2 (active, starts 1 Apr).
    check("on 2027-02-15: Q1 (in effect) and Q2 (active, not started); on 2027-04-15: Q2 only",
      isDeepStrictEqual([feb, apr], [["elbkai-fcl-q1", "elbkai-fcl-q2"], ["elbkai-fcl-q2"]]), { feb, apr });
    const g03status = (must(await admin.from("rate_imports").select("status").eq("id", cases.G03.id).single(), "read G03").data as { status: string }).status;
    check("the Q1 import is superseded", g03status === "superseded", g03status);
    const stale = await admin.rpc("create_rate_import", { ...q2p.record, p_file_name: "elbkai-fcl-q2-again.xlsx" });
    const empty = await admin.rpc("create_rate_import", { ...q2p.record, p_file_name: "elbkai-fcl-q2-nobase.xlsx", p_diff_base: { mapping_id: "elbkai/fcl-wide", snapshots: [] } });
    check("a stale base (Q1's, now superseded) or an empty one while Q2 is active is refused (QA409: re-read and recompute)",
      stale.error?.code === "QA409" && empty.error?.code === "QA409", [stale.error ?? "accepted", empty.error ?? "accepted"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await deleteUser();
  }
  console.log(pass ? "eval:ingest-e2e PASS" : "eval:ingest-e2e FAIL");
  process.exit(pass ? 0 : 1);
}

await main();
