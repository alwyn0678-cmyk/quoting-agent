import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createLlmFromEnv } from "../packages/agents/src/index.js";
import { runAgentV2 } from "../packages/agents/src/pipeline/run.js";
import { mockTenantConfig } from "../packages/agents/src/pipeline/tenant.js";
import { readMockWorld } from "../packages/agents/src/mock-world/load.js";
import { SupabaseLegacyTariffSource } from "../packages/agents/src/sources/tariff-source.js";
import { SupabaseCanonicalTariffSource } from "../packages/agents/src/sources/canonical.js";
import { CompositeTariffSource } from "../packages/agents/src/sources/composite.js";
import { loadTariff, type Tariff, type TariffWire } from "../packages/core/src/tariff/model.js";
import { price, type PriceInput } from "../packages/core/src/pricing/engine.js";
import { normalizeCargo } from "../packages/core/src/request/normalize.js";
import { scoreFixture, type Fixture } from "./score.js";

/**
 * Live proof of P2a rate activation → hosted pricing (npm run eval:live-rates; P2a B2). Against a
 * Supabase stack (run it on the LOCAL one: `supabase status -o env`), with the replayed model recordings
 * (no provider key, no tokens):
 *   1. the worker path stores a ready import — an AIR and an LTL tariff cut from the mock world's Linkport
 *      tariff, each with loadTariff's hash as canonical_hash, with one warning and its per-line provenance —
 *      through create_rate_import (service_role; 0039's overload with the diff base; the broken import of §4
 *      uses 0036's signature); another reconciliation shape is refused;
 *   2. activation is the reviewer's: service_role cannot, another tenant's reviewer cannot, the missing
 *      acknowledgement is refused, the acknowledged one activates (each snapshot with its own lines' provenance
 *      and its canonical_hash); a second call returns the same result; a new import of the mapping without its
 *      diff base is then refused (QA409);
 *   3. the golden fixtures m29 (air AMS → JFK) and m36 (groupage Venlo → Frankfurt) price through the
 *      production CompositeTariffSource (legacy cards + activated snapshots) on the live database and
 *      score exactly as they do on the static mock world (same totals, every option); every receipt's
 *      content hash is the snapshot's canonical_hash (the reader checks loadTariff's against it);
 *   4. a snapshot that fails the strict loader (a tenant's AIR tariff naming an unlisted airport) makes an
 *      AIR request escalate tariff_config_error naming that snapshot — never a crash;
 *   5. an open-ended (INGEST_UFN) LTL tariff is refused without the reviewer's end date; with it, the
 *      snapshot passes loadTariff (the tariff and every line end on that date), records the date as the
 *      reviewer's, and m36 prices from it exactly as on the static mock world; the same mapping's earlier
 *      sheet (§4's broken AIR tariff, not in this one) is superseded and no longer read;
 *   6. a supplier's next-period sheet (a renamed AIR tariff that starts later) reaches the engine: with the
 *      as-of in the first period both tariffs come back; a request made and ready inside the second period
 *      prices from it; one made in the first period with a ready date in the second prices from the second
 *      period's tariff too (a line must be valid on the pricing date — the ready date — alone, ASSUMPTIONS
 *      H4) and says from when its rates apply; one ready before either starts escalates rate_not_yet_valid.
 * Per-run tenants; the rows stay (service_role cannot delete evidence); the seeded users are removed.
 * Requires SUPABASE_URL + SUPABASE_ANON_KEY + SUPABASE_SERVICE_ROLE_KEY.
 */

const url = process.env.SUPABASE_URL ?? "";
const anonKey = process.env.SUPABASE_ANON_KEY ?? "";
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
if (!url || !anonKey || !serviceKey) {
  console.error("SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY required");
  process.exit(1);
}
console.log(`eval:live-rates against ${new URL(url).host}`);

const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

function must<T extends { error: unknown }>(res: T, what: string): T {
  if (res.error) throw new Error(`${what} failed: ${res.error instanceof Error ? res.error.message : JSON.stringify(res.error)}`);
  return res;
}

const RUN = new Date().toISOString();
const T = randomUUID(); // the forwarder whose rate sheet is activated
const TW = randomUUID(); // another tenant: a foreign reviewer, and a broken snapshot of its own
const EMAIL_T = "rates-reviewer@test.local";
const EMAIL_W = "rates-other@test.local";
const TP = randomUUID(); // a forwarder whose supplier sends one sheet per period (§6)
const EMAIL_P = "rates-periods@test.local";
const PW = "Test-RATES-pw-5d81c9";
const VERSION = `eval-${RUN.slice(0, 10)}-${T.slice(0, 8)}`;

let pass = true;
const check = (label: string, ok: boolean, detail?: unknown): void => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${ok || detail === undefined ? "" : `  — ${JSON.stringify(detail)}`}`);
  if (!ok) pass = false;
};

async function deleteUserByEmail(email: string): Promise<void> {
  const { data } = must(await admin.auth.admin.listUsers({ page: 1, perPage: 200 }), "listUsers");
  const u = data.users.find((x) => x.email === email);
  if (u) must(await admin.auth.admin.deleteUser(u.id), `deleteUser ${email}`);
}
async function cleanup(): Promise<void> {
  await deleteUserByEmail(EMAIL_T);
  await deleteUserByEmail(EMAIL_W);
  await deleteUserByEmail(EMAIL_P);
}
async function seedTenant(tenantId: string, email: string, name: string): Promise<void> {
  must(await admin.from("tenants").insert({ id: tenantId, name: `eval:live-rates ${name} ${RUN}` }), `seed tenant ${name}`);
  const { data, error } = await admin.auth.admin.createUser({ email, password: PW, email_confirm: true });
  if (error || !data.user) throw error ?? new Error("createUser failed");
  must(await admin.from("profiles").upsert({ user_id: data.user.id, tenant_id: tenantId }), `seed profile ${email}`);
}
async function sessionFor(email: string): Promise<SupabaseClient> {
  const client = createClient(url, anonKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const { error } = await client.auth.signInWithPassword({ email, password: PW });
  if (error) throw error;
  return client;
}

/** The mock world's Linkport tariff, cut per mode into one canonical tariff for `tenantId`. */
function cut(tenantId: string, mode: "AIR" | "LTL", id: string): TariffWire {
  const [linkport] = readMockWorld().tariffs.linkport as TariffWire[];
  const lines = linkport!.lines.filter((l) => l.mode === mode);
  return {
    ...linkport!, id, tenant_id: tenantId, version: VERSION, source: { kind: "sheet", ref: `eval:live-rates ${mode}` },
    ...(mode === "AIR" ? { zone_tables: undefined } : {}), lines,
  };
}
const fileSha = (s: string) => createHash("sha256").update(s).digest("hex");

/** The reconciliation contract (packages/rates): one table per tariff here, one source row per line. */
function reconciliation(tariffs: TariffWire[]) {
  const lines = tariffs.reduce((n, t) => n + t.lines.length, 0);
  return {
    tables: tariffs.map((t, i) => ({
      sheet: `Rates ${t.id}`, table: i + 1, data_rows: t.lines.length, mapped: t.lines.length, skipped: 0, rejected: 0, lines: t.lines.length,
      skipped_by_reason: {}, rejected_by_code: {}, balanced: true,
    })),
    totals: { mapped: lines, skipped: 0, rejected: 0, lines },
  };
}

/** Per-line provenance as packages/rates' LineProvenance gives it (cells INVENTED: one row per line). */
function provenance(tariffs: TariffWire[]) {
  return {
    lines: tariffs.flatMap((t) => t.lines.map((l, i) => ({
      line_id: l.id, tariff_id: t.id, source_ref: l.source_ref, cell: `Rates ${t.id}!B${i + 2}`,
      charges: Object.fromEntries(l.charges.map((c, j) => [c.id, `Rates ${t.id}!${String.fromCharCode(70 + j)}${i + 2}`])), included: [],
    }))),
  };
}

const MAPPING = "eval/linkport-mock";

/** A candidate tariff with its canonical_hash — loadTariff's content hash, what receipts name (0039) — as the
 *  producer computes it: none on an open-ended (UFN) tariff, whose end is the reviewer's. §4's broken tariff
 *  stands for one a later, stricter loader refuses: it loaded when it was imported, so it carries a hash (a
 *  placeholder here — the reader names its load failure first). */
function withCanonicalHash(t: TariffWire): Record<string, unknown> {
  const wire = JSON.parse(JSON.stringify(t)) as Record<string, unknown>;
  if (wire.valid_to === undefined) return wire;
  const r = loadTariff(t);
  return { ...wire, canonical_hash: r.ok ? r.tariff.content_hash : "0".repeat(64) };
}

/** The diff base as the CLI reads it: the mapping's active snapshots (get_mapping_active_snapshots, 0039). */
async function diffBase(tenantId: string): Promise<{ mapping_id: string; snapshots: { id: string; content_hash: string }[] }> {
  const { data } = must(await admin.rpc("get_mapping_active_snapshots", { p_tenant_id: tenantId, p_mapping_id: MAPPING }), "read the diff base");
  const rows = (data ?? []) as { snapshot_id: string; content_hash: string }[];
  return { mapping_id: MAPPING, snapshots: rows.map((s) => ({ id: s.snapshot_id, content_hash: s.content_hash })) };
}

/** Stores an import through create_rate_import: with provenance and the diff base by 0039's overload, without
 *  either by 0036's signature (valid only while the mapping has no active snapshot). */
async function createImport(tenantId: string, tariffs: TariffWire[], issues: unknown[], file: string, withProvenance = false): Promise<string> {
  const { data, error } = await admin.rpc("create_rate_import", {
    p_tenant_id: tenantId, p_file_sha256: fileSha(`${file}:${RUN}`), p_file_name: file,
    p_mapping_id: MAPPING, p_mapping_version: 1, p_mapping_spec: { mapping: MAPPING, version: 1 },
    p_mapping_fingerprint: "eval-fingerprint", p_issues: issues, p_reconciliation: reconciliation(tariffs),
    p_tariffs: tariffs.map(withCanonicalHash), p_diff: { added: tariffs.map((t) => t.id), removed: [], changed: [] }, p_created_by: "eval:live-rates",
    ...(withProvenance ? { p_provenance: provenance(tariffs), p_diff_base: await diffBase(tenantId) } : {}),
  });
  if (error) throw new Error(`create_rate_import failed: ${error.message}`);
  return data as string;
}

const readFixture = (id: string): Fixture => JSON.parse(readFileSync(new URL(`./fixtures/${id}.json`, import.meta.url), "utf8")) as Fixture;

/** §6: the mock world's Linkport AIR tariff as one supplier period's sheet — its own id and validity, line
 *  ids prefixed with the tariff id (as the interpreter's are), lines inheriting the tariff's validity. */
function period(id: string, from: string, to: string): TariffWire {
  const w = cut(TP, "AIR", id);
  return { ...w, valid_from: from, valid_to: to, lines: w.lines.map(({ valid_from: _f, valid_to: _t, ...l }) => ({ ...l, id: `${id}:${l.id}` })) };
}
/** §6: a one-piece air request AMS → JFK with its cargo-ready date. */
const airRequest = (ready: string | null): PriceInput => ({
  mode: "AIR", origin: "AMS", destination: "JFK", ready_date: ready,
  cargo: normalizeCargo({
    containers: [], stated_total_weight: null, stated_total_volume: null, commodity: null, dangerous_goods: null, temperature_controlled: null,
    pieces: [{ qty: 1, length: { value: "120", unit: "cm" }, width: { value: "80", unit: "cm" }, height: { value: "100", unit: "cm" },
      weight_each: { value: "150", unit: "kg" }, stackable: null }],
  }),
});

async function main(): Promise<void> {
  await cleanup();
  await seedTenant(T, EMAIL_T, "forwarder");
  await seedTenant(TW, EMAIL_W, "other");
  await seedTenant(TP, EMAIL_P, "periods");
  const reviewer = await sessionFor(EMAIL_T);
  const other = await sessionFor(EMAIL_W);
  const periods = await sessionFor(EMAIL_P);

  // ── 1. the worker path stores a ready import ──
  console.log("create_rate_import (service_role)");
  const warning = { code: "INGEST_HIDDEN_COLUMN_IGNORED", severity: "warn", cell: "Rates!K1", message: "hidden column 'Int. Kosten' ignored" };
  const sheet = [cut(T, "AIR", "linkport-air"), cut(T, "LTL", "linkport-ltl")];
  const importId = await createImport(T, sheet, [warning], "linkport-q4.xlsx", true);
  const imp = must(await admin.from("rate_imports").select("status, diff_hash, provenance").eq("id", importId).single(), "read import").data!;
  check("the import is stored ready (warnings only), with the database's diff hash", imp.status === "ready" && /^[0-9a-f]{64}$/.test(imp.diff_hash), imp);
  check("the import holds its per-line provenance (by name through the API)",
    isDeepStrictEqual(imp.provenance, provenance(sheet)), imp.provenance);
  check("an identical call returns the same import (idempotent)",
    (await createImport(T, [cut(T, "AIR", "linkport-air"), cut(T, "LTL", "linkport-ltl")], [warning], "linkport-q4.xlsx", true)) === importId);
  const flat = await admin.rpc("create_rate_import", {
    p_tenant_id: T, p_file_sha256: fileSha(`flat:${RUN}`), p_file_name: "flat.xlsx", p_mapping_id: "eval/linkport-mock", p_mapping_version: 1,
    p_mapping_spec: { mapping: "eval/linkport-mock", version: 1 }, p_mapping_fingerprint: "eval-fingerprint", p_issues: [],
    p_reconciliation: { source_rows: 1, mapped: 1, skipped: 0, rejected: 0 }, p_tariffs: [cut(T, "AIR", "flat-air")], p_diff: {}, p_created_by: "eval:live-rates",
  });
  check("a reconciliation that is not { tables, totals } is refused, saying so", flat.error?.message.includes("reconciliation must be") === true, flat.error?.message);

  // ── 2. activation is the reviewer's ──
  console.log("activate_rate_import (reviewer)");
  const asWorker = await admin.rpc("activate_rate_import", { p_import_id: importId, p_acknowledged_warning_codes: [warning.code] });
  check("service_role cannot activate", asWorker.error !== null);
  const asOther = await other.rpc("activate_rate_import", { p_import_id: importId, p_acknowledged_warning_codes: [warning.code] });
  check("another tenant's reviewer cannot activate", asOther.error !== null);
  const unacked = await reviewer.rpc("activate_rate_import", { p_import_id: importId, p_acknowledged_warning_codes: [] });
  check("activation without acknowledging the warning is refused, naming it", unacked.error?.message.includes(warning.code) === true, unacked.error?.message);
  const { count: early } = await admin.from("tariff_snapshots").select("*", { count: "exact", head: true }).eq("tenant_id", T);
  check("no snapshot exists before the reviewer's activation", early === 0);
  const first = must(await reviewer.rpc("activate_rate_import", { p_import_id: importId, p_acknowledged_warning_codes: [warning.code] }), "activate");
  const result = first.data as { snapshots: { tariff_id: string }[]; diff_hash?: string };
  check("the acknowledged activation writes one snapshot per tariff", result.snapshots.map((s) => s.tariff_id).sort().join(",") === "linkport-air,linkport-ltl", result);
  // since migration 0042 the caller gets the hash-free copy; the import row keeps the full record (read as the worker)
  const stored = must(await admin.from("rate_imports").select("activation").eq("id", importId).single(), "read activation").data!.activation as { diff_hash?: string };
  check("the activation records the import's diff hash on the import row, and returns none", stored.diff_hash === imp.diff_hash && result.diff_hash === undefined);
  // read as the worker: since migration 0042 a browser session has no direct read of tariff_snapshots (its tariff holds buy rates)
  const snapProv = must(await admin.from("tariff_snapshots").select("tariff_id, provenance, canonical_hash").eq("import_id", importId), "read snapshot provenance").data ?? [];
  check("each snapshot carries the provenance of its own lines (a receipt's line links to its sheet cells)",
    snapProv.length === 2 && snapProv.every((s) => isDeepStrictEqual(s.provenance, provenance(sheet.filter((t) => t.id === s.tariff_id)))), snapProv);
  const canonicalOf = new Map(snapProv.map((s) => [s.tariff_id as string, s.canonical_hash as string]));
  check("each snapshot stores its tariff's canonical_hash (loadTariff's, as the producer computed it)",
    sheet.every((t) => canonicalOf.get(t.id) === withCanonicalHash(t).canonical_hash), Object.fromEntries(canonicalOf));
  const again = must(await reviewer.rpc("activate_rate_import", { p_import_id: importId, p_acknowledged_warning_codes: [] }), "activate again");
  check("a second activation returns the same result", JSON.stringify(again.data) === JSON.stringify(first.data));
  const audit = must(await reviewer.from("audit_log").select("event, actor_type, detail").eq("tenant_id", T).eq("event", "rate_import_activated"), "read audit").data ?? [];
  check("one audit row, a user's, naming the import (the reviewer reads it through RLS)",
    audit.length === 1 && audit[0]!.actor_type === "user" && (audit[0]!.detail as { import_id: string }).import_id === importId, audit);
  const noBase = await admin.rpc("create_rate_import", {
    p_tenant_id: T, p_file_sha256: fileSha(`nobase:${RUN}`), p_file_name: "nobase.xlsx", p_mapping_id: MAPPING, p_mapping_version: 1,
    p_mapping_spec: { mapping: MAPPING, version: 1 }, p_mapping_fingerprint: "eval-fingerprint", p_issues: [], p_reconciliation: reconciliation(sheet),
    p_tariffs: [withCanonicalHash({ ...cut(T, "AIR", "linkport-air"), version: `${VERSION}-b` })], p_diff: {}, p_created_by: "eval:live-rates",
  });
  check("a new import of the mapping without the diff base it was computed against is refused (QA409)",
    noBase.error?.code === "QA409" && noBase.error.message.includes("diff base"), noBase.error);

  // ── 3. golden fixtures price through the production composite source on the live database ──
  console.log("pricing through CompositeTariffSource (legacy cards + activated snapshots)");
  const llm = createLlmFromEnv({ QUOTEAGENT_MODEL: "demo/replay" });
  const tariffs = new CompositeTariffSource([new SupabaseLegacyTariffSource(admin), new SupabaseCanonicalTariffSource(admin)]);
  const tenant = { ...mockTenantConfig("linkport"), id: T };
  for (const id of ["m29-linkport-air-volume-wins", "m36-linkport-ltl-ldm-wins"]) {
    const fixture = readFixture(id);
    const out = await runAgentV2(fixture.input, { llm: llm.client, routing: llm.routing, tenant, tariffs }, { asOf: fixture.as_of });
    const score = scoreFixture(fixture, out);
    const receiptIds = new Set(JSON.stringify(out.pricing).match(/"tariff_id":"[^"]+"/g) ?? []);
    const receiptHashes = new Set(JSON.stringify(out.pricing).match(/"content_hash":"[0-9a-f]{64}"/g) ?? []);
    const tariffId = id.includes("air") ? "linkport-air" : "linkport-ltl";
    check(`${id}: quotes from the activated snapshot and scores as on the static mock world (${fixture.expected.quote?.totals.join(", ")})`,
      score.pass, score.checks.filter((c) => !c.pass));
    check(`${id}: every receipt names the activated tariff`, receiptIds.size === 1 && [...receiptIds][0]!.includes(tariffId), [...receiptIds]);
    check(`${id}: every receipt's content hash is the snapshot's canonical_hash`,
      receiptHashes.size === 1 && [...receiptHashes][0] === `"content_hash":"${canonicalOf.get(tariffId)}"`, [...receiptHashes]);
  }

  // ── 4. a snapshot the loader refuses → tariff_config_error naming it, never a crash ──
  console.log("a broken snapshot");
  const broken = cut(TW, "AIR", "broken-air");
  broken.lines = broken.lines.map((l) => ({ ...l, destination: { iata: "XXX" } }));
  const brokenImport = await createImport(TW, [broken], [], "broken.xlsx");
  must(await other.rpc("activate_rate_import", { p_import_id: brokenImport, p_acknowledged_warning_codes: [] }), "activate broken");
  const m29 = readFixture("m29-linkport-air-volume-wins");
  const out = await runAgentV2(m29.input, { llm: llm.client, routing: llm.routing, tenant: { ...mockTenantConfig("linkport"), id: TW }, tariffs }, { asOf: m29.as_of });
  check("the AIR request escalates tariff_config_error naming the broken snapshot",
    out.decision === "escalate" && out.escalation_reason === "tariff_config_error" && out.detail.includes("tariff 'broken-air'"), { reason: out.escalation_reason, detail: out.detail });

  // ── 5. INGEST_UFN: the reviewer's end date fills the snapshot, which loads and prices ──
  console.log("an open-ended (until further notice) tariff");
  const { valid_to: _open, ...openLtl } = cut(TW, "LTL", "ufn-ltl");
  const ufnIssue = { code: "INGEST_UFN", severity: "block", cell: "Rates!F2", message: "valid until further notice" };
  const ufnImport = await createImport(TW, [openLtl as unknown as TariffWire], [ufnIssue], "ufn.xlsx", true);
  const noDate = await other.rpc("activate_rate_import", { p_import_id: ufnImport, p_acknowledged_warning_codes: [] });
  check("without the reviewer's end date the UFN import is refused", noDate.error?.message.includes("INGEST_UFN") === true, noDate.error?.message);
  const END = "2026-12-31"; // the mock world's own end, so m36 must score exactly as on the static world
  const ufnAct = must(await other.rpc("activate_rate_import", { p_import_id: ufnImport, p_acknowledged_warning_codes: [], p_reviewer_valid_to: END }), "activate UFN");
  // the same mapping's earlier sheet (§4's broken AIR tariff) is not in this one: it is retired (0038)
  const retired = (ufnAct.data as { superseded: { tariff_id: string; cause: string }[] }).superseded;
  check("a tariff of the same mapping missing from the new sheet is superseded by it", retired.length === 1 && retired[0]!.tariff_id === "broken-air", retired);
  const airAfter = await new SupabaseCanonicalTariffSource(admin).snapshot(TW, { mode: "AIR", origin: "", destination: "", asOf: m29.as_of }).catch((e: unknown) => e);
  check("…and no longer read for pricing after the new sheet's valid_from", Array.isArray(airAfter) && airAfter.length === 0,
    Array.isArray(airAfter) ? airAfter.map((t) => t.id) : String(airAfter));
  const m36 = readFixture("m36-linkport-ltl-ldm-wins");
  // the production source runs every snapshot through loadTariff and throws TariffConfigError if one fails
  const loaded: Tariff[] | Error = await new SupabaseCanonicalTariffSource(admin)
    .snapshot(TW, { mode: "LTL", origin: "", destination: "", asOf: m36.as_of }).catch((e: unknown) => (e instanceof Error ? e : new Error(String(e))));
  const ufnTariff = loaded instanceof Error ? undefined : loaded.find((t) => t.id === "ufn-ltl");
  check("loadTariff accepts the filled snapshot: the tariff and every line end on the reviewer's date",
    ufnTariff !== undefined && ufnTariff.valid_to === END && ufnTariff.lines.every((l) => l.valid_to === END),
    loaded instanceof Error ? loaded.message : loaded.map((t) => [t.id, t.valid_to]));
  const ufnSnap = must(await admin.from("tariff_snapshots").select("reviewer_valid_to, valid_to, provenance").eq("import_id", ufnImport).single(), "read UFN snapshot").data!;
  check("the end date is recorded as the reviewer's on the snapshot",
    ufnSnap.reviewer_valid_to === END && (ufnSnap.provenance as { reviewer?: { valid_to?: string; by_email?: string } }).reviewer?.valid_to === END
      && (ufnSnap.provenance as { reviewer?: { by_email?: string } }).reviewer?.by_email === EMAIL_W, ufnSnap);
  const ufnOut = await runAgentV2(m36.input, { llm: llm.client, routing: llm.routing, tenant: { ...mockTenantConfig("linkport"), id: TW }, tariffs }, { asOf: m36.as_of });
  const ufnScore = scoreFixture(m36, ufnOut);
  check(`m36 prices from the filled UFN snapshot as on the static mock world (${m36.expected.quote?.totals.join(", ")})`,
    ufnScore.pass, ufnScore.checks.filter((c) => !c.pass));

  // ── 6. the next period's sheet reaches the engine, which prices on the pricing date (the ready date) ──
  // (dates within the mock FX snapshot's 7-day window of 2026-10-21, so any conversion is fresh)
  console.log("a supplier's sheet per period (a renamed tariff that starts later)");
  const P1 = "periods-air-p1", P2 = "periods-air-p2";
  for (const [k, sheet] of [["p1", period(P1, "2026-10-01", "2026-10-23")], ["p2", period(P2, "2026-10-24", "2026-12-31")]] as const) {
    const id = await createImport(TP, [sheet], [], `periods-${k}.xlsx`, true);
    must(await periods.rpc("activate_rate_import", { p_import_id: id, p_acknowledged_warning_codes: [] }), `activate period ${k}`);
  }
  const periodSource = new CompositeTariffSource([new SupabaseLegacyTariffSource(admin), new SupabaseCanonicalTariffSource(admin)]);
  const lane = { mode: "AIR", origin: "AMS", destination: "JFK" };
  const tenantP = mockTenantConfig("linkport");
  const ctxP = (asOf: string) => tenantP.pricing(asOf);
  const tariffIds = (r: ReturnType<typeof price>) =>
    r.kind === "priced" ? [...new Set(r.candidates.flatMap((o) => o.legs.flatMap((g) => g.lines.map((l) => l.receipt.tariff_id))))] : [];
  const inP1 = await periodSource.snapshot(TP, { ...lane, asOf: "2026-10-21" });
  check("as-of in the first period: the next period's tariff, which starts later, comes back beside the current one",
    inP1.map((t) => t.id).sort().join(",") === `${P1},${P2}`, inP1.map((t) => t.id));
  const inP2 = await periodSource.snapshot(TP, { ...lane, asOf: "2026-10-25" });
  const priced = price(airRequest("2026-10-27"), inP2, ctxP("2026-10-25"));
  check("made and ready inside the second period: prices from the second period's tariff, and only from it",
    priced.kind === "priced" && tariffIds(priced).join(",") === P2, priced.kind === "priced" ? tariffIds(priced) : priced);
  const across = price(airRequest("2026-10-27"), inP1, ctxP("2026-10-21"));
  check("made in the first period, ready in the second: prices from the second period's tariff only, and says from when (H4: the ready date alone)",
    across.kind === "priced" && tariffIds(across).join(",") === P2 && across.candidates.every((o) => o.rates_valid_from === "2026-10-24"),
    across.kind === "unpriceable" ? across.reason : { tariffs: tariffIds(across), from: across.candidates.map((o) => o.rates_valid_from) });
  const beforeAll = await periodSource.snapshot(TP, { ...lane, asOf: "2026-09-20" });
  const notYet = price(airRequest("2026-09-25"), beforeAll, ctxP("2026-09-20"));
  check("ready before any period starts: both tariffs reach the engine, which names rate_not_yet_valid",
    beforeAll.length === 2 && notYet.kind === "unpriceable" && notYet.reason === "rate_not_yet_valid",
    { tariffs: beforeAll.map((t) => t.id), result: notYet.kind === "unpriceable" ? notYet.reason : tariffIds(notYet) });

  await cleanup();
  console.log(`\nP2a live rates: ${pass ? "PASS" : "FAIL"}`);
  process.exit(pass ? 0 : 1);
}

main().catch(async (e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e));
  try {
    await cleanup();
  } catch {
    /* best effort */
  }
  process.exit(1);
});
