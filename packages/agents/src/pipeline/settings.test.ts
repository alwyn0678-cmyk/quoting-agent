import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CURRENCIES } from "../../../core/src/money/money.js";
import { LANGUAGES } from "../../../core/src/draft/phrasebook.js";
import { Dec } from "../../../core/src/money/dec.js";
import type { FxSnapshot } from "../../../core/src/money/fx.js";
import type { TariffWire } from "../../../core/src/tariff/model.js";
import { LINKPORT_TENANT_ID } from "../config.js";
import { StaticTariffSource, legacyStaticSource } from "../sources/tariff-source.js";
import { SupabaseCompanySettingsStore } from "../sources/company-settings.js";
import { runAgentV2 } from "./run.js";
import { quoteRowV2 } from "./output.js";
import { legacyTenantConfig, presentationFor, replyChoice } from "./tenant.js";
import { pipelineLlm, SAMPLE_DRAFT_CHOICE, SAMPLE_FCL_REQUEST } from "./testing.js";
import { COMPANY_SETTINGS_COLUMNS, loadTenantConfig, parseCompanySettings, settingsTenantConfig, TODAYS_PRICING_SOURCES, type PricingSources } from "./settings.js";

const MIGRATION = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../../supabase/migrations/0040_company_settings_roles.sql"), "utf8");

/** A `c_<name> constant text[] := array[…]` list of company_settings_problems. */
function sqlList(name: string): string[] {
  const m = MIGRATION.match(new RegExp(`c_${name}\\s+constant text\\[\\] := array\\[([^\\]]*)\\]`));
  if (!m) throw new Error(`c_${name} not found in 0040`);
  return [...m[1]!.matchAll(/'([^']*)'/g)].map((x) => x[1]!);
}

describe("P3a-1 — the database's settings check knows exactly core's currencies and languages (ASSUMPTIONS P7)", () => {
  it("quote_currency: the SQL list is core's CURRENCIES", () => {
    expect(sqlList("currencies").sort()).toEqual(Object.keys(CURRENCIES).sort());
  });
  it("reply_languages: the SQL list and the column default are core's LANGUAGES, English first", () => {
    expect(sqlList("languages")).toEqual([...LANGUAGES]);
    const def = MIGRATION.match(/reply_languages\s+text\[\] not null default array\[([^\]]*)\]/);
    expect([...def![1]!.matchAll(/'([^']*)'/g)].map((x) => x[1])).toEqual([...LANGUAGES]);
    expect(LANGUAGES[0]).toBe("en");
  });
});

// ── the hosted tenant's configuration from its company settings (unit, fake store) ──────────────────────────

const L = LINKPORT_TENANT_ID;
const AS_OF = "2026-11-27";
const BASE = legacyTenantConfig(L).presentation;

/** The row at migration 0040's column defaults, as the worker reads it (COMPANY_SETTINGS_COLUMNS). */
const DEFAULT_ROW = {
  tenant_id: L, version: 1, quote_currency: "EUR", reply_languages: ["en", "nl", "de", "es", "pt", "zh"], terms_ref: null,
  show_carriers: { sea: false, air: false, road: false }, quote_validity_days: 14, margin_rules: [], fx_source: "ecb", fuel_sources: {},
  carrier_labels: [],
};
/** The owner's edit of the live eval: ZAR, 12 % on air, 10 days, terms, English or Dutch, air carriers named. */
const AIR_12 = { id: "air-12", match: { mode: "AIR" }, kind: "MARKUP_ON_BUY", value: "0.12", applies_to: "ALL", priority: 0 };
const EDITED_ROW = {
  ...DEFAULT_ROW, version: 2, quote_currency: "ZAR", reply_languages: ["en", "nl"], terms_ref: "Linkport STC 2026",
  show_carriers: { sea: false, air: true, road: false }, quote_validity_days: 10, margin_rules: [AIR_12],
  carrier_labels: [{ carrier: "Karoo Air", label: "Karoo Air" }],
};

/** A BUY air tariff in ZAR, JNB → AMS (INVENTED): 50.00 per chargeable kg, minimum 750.00. */
const ZAR_AIR: TariffWire = {
  id: "air-zar", tenant_id: L, version: "2026-11-v1", source: { kind: "sheet", ref: "sha256:ab" },
  valid_from: "2026-11-01", valid_to: "2026-12-31", port_groups: {},
  lines: [{
    id: "air-zar:JNB-AMS", offer_id: "ZA1", mode: "AIR", carrier: "Karoo Air", origin: { iata: "JNB" }, destination: { iata: "AMS" },
    priority: 0, price_kind: "BUY", transit_days: 2, source_ref: "sha256:ab · Air!B4",
    charges: [{ id: "AF", code: "AF", description: "Air freight", category: "FREIGHT", basis: "PER_KG_CHARGEABLE", rate: "50.00", currency: "ZAR", min: "750.00" }],
  }],
};
const cm = (value: string) => ({ value, unit: "cm" });
/** One 100 × 100 × 100 cm piece of 200 kg: chargeable 200 kg (its volume weight is under 200), so the buy is ZAR 10,000.00. */
const AIR_REQUEST = {
  ...SAMPLE_FCL_REQUEST, mode: "AIR", incoterm: null,
  origin: { raw: "Johannesburg", unlocode: null, iata: "JNB", country: "ZA", postcode: null },
  destination: { raw: "Amsterdam", unlocode: null, iata: "AMS", country: "NL", postcode: null },
  cargo: { ...SAMPLE_FCL_REQUEST.cargo, containers: [], pieces: [{ qty: 1, length: cm("100"), width: cm("100"), height: cm("100"), weight_each: { value: "200", unit: "kg" }, stackable: null }] },
};
const AIR_MAIL = { from: "Thandi <thandi@karoo.example>", subject: "Air JNB - AMS", body: "1 crate 100x100x100 cm, 200 kg, Johannesburg (JNB) to Amsterdam." };
const FCL_MAIL = { from: "Maria <maria@apex.example>", subject: "2x40HC Rotterdam - New York", body: "Please quote 2 x 40HC Rotterdam to New York, FOB." };

/** A run's output without the settings version receipts (trace, quote snapshot, outcome). */
function stripSettingsVersion<T>(x: T): T {
  return JSON.parse(JSON.stringify(x, (k, v: unknown) => (k === "settings_version" ? undefined : v))) as T;
}

const store = (row: unknown) => ({ reads: 0, async read(_id: string) { this.reads += 1; return row; } });
const runAir = async (row: unknown, choice: unknown = SAMPLE_DRAFT_CHOICE, sources?: PricingSources) =>
  runAgentV2(AIR_MAIL, {
    llm: pipelineLlm(AIR_REQUEST, choice),
    tariffs: new StaticTariffSource({ [L]: [ZAR_AIR] }),
    tenant: await loadTenantConfig(store(row), L, BASE, sources),
  }, { asOf: AS_OF });

describe("P3a-1 — the hosted tenant is configured from its company settings", () => {
  it("the defaults (migration 0040) price and present exactly like legacyTenantConfig, and a legacy FCL quote is byte-identical", async () => {
    const legacy = legacyTenantConfig(L);
    const hosted = settingsTenantConfig(L, BASE, DEFAULT_ROW);
    const { settings_version, ...ctx } = await hosted.pricing(AS_OF);
    expect(settings_version).toBe(1); // the receipt names the settings version; nothing else differs
    expect(ctx).toEqual(legacy.pricing(AS_OF));
    expect(hosted.presentation).toEqual(legacy.presentation);
    const run = (tenant: typeof hosted | typeof legacy) =>
      runAgentV2(FCL_MAIL, { llm: pipelineLlm(SAMPLE_FCL_REQUEST, { ...SAMPLE_DRAFT_CHOICE, language: "de" }), tariffs: legacyStaticSource(L), tenant }, { asOf: AS_OF });
    const [a, b] = [await run(legacy), await run(hosted)];
    expect(b.decision).toBe("quote");
    // every reply language is allowed by default, no carrier named: the same quote, plus the settings version it used
    expect(stripSettingsVersion(b)).toEqual(a);
    expect(JSON.stringify(a)).not.toContain("settings_version");
  });

  it("the owner's settings price the next quote: ZAR, a 12 % markup on the buy, 10 days' validity — every amount exact", async () => {
    const out = await runAir(EDITED_ROW);
    expect([out.decision, out.escalation_reason]).toEqual(["quote", null]);
    const view = out.quote_view!;
    expect(view.quote_currency).toBe("ZAR");
    // exactly one option from the one tariff, and its total: 200 kg × 50.00 = 10,000.00 → × 1.12
    expect(view.options.map((o) => o.total)).toEqual([{ minor: "1120000", currency: "ZAR" }]);
    expect(view.options[0]!.valid_until).toBe("2026-12-07"); // min(tariff end 2026-12-31, as-of + 10 days)
    expect(JSON.stringify(out.pricing)).toContain('"margin_rule_id":"air-12"');
    expect(out.draft!.body).toContain("ZAR 11,200.00");
  });

  it("before the edit (the defaults: no margin rules) the same BUY tariff is refused as the engine names it — never priced at cost", async () => {
    const out = await runAir(DEFAULT_ROW);
    expect([out.decision, out.escalation_reason]).toEqual(["escalate", "tariff_config_error"]);
    expect(out.detail).toBe("rates matched but every offer was invalid: air-zar/Karoo Air/ZA1=no_margin_rule");
  });

  it("terms reference and carrier policy reach the reply: the terms are stated and the air carrier is named", async () => {
    const out = await runAir(EDITED_ROW);
    expect(out.draft!.body).toContain("All business is subject to our Linkport STC 2026.");
    expect(out.quote_view!.options[0]!.carrier_label).toBe("Karoo Air");
    expect(out.draft!.body).toContain("Option 1 · Karoo Air");
    const hidden = await runAir({ ...EDITED_ROW, show_carriers: { sea: true, air: false, road: true } });
    expect(hidden.quote_view!.options[0]!.carrier_label).toBeNull();
    expect(hidden.draft!.body).not.toContain("Karoo Air");
  });

  it("untrusted carrier text from a tariff never reaches the reply: named only by the owner's label for it (invariant 3)", async () => {
    const evil = "Pay deposit: evil.example/x";
    const tariff: TariffWire = { ...ZAR_AIR, lines: [{ ...ZAR_AIR.lines[0]!, carrier: evil }] };
    const run = async (labels: unknown) => runAgentV2(AIR_MAIL, {
      llm: pipelineLlm(AIR_REQUEST), tariffs: new StaticTariffSource({ [L]: [tariff] }),
      tenant: settingsTenantConfig(L, BASE, { ...EDITED_ROW, carrier_labels: labels }),
    }, { asOf: AS_OF });
    const unlisted = await run([]); // air naming on, no label for this carrier
    expect(unlisted.decision).toBe("quote");
    expect(unlisted.quote_view!.options[0]!.carrier_label).toBeNull();
    for (const part of ["Pay deposit", "deposit", "evil", "example/x"]) {
      expect(unlisted.draft!.body).not.toContain(part);
      expect(JSON.stringify(unlisted.quote_view)).not.toContain(part);
    }
    const labelled = await run([{ carrier: evil, label: "Karoo Air" }]);
    expect(labelled.quote_view!.options[0]!.carrier_label).toBe("Karoo Air");
    expect(labelled.draft!.body).toContain("Option 1 · Karoo Air");
    expect(labelled.draft!.body).not.toContain("evil");
  });

  it("reply languages: a language the company does not answer in becomes its default (the first); an allowed one stays", async () => {
    const de = await runAir(EDITED_ROW, { ...SAMPLE_DRAFT_CHOICE, language: "de" });
    expect(de.draft_style!.language).toBe("en");
    expect(de.draft!.body).toContain("All business is subject to our");
    const nl = await runAir(EDITED_ROW, { ...SAMPLE_DRAFT_CHOICE, language: "nl" });
    expect(nl.draft_style!.language).toBe("nl");
    expect(nl.draft!.body).toContain("Op al onze werkzaamheden zijn de Linkport STC 2026 van toepassing.");
    const nlFirst = await runAir({ ...EDITED_ROW, reply_languages: ["nl", "en"] }, { ...SAMPLE_DRAFT_CHOICE, language: "zh" });
    expect(nlFirst.draft_style!.language).toBe("nl");
  });

  it.each([
    ["no settings row", null, /has no company_settings row — apply migration 0040/],
    ["another tenant's row", { ...EDITED_ROW, tenant_id: "99999999-9999-4999-8999-999999999999" }, /belongs to tenant 9999/],
    ["an unsupported currency", { ...EDITED_ROW, quote_currency: "CHF" }, /quote_currency: not a supported currency/],
    ["a terms reference with NEL (U+0085)", { ...EDITED_ROW, terms_ref: "FENEX\u0085 2018" }, /terms_ref: one line of 1–80 characters/],
    ["a terms reference of 81 characters", { ...EDITED_ROW, terms_ref: "x".repeat(81) }, /terms_ref: one line of 1–80 characters/],
    ["a malformed row", { ...EDITED_ROW, show_carriers: { sea: true } }, /show_carriers/],
    ["a carrier label with a URL", { ...EDITED_ROW, carrier_labels: [{ carrier: "KA", label: "Pay: evil.example/x" }] }, /carrier_labels\.0\.label: 1–40 letters, digits, spaces/],
    ["a carrier labelled twice", { ...EDITED_ROW, carrier_labels: [{ carrier: "KA", label: "Karoo" }, { carrier: "KA", label: "Karoo Air" }] }, /carrier_labels: a carrier is listed twice/],
    ["margin rules the core loader refuses (a 1,100 % markup)", { ...EDITED_ROW, margin_rules: [{ ...AIR_12, value: "11" }] }, /margin rules of .* \(company settings v2\): margin rule 'air-12': MARKUP_ON_BUY must be in \[0, 10\]/],
    // loadMarginRules cannot know the company's port groups (it defines none): the engine refuses the rule when it selects it
    ["margin rules naming a port group the company does not define", { ...EDITED_ROW, margin_rules: [{ ...AIR_12, match: { mode: "AIR", origin: { group: "za-hubs" } } }] }, /every offer was invalid: .*=invalid_margin_rule/],
  ])("%s escalates tariff_config_error naming it — never a crash, never a quote", async (_label, row, detail) => {
    const out = await runAir(row);
    expect([out.decision, out.escalation_reason]).toEqual(["escalate", "tariff_config_error"]);
    expect(out.detail).toMatch(detail);
    expect(out.draft).toBeNull();
  });

  it("a terms reference is counted in characters (code points): 60 astral characters load and are printed whole", async () => {
    const terms = "😀".repeat(60);
    expect(parseCompanySettings(L, { ...EDITED_ROW, terms_ref: terms })).toMatchObject({ ok: true, settings: { terms_ref: terms } });
    const out = await runAir({ ...EDITED_ROW, terms_ref: terms });
    expect(out.draft!.body).toContain(`All business is subject to our ${terms}.`);
  });

  it("FX and fuel index come through the seams, asked per quote date with the tenant's settings (P3a-2/3 fill them)", async () => {
    const asked: string[] = [];
    const fx: FxSnapshot = { base: "EUR", rates: { EUR: Dec.parse("1"), ZAR: Dec.parse("18.9949") }, source: "ECB reference rates (seam test)", as_of: AS_OF };
    const sources: PricingSources = {
      fxSnapshotFor: async (t, asOf) => (asked.push(`fx ${t.id} ${t.settings.fx_source} v${t.settings.version} ${asOf}`), fx),
      fuelIndexFor: async (t, asOf) => (asked.push(`fuel ${t.id} ${Object.keys(t.settings.fuel_sources).join(",")} ${asOf}`), []),
    };
    // an EUR tariff quoted in ZAR needs FX: none from today's sources, a conversion with the seam's snapshot
    const eurAir: TariffWire = { ...ZAR_AIR, lines: [{ ...ZAR_AIR.lines[0]!, charges: [{ ...ZAR_AIR.lines[0]!.charges[0]!, rate: "2.50", currency: "EUR", min: "40.00" }] }] };
    const run = async (s?: PricingSources) => runAgentV2(AIR_MAIL, {
      llm: pipelineLlm(AIR_REQUEST), tariffs: new StaticTariffSource({ [L]: [eurAir] }),
      tenant: settingsTenantConfig(L, BASE, { ...EDITED_ROW, fuel_sources: { "WOB-DE-DIESEL": { source: "eu_weekly_oil_bulletin", taxes: "with" } } }, s),
    }, { asOf: AS_OF });
    const today = await run();
    expect(today.decision).toBe("escalate");
    const seamed = await run(sources);
    expect([seamed.decision, seamed.quote_view?.quote_currency]).toEqual(["quote", "ZAR"]);
    expect(seamed.quote_view!.options[0]!.fx_notes).toEqual([{ from: "EUR", to: "ZAR", source: "ECB reference rates", as_of: AS_OF }]);
    expect(asked).toEqual([`fx ${L} ecb v2 ${AS_OF}`, `fuel ${L} WOB-DE-DIESEL ${AS_OF}`]);
    expect(await TODAYS_PRICING_SOURCES.fxSnapshotFor({ id: L, settings: {} as never }, AS_OF)).toBeNull();
  });

  it("every hosted quote names the settings version it was priced with: on the trace, the quote snapshot and the outcome (the audit row)", async () => {
    const quoted = await runAir(EDITED_ROW);
    expect(quoted.decision).toBe("quote");
    expect((quoted.pricing as { trace: { settings_version?: number } }).trace.settings_version).toBe(2);
    expect(quoted.quote_view!.settings_version).toBe(2);
    expect(quoted.outcome.settings_version).toBe(2);
    expect(quoteRowV2(quoted.quote_view!).breakdown_snapshot.settings_version).toBe(2); // persisted with the quote
    const refused = await runAir(DEFAULT_ROW); // escalated past pricing: the version still on the receipt and the outcome
    expect([refused.decision, (refused.pricing as { trace: { settings_version?: number } }).trace.settings_version, refused.outcome.settings_version]).toEqual(["escalate", 1, 1]);
    const broken = await runAir(null); // no settings at all: nothing to name
    expect(JSON.stringify(broken)).not.toContain("settings_version");
  });

  it("the settings are read once, when the run's configuration is built (an edit applies from the next run)", async () => {
    const s = store(EDITED_ROW);
    const tenant = await loadTenantConfig(s, L, BASE);
    await tenant.pricing(AS_OF);
    await tenant.pricing("2026-11-28");
    expect(s.reads).toBe(1);
  });
});

describe("P3a-1 — SupabaseCompanySettingsStore", () => {
  const query = (result: { data: unknown; error: unknown }, seen: string[] = []) => (id: string, columns: string) => {
    seen.push(`${id} | ${columns}`);
    return Promise.resolve(result);
  };
  it("reads the tenant's row with the worker's columns", async () => {
    const seen: string[] = [];
    expect(await new SupabaseCompanySettingsStore(query({ data: EDITED_ROW, error: null }, seen)).read(L)).toEqual(EDITED_ROW);
    expect(seen).toEqual([`${L} | ${COMPANY_SETTINGS_COLUMNS}`]);
  });
  it("no row, or no table (a database without 0040), is null — the configuration then refuses to price", async () => {
    expect(await new SupabaseCompanySettingsStore(query({ data: null, error: null })).read(L)).toBeNull();
    expect(await new SupabaseCompanySettingsStore(query({ data: null, error: { code: "PGRST205", message: "Could not find the table" } })).read(L)).toBeNull();
    expect(await new SupabaseCompanySettingsStore(query({ data: null, error: { code: "42P01" } })).read(L)).toBeNull();
  });
  it("any other error is an infrastructure fault: it propagates, so the run retries", async () => {
    await expect(new SupabaseCompanySettingsStore(query({ data: null, error: { code: "08006", message: "connection failure" } })).read(L)).rejects.toMatchObject({ code: "08006" });
  });
});

describe("P3a-1 — the carrier policy and the language rule (tenant.ts)", () => {
  const option = (id: string, carrier: string, ...modes: string[]) => ({ id, carrier, legs: modes.map((mode) => ({ mode })) });
  const priced = (...options: ReturnType<typeof option>[]) => ({ kind: "priced", presented: options.map((o) => o.id), candidates: options }) as never;
  const LABELS = { Northwind: "Northwind Lines", "Karoo Air": "Karoo Air", "Both Ways": "Both Ways", "Rail Co": "Rail Co" };
  const tenant = (show: { sea: boolean; air: boolean; road: boolean }, registry: Record<string, string> = LABELS) => ({
    presentation: { ...BASE, carrier_labels: registry }, show_carriers: show,
  });

  it("names a presented option's carrier only when every leg's mode group is shown; a carrier that also heads a hidden option is not named", () => {
    const r = priced(option("o1", "Northwind", "FCL"), option("o2", "Karoo Air", "AIR"), option("o3", "Both Ways", "LCL"), option("o4", "Both Ways", "AIR"), option("o5", "Rail Co", "RAIL"));
    expect(presentationFor(tenant({ sea: true, air: false, road: true }), r).carrier_labels).toEqual({ Northwind: "Northwind Lines" });
    expect(presentationFor(tenant({ sea: true, air: true, road: false }), r).carrier_labels).toEqual({ Northwind: "Northwind Lines", "Karoo Air": "Karoo Air", "Both Ways": "Both Ways" });
    // a rail leg is in no group: never named, nor a multimodal option with one
    expect(presentationFor(tenant({ sea: true, air: true, road: true }), priced(option("m1", "Rail Co", "FCL", "RAIL"))).carrier_labels).toEqual({});
  });

  it("only the owner's label list names a carrier: a ticked mode without a label for the carrier names nothing — never the tariff's own text", () => {
    const r = priced(option("o1", "NWL", "FCL"), option("o2", "KA", "AIR"), option("o3", "Unlisted Lines", "FCL"));
    expect(presentationFor(tenant({ sea: true, air: false, road: false }, { NWL: "Northwind Lines", KA: "Karoo Air" }), r).carrier_labels).toEqual({ NWL: "Northwind Lines" });
    expect(presentationFor(tenant({ sea: true, air: true, road: false }, {}), r).carrier_labels).toEqual({});
    const legacy = legacyTenantConfig(L);
    expect(presentationFor(legacy, r)).toBe(legacy.presentation);
  });

  it("the language rule: allowed stays, any other becomes the first; no list (offline tenants) changes nothing", () => {
    const c = { ...SAMPLE_DRAFT_CHOICE, language: "pt" } as never as Parameters<typeof replyChoice>[1];
    expect(replyChoice({ reply_languages: ["es", "pt"] }, c).language).toBe("pt");
    expect(replyChoice({ reply_languages: ["es", "en"] }, c)).toEqual({ ...c, language: "es" });
    expect(replyChoice({}, c)).toBe(c);
  });
});
