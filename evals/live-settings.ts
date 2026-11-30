import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { productionRunDeps } from "../packages/ingest/src/production.js";
import { runAndPersist } from "../packages/ingest/src/run.js";
import { SupabaseRunStore } from "../packages/ingest/src/supabase-store.js";
import { runAgentV2 } from "../packages/agents/src/pipeline/run.js";
import { legacyTenantConfig } from "../packages/agents/src/pipeline/tenant.js";
import { pipelineLlm, SAMPLE_DRAFT_CHOICE, SAMPLE_FCL_REQUEST } from "../packages/agents/src/pipeline/testing.js";
import { LINKPORT_TENANT_ID } from "../packages/agents/src/config.js";
import { loadTariff, type TariffWire } from "../packages/core/src/tariff/model.js";

/**
 * Live proof of P3a-1 — company settings → hosted pricing (npm run eval:live-settings). LOCAL stack only: it edits
 * the seeded Linkport tenant's settings (the only tenant productionRunDeps configures) and restores them, so it
 * refuses any other host. Keys from `supabase status -o env`, never .env. With canned model responses (no
 * provider key, no tokens):
 *   1. Linkport's seeded settings are 0040's defaults, and the production configuration built from them prices
 *      and presents exactly like legacyTenantConfig;
 *   2. roles through the API: a viewer reads the settings but not their history, and its settings update,
 *      activation and rejection are refused with QA403; the owner reads the history;
 *   3. a BUY air tariff in ZAR (JNB → AMS, INVENTED rates) is stored by the worker path and activated by the owner;
 *   4. with the defaults (no margin rules), a request on that lane escalates as the engine names it — the hosted
 *      tenant never prices at cost;
 *   5. the owner edits the settings (ZAR, 12 % on air, 10 days, terms, English or Dutch, air carriers named, a label for
 *      Karoo Air):
 *      version + 1, one history row with the owner, one audit row; a stale write is refused (QA409);
 *   6. the next quote — productionRunDeps built afresh, as the next Trigger run does — uses them: ZAR 11,200.00
 *      (the ZAR 10,000.00 buy + 12 %), valid 10 days, the terms stated, the carrier named, a German email
 *      answered in English; its receipt, quote snapshot and outcome name the settings version, and a persisted run
 *      (runAndPersist) keeps it on the quote's snapshot and the run's audit row;
 *   7. margin rules of the right shape that the core loader refuses (a 1,100 % markup) are stored, and the next
 *      run escalates tariff_config_error naming the rule — never a crash;
 *   8. the defaults are restored (a new version) and the configuration prices like legacyTenantConfig again.
 * The snapshot, the versions and the audit rows stay (evidence); the seeded users are removed.
 */

const url = process.env.SUPABASE_URL ?? "";
const anonKey = process.env.SUPABASE_ANON_KEY ?? "";
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
if (!url || !anonKey || !serviceKey) {
  console.error("SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY required (supabase status -o env)");
  process.exit(1);
}
const host = new URL(url).hostname;
if (host !== "127.0.0.1" && host !== "localhost") {
  console.error(`eval:live-settings edits the Linkport tenant's company settings — it runs against the local stack only, not ${host}`);
  process.exit(1);
}
console.log(`eval:live-settings against ${new URL(url).host}`);

const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
const L = LINKPORT_TENANT_ID;
const RUN = new Date().toISOString();
const AS_OF = "2026-11-27";
const PW = "Test-SETTINGS-pw-3a1c7e";
const EMAIL_OWNER = "settings-owner@test.local";
const EMAIL_VIEWER = "settings-viewer@test.local";
const MAPPING = "eval/live-settings";
const TARIFF_ID = "eval-settings-air-zar";

function must<T extends { error: unknown }>(res: T, what: string): T {
  if (res.error) throw new Error(`${what} failed: ${res.error instanceof Error ? res.error.message : JSON.stringify(res.error)}`);
  return res;
}
let pass = true;
const check = (label: string, ok: boolean, detail?: unknown): void => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${ok || detail === undefined ? "" : `  — ${JSON.stringify(detail)}`}`);
  if (!ok) pass = false;
};
const codeOf = (e: unknown): unknown => (e as { code?: unknown } | null)?.code;

/** The seeded Linkport settings as a document (update_company_settings takes the whole document): 0040's column
 *  defaults, the seed's time zone (0043; a new company's default is UTC) and 0045's alert thresholds (defaults). */
const DEFAULTS = {
  quote_currency: "EUR", reply_languages: ["en", "nl", "de", "es", "pt", "zh"], terms_ref: null,
  show_carriers: { sea: false, air: false, road: false }, carrier_labels: [], quote_validity_days: 14, margin_rules: [], fx_source: "ecb", fuel_sources: {},
  llm_caps: { per_call_usd: 0.5, daily_usd: 20, monthly_usd: 300 }, llm_enabled: true,
  retention: { raw_mail_days: 90, non_quote_mail_days: 30, pseudonymise_after_days: 90, receipts_years: 7, archive_of_record: false, commercial_years: 7, auto_purge: false },
  time_zone: "Europe/Amsterdam",
  alert_snapshot_days: 14, alert_escalation_hours: 4,
};
const AIR_12 = { id: "air-12", match: { mode: "AIR" }, kind: "MARKUP_ON_BUY", value: "0.12", applies_to: "ALL", priority: 0 };
const EDITED = {
  ...DEFAULTS, quote_currency: "ZAR", reply_languages: ["en", "nl"], terms_ref: "Linkport STC 2026",
  show_carriers: { sea: false, air: true, road: false }, carrier_labels: [{ carrier: "Karoo Air", label: "Karoo Air" }],
  quote_validity_days: 10, margin_rules: [AIR_12],
};
const docOf = (row: Record<string, unknown>) => Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, row[k]]));

/** The BUY air tariff, JNB → AMS: ZAR 50.00 per chargeable kg, minimum 750.00 (INVENTED). One version per run. */
const TARIFF: TariffWire = {
  id: TARIFF_ID, tenant_id: L, version: `eval-${RUN}`, source: { kind: "sheet", ref: "eval:live-settings" },
  valid_from: "2026-11-01", valid_to: "2026-12-31", port_groups: {},
  lines: [{
    id: `${TARIFF_ID}:JNB-AMS`, offer_id: "ZA1", mode: "AIR", carrier: "Karoo Air", origin: { iata: "JNB" }, destination: { iata: "AMS" },
    priority: 0, price_kind: "BUY", transit_days: 2, source_ref: "eval:live-settings · Air!B4",
    charges: [{ id: "AF", code: "AF", description: "Air freight", category: "FREIGHT", basis: "PER_KG_CHARGEABLE", rate: "50.00", currency: "ZAR", min: "750.00" }],
  }],
};
const cm = (value: string) => ({ value, unit: "cm" });
/** One 100 × 100 × 100 cm crate of 200 kg: chargeable 200 kg, so the buy is ZAR 10,000.00. */
const AIR_REQUEST = {
  ...SAMPLE_FCL_REQUEST, mode: "AIR", incoterm: null,
  origin: { raw: "Johannesburg", unlocode: null, iata: "JNB", country: "ZA", postcode: null },
  destination: { raw: "Amsterdam", unlocode: null, iata: "AMS", country: "NL", postcode: null },
  cargo: { ...SAMPLE_FCL_REQUEST.cargo, containers: [], pieces: [{ qty: 1, length: cm("100"), width: cm("100"), height: cm("100"), weight_each: { value: "200", unit: "kg" }, stackable: null }] },
};
const AIR_MAIL = { from: "Thandi <thandi@karoo.example>", subject: "Luftfracht JNB - AMS", body: "Bitte um ein Angebot: 1 Kiste 100x100x100 cm, 200 kg, Johannesburg (JNB) nach Amsterdam." };

/** The next quote as a hosted run makes it: its configuration built afresh from the database. */
async function nextQuote() {
  const deps = await productionRunDeps(admin, L, { client: pipelineLlm(AIR_REQUEST, { ...SAMPLE_DRAFT_CHOICE, language: "de" }), routing: { extraction: "anthropic/claude-opus-5-5", draft: "anthropic/claude-opus-5-5" } });
  return runAgentV2(AIR_MAIL, deps, { asOf: AS_OF });
}

async function deleteUserByEmail(email: string): Promise<void> {
  const { data } = must(await admin.auth.admin.listUsers({ page: 1, perPage: 200 }), "listUsers");
  const u = data.users.find((x) => x.email === email);
  if (u) must(await admin.auth.admin.deleteUser(u.id), `deleteUser ${email}`);
}
async function seedUser(email: string, role: "owner" | "viewer"): Promise<SupabaseClient> {
  const { data, error } = await admin.auth.admin.createUser({ email, password: PW, email_confirm: true });
  if (error || !data.user) throw error ?? new Error("createUser failed");
  must(await admin.from("profiles").upsert({ user_id: data.user.id, tenant_id: L, role }), `seed profile ${email}`);
  const client = createClient(url, anonKey, { auth: { autoRefreshToken: false, persistSession: false } });
  must(await client.auth.signInWithPassword({ email, password: PW }), `sign in ${email}`);
  return client;
}
async function readSettings(client: SupabaseClient): Promise<Record<string, unknown>> {
  return must(await client.from("company_settings").select("*").eq("tenant_id", L).single(), "read company_settings").data as Record<string, unknown>;
}
/** The owner saves `doc` over the version it read. */
async function save(owner: SupabaseClient, doc: unknown): Promise<{ version: number; changed: string[] }> {
  const current = await readSettings(owner);
  return must(await owner.rpc("update_company_settings", { p_settings: doc, p_expected_version: current.version }), "update_company_settings").data as { version: number; changed: string[] };
}

async function main(): Promise<void> {
  await deleteUserByEmail(EMAIL_OWNER);
  await deleteUserByEmail(EMAIL_VIEWER);
  const owner = await seedUser(EMAIL_OWNER, "owner");
  const viewer = await seedUser(EMAIL_VIEWER, "viewer");
  try {
    // a previous run that stopped half-way may have left its edit: start from the defaults
    if (!isDeepStrictEqual(docOf(await readSettings(owner)), DEFAULTS)) await save(owner, DEFAULTS);

    // ── 1. the seeded defaults are legacyTenantConfig ──
    console.log("1. defaults");
    const legacy = legacyTenantConfig(L);
    const seeded = (await productionRunDeps(admin, L, { client: pipelineLlm(null), routing: { extraction: "x", draft: "x" } })).tenant;
    const { settings_version: seededVersion, ...seededCtx } = await seeded.pricing(AS_OF);
    check("the seeded settings price exactly like legacyTenantConfig (plus the settings version on the receipt)",
      isDeepStrictEqual(seededCtx, legacy.pricing(AS_OF)) && seededVersion === (await readSettings(owner)).version, seededVersion);
    check("…and present the same", isDeepStrictEqual(seeded.presentation, legacy.presentation));

    // ── 2. roles through the API ──
    console.log("2. roles");
    const vSettings = must(await viewer.from("company_settings").select("tenant_id, version"), "viewer reads settings").data ?? [];
    check("a viewer reads its company's settings", vSettings.length === 1 && vSettings[0]!.tenant_id === L);
    const vHistory = must(await viewer.from("company_settings_history").select("version"), "viewer reads history").data ?? [];
    check("a viewer reads no settings history", vHistory.length === 0, vHistory);
    const oHistory = must(await owner.from("company_settings_history").select("version").eq("tenant_id", L), "owner reads history").data ?? [];
    check("the owner reads the history", oHistory.length >= 1);
    const vUpdate = await viewer.rpc("update_company_settings", { p_settings: EDITED, p_expected_version: vSettings[0]!.version });
    check("a viewer's settings update is refused (QA403)", codeOf(vUpdate.error) === "QA403", vUpdate.error);
    const asWorker = await admin.rpc("update_company_settings", { p_settings: EDITED, p_expected_version: vSettings[0]!.version });
    check("the worker (service_role) cannot call update_company_settings", asWorker.error !== null && codeOf(asWorker.error) !== "QA403", asWorker.error);

    // ── 3. the ZAR tariff: stored by the worker path, activated by the owner ──
    console.log("3. a ZAR BUY air tariff");
    const r = loadTariff(TARIFF);
    if (!r.ok) throw new Error(`the eval's tariff does not load: ${r.errors.join("; ")}`);
    const base = (must(await admin.rpc("get_mapping_active_snapshots", { p_tenant_id: L, p_mapping_id: MAPPING }), "diff base").data ?? []) as { snapshot_id: string; content_hash: string }[];
    const importId = must(await admin.rpc("create_rate_import", {
      p_tenant_id: L, p_file_sha256: createHash("sha256").update(`live-settings:${RUN}`).digest("hex"), p_file_name: "live-settings.xlsx",
      p_mapping_id: MAPPING, p_mapping_version: 1, p_mapping_spec: { mapping: MAPPING, version: 1 }, p_mapping_fingerprint: "eval-settings",
      p_issues: [], p_reconciliation: { tables: [{ sheet: "Air", table: 1, data_rows: 1, mapped: 1, skipped: 0, rejected: 0, lines: 1, skipped_by_reason: {}, rejected_by_code: {}, balanced: true }], totals: { mapped: 1, skipped: 0, rejected: 0, lines: 1 } },
      p_tariffs: [{ ...TARIFF, canonical_hash: r.tariff.content_hash }], p_diff: { added: [TARIFF_ID], removed: [], changed: [] }, p_created_by: "eval:live-settings",
      p_provenance: { lines: [{ line_id: TARIFF.lines[0]!.id, tariff_id: TARIFF_ID, source_ref: TARIFF.lines[0]!.source_ref, cell: "Air!B4", charges: { AF: "Air!F4" }, included: [] }] },
      p_diff_base: { mapping_id: MAPPING, snapshots: base.map((s) => ({ id: s.snapshot_id, content_hash: s.content_hash })) },
    }), "create_rate_import").data as string;
    const vActivate = await viewer.rpc("activate_rate_import", { p_import_id: importId, p_acknowledged_warning_codes: [] });
    check("a viewer's activation is refused (QA403)", codeOf(vActivate.error) === "QA403", vActivate.error);
    const vReject = await viewer.rpc("reject_rate_import", { p_import_id: importId, p_reason: "not ours" });
    check("a viewer's rejection is refused (QA403)", codeOf(vReject.error) === "QA403", vReject.error);
    must(await owner.rpc("activate_rate_import", { p_import_id: importId, p_acknowledged_warning_codes: [] }), "owner activates");
    check("the owner (who can do what a reviewer can) activates it", true);

    // ── 4. the defaults never price a BUY tariff at cost ──
    console.log("4. before the edit");
    const before = await nextQuote();
    check("with the defaults the BUY tariff escalates: no margin rule (the engine's reason)",
      before.decision === "escalate" && before.escalation_reason === "tariff_config_error" && /no_margin_rule/.test(before.detail), [before.escalation_reason, before.detail]);

    // ── 5. the owner's edit ──
    console.log("5. the owner edits the settings");
    const stale = (await readSettings(owner)).version as number;
    const saved = await save(owner, EDITED);
    check("the edit is the next version and names what changed", saved.version === stale + 1
      && isDeepStrictEqual(saved.changed, ["carrier_labels", "margin_rules", "quote_currency", "quote_validity_days", "reply_languages", "show_carriers", "terms_ref"]), saved);
    const hist = must(await owner.from("company_settings_history").select("version, changed_by_email, settings").eq("tenant_id", L).eq("version", saved.version).single(), "history row").data as Record<string, unknown>;
    check("the history keeps the version with its owner", hist.changed_by_email === EMAIL_OWNER && isDeepStrictEqual(hist.settings, EDITED), hist.changed_by_email);
    const audit = must(await owner.from("audit_log").select("event, actor_email, detail").eq("event", "company_settings_updated").order("created_at", { ascending: false }).limit(1).single(), "audit row").data as Record<string, unknown>;
    check("one audit row, attributed to the owner", audit.actor_email === EMAIL_OWNER && (audit.detail as { version_to: number }).version_to === saved.version, audit);
    const staleWrite = await owner.rpc("update_company_settings", { p_settings: DEFAULTS, p_expected_version: stale });
    check("a write over the old version is refused (QA409)", codeOf(staleWrite.error) === "QA409", staleWrite.error);

    // ── 6. the next quote uses them ──
    console.log("6. the next quote");
    const after = await nextQuote();
    const opt = after.quote_view?.options[0];
    check("it quotes", after.decision === "quote", [after.escalation_reason, after.detail]);
    check("exactly one option, in ZAR: the ZAR 10,000.00 buy + 12 % = ZAR 11,200.00",
      after.quote_view?.quote_currency === "ZAR" && isDeepStrictEqual(after.quote_view?.options.map((o) => o.total), [{ minor: "1120000", currency: "ZAR" }]),
      after.quote_view?.options.map((o) => o.total));
    check("valid 10 days (min of the tariff's end and the as-of + 10)", opt?.valid_until === "2026-12-07", opt?.valid_until);
    check("the receipt names the margin rule and the activated tariff", JSON.stringify(after.pricing).includes('"margin_rule_id":"air-12"') && JSON.stringify(after.pricing).includes(`"tariff_id":"${TARIFF_ID}"`));
    check("the terms are stated and the air carrier named (by the owner's label)", (after.draft?.body ?? "").includes("All business is subject to our Linkport STC 2026.") && opt?.carrier_label === "Karoo Air");
    check("a German email is answered in English (German is not a reply language)", after.draft_style?.language === "en");
    check("the receipt, the quote snapshot and the outcome name the settings version it was priced with",
      (after.pricing as { trace?: { settings_version?: number } } | null)?.trace?.settings_version === saved.version
        && after.quote_view?.settings_version === saved.version && after.outcome.settings_version === saved.version, saved.version);
    // persisted as a hosted run persists it: the quote's snapshot and the run's audit row carry the version
    const { data: req } = must(await admin.from("quote_requests").insert({ tenant_id: L, source: "paste", from_email: AIR_MAIL.from, subject: AIR_MAIL.subject, body: AIR_MAIL.body, status: "received" }).select("id").single(), "insert request");
    const requestId = (req as { id: string }).id;
    const deps = await productionRunDeps(admin, L, { client: pipelineLlm(AIR_REQUEST, { ...SAMPLE_DRAFT_CHOICE, language: "de" }), routing: { extraction: "anthropic/claude-opus-5-5", draft: "anthropic/claude-opus-5-5" } });
    const persisted = await runAndPersist(L, requestId, `eval:live-settings:${RUN}`, { ...deps, log: () => {} }, new SupabaseRunStore(admin), { asOf: AS_OF });
    const quoteRow = must(await admin.from("quotes").select("breakdown_snapshot").eq("request_id", requestId).single(), "read quote").data as { breakdown_snapshot: { settings_version?: number } };
    const auditRow = must(await admin.from("audit_log").select("detail").eq("request_id", requestId).eq("event", "quote").single(), "read run audit").data as { detail: { outcome?: { settings_version?: number } } };
    check("persisted: the quote snapshot and the run's audit row carry the settings version",
      persisted.ran && quoteRow.breakdown_snapshot.settings_version === saved.version && auditRow.detail.outcome?.settings_version === saved.version,
      [quoteRow.breakdown_snapshot.settings_version, auditRow.detail.outcome?.settings_version]);

    // ── 7. rules the core loader refuses ──
    console.log("7. invalid margin rules");
    await save(owner, { ...EDITED, margin_rules: [{ ...AIR_12, value: "11" }] });
    const broken = await nextQuote();
    check("a 1,100 % markup (stored: the shape is right) escalates tariff_config_error naming the rule",
      broken.decision === "escalate" && broken.escalation_reason === "tariff_config_error" && broken.detail.includes("margin rule 'air-12': MARKUP_ON_BUY must be in [0, 10]"), broken.detail);
  } finally {
    // ── 8. restore the defaults ──
    console.log("8. restore");
    const restored = await save(owner, DEFAULTS).catch((e: unknown) => ({ error: e }));
    const after = (await productionRunDeps(admin, L, { client: pipelineLlm(null), routing: { extraction: "x", draft: "x" } })).tenant;
    check("the defaults are restored (a new version) and price like legacyTenantConfig again",
      !("error" in restored) && isDeepStrictEqual({ ...(await after.pricing(AS_OF)), settings_version: undefined }, { ...legacyTenantConfig(L).pricing(AS_OF), settings_version: undefined }), restored);
    await deleteUserByEmail(EMAIL_OWNER);
    await deleteUserByEmail(EMAIL_VIEWER);
  }
  console.log(pass ? "eval:live-settings PASS" : "eval:live-settings FAIL");
  process.exit(pass ? 0 : 1);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? (e.stack ?? e.message) : JSON.stringify(e, null, 2));
  process.exit(1);
});
