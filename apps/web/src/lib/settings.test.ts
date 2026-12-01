import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CATEGORIES, CURRENCIES, CURRENCY_DECIMALS, KINDS, LANGUAGES, MODES, SETTINGS_KEYS, SETTINGS_RPC_REFUSALS,
  baseAfterSave, blankFuelSource, blankMarginRule, changedSettings, describeSettingsError, docFromDraft, draftFromDoc, draftFromJson, staleNotice,
  parseLaneEnd, readSettingsView, shiftDecimal, updateCompanySettings,
  type CompanySettingsDoc, type MarginRuleDraft, type SettingsDraft, type SettingsReader,
} from "./settings.js";
import { CURRENCIES as CORE_CURRENCIES } from "../../../../packages/core/src/money/money.js";
import { LANGUAGES as CORE_LANGUAGES } from "../../../../packages/core/src/draft/phrasebook.js";
import { ChargeCategorySchema, TariffModeSchema } from "../../../../packages/core/src/tariff/model.js";
import { loadMarginRules, MarginRuleWireSchema } from "../../../../packages/core/src/margin/margin.js";
import { isCarrierLabel } from "../../../../packages/agents/src/pipeline/settings.js";

// apps/web builds as CommonJS (no import.meta): resolve from this file's directory
const MIGRATION = readFileSync(join(__dirname, "../../../../supabase/migrations/0040_company_settings_roles.sql"), "utf8");
/** 0043 adds the company's time zone (the thirteenth key) and its one rule. */
const MIGRATION_0043 = readFileSync(join(__dirname, "../../../../supabase/migrations/0043_overview_kpis.sql"), "utf8");
/** 0045 adds the two alert thresholds (the fourteenth and fifteenth keys). */
const MIGRATION_0045 = readFileSync(join(__dirname, "../../../../supabase/migrations/0045_team_alerts_activity.sql"), "utf8");

/** The column defaults as a document (0040's = legacyTenantConfig, plus what later steps read; 0043's time zone). */
const DEFAULTS: CompanySettingsDoc = {
  quote_currency: "EUR", reply_languages: ["en", "nl", "de", "es", "pt", "zh"], terms_ref: null,
  show_carriers: { sea: false, air: false, road: false }, carrier_labels: [], quote_validity_days: 14, margin_rules: [], fx_source: "ecb", fuel_sources: {},
  llm_caps: { per_call_usd: 0.5, daily_usd: 20, monthly_usd: 300 }, llm_enabled: true,
  retention: { raw_mail_days: 90, non_quote_mail_days: 30, pseudonymise_after_days: 90, receipts_years: 7, archive_of_record: false, commercial_years: 7, auto_purge: false },
  time_zone: "UTC",
  alert_snapshot_days: 14,
  alert_escalation_hours: 4,
};
const draft = (over: Partial<SettingsDraft> = {}): SettingsDraft => ({ ...draftFromDoc(DEFAULTS), ...over });
const rule = (over: Partial<MarginRuleDraft> = {}): MarginRuleDraft => ({ ...blankMarginRule(), id: "air-12", mode: "AIR", value: "12", ...over });
const errorsOf = (d: SettingsDraft) => {
  const r = docFromDraft(d);
  return r.ok ? {} : r.errors;
};

describe("P3a-1 settings — the form's lists are core's and the database's", () => {
  it("currencies (with their minor units), languages, modes, charge categories and margin kinds mirror packages/core", () => {
    expect(Object.fromEntries(CURRENCIES.map((c) => [c, CURRENCY_DECIMALS[c]]))).toEqual(Object.fromEntries(Object.entries(CORE_CURRENCIES).map(([c, v]) => [c, v.exponent])));
    expect([...LANGUAGES]).toEqual([...CORE_LANGUAGES]);
    expect([...MODES]).toEqual(TariffModeSchema.options);
    expect([...CATEGORIES]).toEqual(ChargeCategorySchema.options);
    expect([...KINDS]).toEqual(MarginRuleWireSchema.shape.kind.options);
  });
  it("the document has exactly the keys update_company_settings requires (0040's twelve, 0043's time zone, 0045's alerts)", () => {
    const keys = MIGRATION.match(/c_keys\s+constant text\[\] := array\[([^\]]*)\]/)![1]!;
    const added = [...MIGRATION_0043.matchAll(/if not p \? '([a-z_]+)' then/g)].map((m) => m[1]!);
    expect(added).toEqual(["time_zone"]);
    const alerts = [...MIGRATION_0045.matchAll(/if not p \? '([a-z_]+)' then/g)].map((m) => m[1]!);
    expect(alerts).toEqual(["alert_snapshot_days", "alert_escalation_hours"]);
    expect([...SETTINGS_KEYS].sort()).toEqual([...[...keys.matchAll(/'([^']*)'/g)].map((m) => m[1]!), ...added, ...alerts].sort());
    expect(Object.keys(DEFAULTS).sort()).toEqual([...SETTINGS_KEYS].sort());
  });
});

describe("0045 settings — the alert thresholds", () => {
  it("round-trip as whole numbers, trimmed", () => {
    const r = docFromDraft(draft({ alert_snapshot_days: " 21 ", alert_escalation_hours: "8" }));
    expect(r.ok && [r.doc.alert_snapshot_days, r.doc.alert_escalation_hours]).toEqual([21, 8]);
    expect(draftFromDoc(DEFAULTS)).toMatchObject({ alert_snapshot_days: "14", alert_escalation_hours: "4" });
  });
  it("the database's bounds: 1–90 days, 1–168 hours, whole numbers only", () => {
    for (const ok of ["1", "90"]) expect(errorsOf(draft({ alert_snapshot_days: ok })).alert_snapshot_days, ok).toBeUndefined();
    for (const bad of ["0", "91", "1.5", "", "fourteen", "-3"]) expect(errorsOf(draft({ alert_snapshot_days: bad })).alert_snapshot_days, bad).toMatch(/1 to 90/);
    for (const ok of ["1", "168"]) expect(errorsOf(draft({ alert_escalation_hours: ok })).alert_escalation_hours, ok).toBeUndefined();
    for (const bad of ["0", "169", "2.5", ""]) expect(errorsOf(draft({ alert_escalation_hours: bad })).alert_escalation_hours, bad).toMatch(/1 to 168/);
    expect(MIGRATION_0045).toContain("between 1 and 90");
    expect(MIGRATION_0045).toContain("between 1 and 168");
  });
  it("the posted draft must carry both as text", () => {
    const d = draft();
    expect(draftFromJson(JSON.stringify(d))!.alert_escalation_hours).toBe("4");
    expect(draftFromJson(JSON.stringify({ ...d, alert_snapshot_days: 14 }))).toBeNull();
    const { alert_escalation_hours: _omitted, ...without } = d;
    expect(draftFromJson(JSON.stringify(without))).toBeNull();
  });
});

describe("0043 settings — the company's time zone", () => {
  it("round-trips, and a valid IANA zone (one, two or three parts) is accepted as typed, trimmed", () => {
    expect(docFromDraft(draftFromDoc(DEFAULTS))).toEqual({ ok: true, doc: DEFAULTS });
    for (const z of ["Europe/Amsterdam", "America/Argentina/Buenos_Aires", "Etc/GMT+5", "UTC"]) {
      const r = docFromDraft(draft({ time_zone: ` ${z} ` }));
      expect(r.ok && r.doc.time_zone, z).toBe(z);
    }
  });
  it("an unknown or malformed zone is refused on the field, naming it", () => {
    for (const z of ["Mars/Olympus", "europe/amsterdam", "CET", "posix/Europe/Amsterdam", "", "Europe/Amsterdam/Zuid/Oost"]) {
      expect(errorsOf(draft({ time_zone: z })).time_zone, z).toMatch(/time zone/i);
    }
  });
  it("the posted draft must carry it as text", () => {
    const d = draft({ time_zone: "Asia/Singapore" });
    expect(draftFromJson(JSON.stringify(d))!.time_zone).toBe("Asia/Singapore");
    expect(draftFromJson(JSON.stringify({ ...d, time_zone: 7 }))).toBeNull();
    const { time_zone: _omitted, ...without } = d;
    expect(draftFromJson(JSON.stringify(without))).toBeNull();
  });
});

describe("P3a-1 settings — exact decimals and lane ends", () => {
  it.each([
    ["12", -2, "0.12"], ["12.5", -2, "0.125"], ["0", -2, "0"], ["100", -2, "1"], ["1000", -2, "10"], ["0.5", -2, "0.005"], ["7.25", -2, "0.0725"],
    ["0.12", 2, "12"], ["0.125", 2, "12.5"], ["10", 2, "1000"], ["0.0725", 2, "7.25"], ["0", 2, "0"], ["075.50", 0, "75.5"],
  ] as const)("%s shifted %i places is %s", (text, places, expected) => {
    expect(shiftDecimal(text, places)).toBe(expected);
  });
  it("a lane end is empty, *, a country or a UN/LOCODE — never a port group the company does not define", () => {
    expect(parseLaneEnd("")).toEqual({ ok: true, end: undefined });
    expect(parseLaneEnd(" * ")).toEqual({ ok: true, end: { any: true } });
    expect(parseLaneEnd("nl")).toEqual({ ok: true, end: { country: "NL" } });
    expect(parseLaneEnd("nlrtm")).toEqual({ ok: true, end: { unlocode: "NLRTM" } });
    expect(parseLaneEnd("group:benelux")).toMatchObject({ ok: false, message: expect.stringMatching(/defines no port groups/) });
    expect(parseLaneEnd("Rotterdam")).toMatchObject({ ok: false, message: expect.stringMatching(/country \(NL\), a UN\/LOCODE/) });
  });
});

describe("P3a-1 settings — draft ⇄ document", () => {
  it("the defaults round-trip unchanged (so saving an untouched form changes nothing)", () => {
    expect(docFromDraft(draftFromDoc(DEFAULTS))).toEqual({ ok: true, doc: DEFAULTS });
  });

  it("the owner's edit: ZAR, a 12 % markup on air for every charge, 10 days, terms, English or Dutch, air carriers named", () => {
    const r = docFromDraft(draft({
      quote_currency: "ZAR", languages: ["nl", "en"], default_language: "en", terms_ref: "  Linkport STC 2026 ", quote_validity_days: "10",
      show_carriers: { sea: false, air: true, road: false }, margin_rules: [rule()],
    }));
    expect(r).toEqual({ ok: true, doc: {
      ...DEFAULTS, quote_currency: "ZAR", reply_languages: ["en", "nl"], terms_ref: "Linkport STC 2026", quote_validity_days: 10,
      show_carriers: { sea: false, air: true, road: false },
      margin_rules: [{ id: "air-12", match: { mode: "AIR" }, kind: "MARKUP_ON_BUY", value: "0.12", applies_to: "ALL", priority: 0 }],
    } });
    // the rule is shown back as entered
    expect(draftFromDoc((r as { doc: CompanySettingsDoc }).doc).margin_rules[0]).toEqual({ ...rule(), applies_to: [...CATEGORIES] });
  });

  it("the default language comes first, the others in the list's order; an empty terms reference is none", () => {
    const r = docFromDraft(draft({ languages: ["zh", "de", "nl"], default_language: "de", terms_ref: "   " }));
    expect(r.ok && [r.doc.reply_languages, r.doc.terms_ref]).toEqual([["de", "nl", "zh"], null]);
  });

  it("every rule the form accepts, the core loader accepts — exactly as entered", () => {
    const rules: MarginRuleDraft[] = [
      rule({ id: "lcl-15", mode: "LCL", kind: "GROSS_MARGIN", value: "15", min_amount: "75", min_currency: "EUR" }),
      rule({ id: "fcl-nl", mode: "FCL", origin: "NL", destination: "*", value: "12.5", applies_to: ["FREIGHT", "SURCHARGE"], priority: "10" }),
      rule({ id: "rtm-flat", mode: "", origin: "NLRTM", kind: "FLAT", value: "25.50", currency: "EUR", applies_to: ["LOCAL"] }),
      rule({ id: "jpy-flat", kind: "FLAT", value: "3000", currency: "JPY", priority: "-5" }),
      rule({ id: "max-markup", value: "1000" }), rule({ id: "max-gross", kind: "GROSS_MARGIN", value: "95" }), rule({ id: "zero", value: "0" }),
    ];
    const r = docFromDraft(draft({ margin_rules: rules }));
    expect(r.ok).toBe(true);
    const wire = (r as { doc: CompanySettingsDoc }).doc.margin_rules;
    expect(loadMarginRules(wire)).toMatchObject({ ok: true });
    expect(wire.map((w) => w.value)).toEqual(["0.15", "0.125", "25.5", "3000", "10", "0.95", "0"]);
    expect(wire[0]!.min_margin).toEqual({ amount: "75", currency: "EUR" });
  });

  it.each([
    ["a markup above 1000 %", rule({ value: "1000.01" }), "value", /0 to 1000 %/],
    ["a gross margin above 95 %", rule({ kind: "GROSS_MARGIN", value: "96" }), "value", /0 to 95 %/],
    ["a percent with 7 decimals", rule({ value: "1.1234567" }), "value", /6 decimals/],
    ["a flat fee without its currency", rule({ kind: "FLAT", value: "25" }), "currency", /needs its currency/],
    ["a yen fee with decimals", rule({ kind: "FLAT", value: "10.5", currency: "JPY" }), "value", /JPY with at most 0 decimals/],
    ["a minimum on a flat fee", rule({ kind: "FLAT", value: "25", currency: "EUR", min_amount: "10", min_currency: "EUR" }), "min_amount", /takes no minimum/],
    ["a minimum without its currency", rule({ min_amount: "10" }), "min_currency", /minimum's currency/],
    ["a currency on a markup", rule({ currency: "EUR" }), "currency", /Only a flat fee/],
    ["a port group", rule({ origin: "group:benelux" }), "origin", /no port groups/],
    ["no charge category", rule({ applies_to: [] }), "applies_to", /at least one kind of charge/],
    ["a priority beyond 1000", rule({ priority: "1001" }), "priority", /-1000 to 1000/],
    ["a bad id", rule({ id: "air 12" }), "id", /Letters, digits/],
    ["an unknown mode", rule({ mode: "SEA" }), "mode", /Pick a mode/],
  ])("a rule with %s is refused at its field, naming why", (_label, r, field, message) => {
    expect(errorsOf(draft({ margin_rules: [r] }))[`margin_rules.0.${field}`]).toMatch(message);
  });

  it("…and the same out-of-range values are what the core loader refuses (the form mirrors its ranges)", () => {
    const base = { id: "r", match: { mode: "AIR" }, applies_to: "ALL", priority: 0 };
    expect(loadMarginRules([{ ...base, kind: "MARKUP_ON_BUY", value: "10.0001" }]).ok).toBe(false);
    expect(loadMarginRules([{ ...base, kind: "MARKUP_ON_BUY", value: "10" }]).ok).toBe(true);
    expect(loadMarginRules([{ ...base, kind: "GROSS_MARGIN", value: "0.96" }]).ok).toBe(false);
    expect(loadMarginRules([{ ...base, kind: "FLAT", value: "10.5", currency: "JPY" }]).ok).toBe(false);
    expect(loadMarginRules([{ ...base, kind: "FLAT", value: "10", currency: "EUR", min_margin: { amount: "1", currency: "EUR" } }]).ok).toBe(false);
  });

  it("two rules with one id are refused at the second", () => {
    expect(errorsOf(draft({ margin_rules: [rule(), rule({ value: "10" })] }))).toEqual({ "margin_rules.1.id": "Another rule already has this id." });
  });

  it.each([
    ["an unsupported currency", { quote_currency: "CHF" }, "quote_currency", /supported currencies/],
    ["no reply language", { languages: [] }, "languages", /at least one language/],
    ["a default it does not answer in", { languages: ["en", "nl"], default_language: "de" }, "default_language", /must be one of the languages/],
    ["a terms reference of 81 characters", { terms_ref: "x".repeat(81) }, "terms_ref", /At most 80 characters/],
    ["a terms reference with a tab", { terms_ref: "Dutch\tFENEX" }, "terms_ref", /without tabs or line breaks/],
    ["a terms reference with NEL (U+0085)", { terms_ref: "FENEX\u0085 2018" }, "terms_ref", /control characters/],
    ["a terms reference with DEL", { terms_ref: "FENEX\u007f" }, "terms_ref", /control characters/],
    ["a terms reference of 81 astral characters", { terms_ref: "😀".repeat(81) }, "terms_ref", /At most 80 characters/],
    ["0 days' validity", { quote_validity_days: "0" }, "quote_validity_days", /1 to 90/],
    ["91 days' validity", { quote_validity_days: "91" }, "quote_validity_days", /1 to 90/],
    ["1.5 days' validity", { quote_validity_days: "1.5" }, "quote_validity_days", /whole number/],
    ["an unknown FX source", { fx_source: "bank" }, "fx_source", /FX rates come from/],
  ] as const)("%s is refused at its field", (_label, over, field, message) => {
    expect(errorsOf(draft(over as Partial<SettingsDraft>))[field]).toMatch(message);
  });

  it("a terms reference is counted in characters (code points), as the database and the worker count it", () => {
    for (const t of ["😀".repeat(60), "😀".repeat(80), "é".repeat(80)]) {
      const r = docFromDraft(draft({ terms_ref: t }));
      expect(r.ok && r.doc.terms_ref).toBe(t);
    }
  });

  it("caps must go per call ≤ per day ≤ per month, in USD above 0", () => {
    expect(errorsOf(draft({ llm_caps: { per_call_usd: "5", daily_usd: "2", monthly_usd: "300" } }))["llm_caps.per_call_usd"]).toMatch(/more than a day/);
    expect(errorsOf(draft({ llm_caps: { per_call_usd: "0.5", daily_usd: "400", monthly_usd: "300" } }))["llm_caps.daily_usd"]).toMatch(/more than a month/);
    expect(errorsOf(draft({ llm_caps: { per_call_usd: "0", daily_usd: "2", monthly_usd: "300" } }))["llm_caps.per_call_usd"]).toMatch(/above 0/);
    expect(errorsOf(draft({ llm_caps: { per_call_usd: "0.5", daily_usd: "20", monthly_usd: "2000000" } }))["llm_caps.monthly_usd"]).toMatch(/1,000,000/);
  });

  it("retention days and years stay within bounds", () => {
    const r = draftFromDoc(DEFAULTS).retention;
    expect(errorsOf(draft({ retention: { ...r, raw_mail_days: "0" } }))["retention.raw_mail_days"]).toMatch(/1 to 3650/);
    expect(errorsOf(draft({ retention: { ...r, receipts_years: "31" } }))["retention.receipts_years"]).toMatch(/1 to 30/);
  });

  it("carrier names: the owner's label per carrier (the only name a reply prints); one rule with the database and the worker", () => {
    const ok = docFromDraft(draft({ carrier_labels: [{ carrier: " ONEY: ocean/network ", label: "O'Neill & Sons, Ltd. (Asia)-1" }, { carrier: "北海", label: "北海航运" }] }));
    expect(ok.ok && ok.doc.carrier_labels).toEqual([{ carrier: "ONEY: ocean/network", label: "O'Neill & Sons, Ltd. (Asia)-1" }, { carrier: "北海", label: "北海航运" }]);
    const bad = (label: string) => errorsOf(draft({ carrier_labels: [{ carrier: "KA", label }] }))["carrier_labels.0.label"];
    for (const label of ["Pay deposit: evil.example/x", "a".repeat(41), "Karoo\u0085Air", "", "Karoo Air!"]) expect(bad(label)).toMatch(/1–40 letters, digits, spaces/);
    expect(bad("a".repeat(40))).toBeUndefined();
    expect(errorsOf(draft({ carrier_labels: [{ carrier: "", label: "Karoo" }] }))["carrier_labels.0.carrier"]).toMatch(/as tariffs give it/);
    const twice = errorsOf(draft({ carrier_labels: [{ carrier: "KA", label: "Karoo" }, { carrier: "KA", label: "Karoo Air" }] }));
    expect(twice["carrier_labels.1.carrier"]).toMatch(/already has a name/);
  });

  it("…and the dashboard's label rule is the worker's (isCarrierLabel), case by case", () => {
    for (const label of ["Karoo Air", "Atlântico Sul Lines", "O'Neill & Sons, Ltd. (Asia)-1", "北海航运", "a".repeat(40), "a".repeat(41), "Pay: x/y", "Karoo\u0085Air", " Karoo", "Karoo!", ""]) {
      expect(errorsOf(draft({ carrier_labels: [{ carrier: "KA", label }] }))["carrier_labels.0.label"] === undefined).toBe(isCarrierLabel(label));
    }
  });

  it("fuel sources: one entry per series, named as tariffs name it", () => {
    const ok = docFromDraft(draft({ fuel_sources: [{ series: "WOB-DE-DIESEL", source: "eu_weekly_oil_bulletin", taxes: "without" }] }));
    expect(ok.ok && ok.doc.fuel_sources).toEqual({ "WOB-DE-DIESEL": { source: "eu_weekly_oil_bulletin", taxes: "without" } });
    expect(errorsOf(draft({ fuel_sources: [blankFuelSource()] }))["fuel_sources.0.series"]).toMatch(/WOB-DE-DIESEL/);
    const twice = errorsOf(draft({ fuel_sources: [{ ...blankFuelSource(), series: "WOB-DE-DIESEL" }, { ...blankFuelSource(), series: "WOB-DE-DIESEL" }] }));
    expect(twice["fuel_sources.1.series"]).toMatch(/listed twice/);
  });

  it("nothing partial: one bad field and no document", () => {
    expect(docFromDraft(draft({ quote_validity_days: "0" })).ok).toBe(false);
  });
});

describe("P3a-1 settings — the posted draft is untrusted", () => {
  it("a draft survives the trip; anything else is refused (null), extra keys dropped", () => {
    const d = draft({ margin_rules: [rule()], fuel_sources: [blankFuelSource()], carrier_labels: [{ carrier: "KA", label: "Karoo Air" }] });
    expect(draftFromJson(JSON.stringify(d))).toEqual(d);
    expect(draftFromJson(JSON.stringify({ ...d, role: "owner", margin_rules: [{ ...rule(), extra: 1 }] }))).toEqual(d);
    for (const bad of ["", "{", "[]", "null", JSON.stringify({ ...d, llm_enabled: "yes" }), JSON.stringify({ ...d, margin_rules: [{ ...rule(), value: 12 }] }),
      JSON.stringify({ ...d, show_carriers: { sea: true } }), JSON.stringify({ ...d, margin_rules: Array(501).fill(rule()) }), "x".repeat(400_001)]) {
      expect(draftFromJson(bad)).toBeNull();
    }
  });
});

describe("P3a-1 settings — the read path and the history", () => {
  const H = (version: number, settings: Partial<CompanySettingsDoc>, by: string | null) => ({ version, settings: { ...DEFAULTS, ...settings }, changed_by_email: by, changed_at: `2026-11-28T0${version}:00:00Z` });
  function reader(row: unknown, history: unknown[]) {
    const calls: string[] = [];
    const query = (table: string, columns: string) => {
      const result = Promise.resolve({ data: table === "company_settings" ? row : history, error: null });
      const q = Object.assign(result, {
        order: (c: string, o: { ascending: boolean }) => (calls.push(`${table}.order(${c}, ${o.ascending})`), q),
        limit: (n: number) => (calls.push(`${table}.limit(${n})`), q),
        maybeSingle: () => (calls.push(`${table}.maybeSingle`), result),
      });
      calls.push(`${table}.select(${columns})`);
      return q;
    };
    return { client: { from: (t: string) => ({ select: (c: string) => query(t, c) }) } as unknown as SettingsReader, calls };
  }

  it("reads the caller's settings (RLS) and the latest versions, each with what it changed and who changed it", async () => {
    const { client, calls } = reader(
      { ...DEFAULTS, tenant_id: "t", quote_currency: "ZAR", quote_validity_days: 10, version: 3, updated_by_email: "owner@linkport.example", updated_at: "2026-11-28T03:00:00Z" },
      [H(3, { quote_currency: "ZAR", quote_validity_days: 10 }, "owner@linkport.example"), H(2, { quote_currency: "ZAR" }, null), H(1, {}, null)],
    );
    const v = (await readSettingsView(client))!;
    expect([v.version, v.doc.quote_currency, v.updated_by]).toEqual([3, "ZAR", "owner@linkport.example"]);
    expect(v.history.map((h) => [h.version, h.changed_by, h.changes])).toEqual([
      [3, "owner@linkport.example", ["Quote validity"]],
      [2, "the system (migration or owner SQL)", ["Quote currency"]],
      [1, "the system (migration or owner SQL)", ["created"]],
    ]);
    expect(calls).toContain("company_settings_history.order(version, false)");
    expect(calls).toContain("company_settings.maybeSingle");
  });

  it("a viewer's read has no history rows (RLS) — the page says so; no settings row is null", async () => {
    expect((await readSettingsView(reader({ ...DEFAULTS, version: 1, updated_by_email: null, updated_at: "x" }, []).client))!.history).toEqual([]);
    expect(await readSettingsView(reader(null, []).client)).toBeNull();
  });

  it("changedSettings compares by value, not key order", () => {
    expect(changedSettings({ ...DEFAULTS, llm_caps: { monthly_usd: 300, daily_usd: 20, per_call_usd: 0.5 } }, { ...DEFAULTS })).toEqual([]);
    expect(changedSettings(DEFAULTS as never, { ...DEFAULTS, show_carriers: { sea: true, air: false, road: false } })).toEqual(["Carriers named"]);
  });
});

describe("P3a-1 settings — the owner's save and its refusals", () => {
  it("calls update_company_settings with the whole document and the version the owner edited", async () => {
    const calls: unknown[] = [];
    const out = await updateCompanySettings({ rpc: async (fn, args) => (calls.push({ fn, args }), { data: { version: 4, changed: ["quote_currency"], settings: {} }, error: null }) }, DEFAULTS, 3);
    expect(calls).toEqual([{ fn: "update_company_settings", args: { p_settings: DEFAULTS, p_expected_version: 3 } }]);
    expect(out).toEqual({ version: 4, changed: ["quote_currency"] });
    await expect(updateCompanySettings({ rpc: async () => ({ data: null, error: { code: "QA403" } }) }, DEFAULTS, 3)).rejects.toMatchObject({ code: "QA403" });
  });

  it("each refusal reads as plain English, never the database text", () => {
    expect(describeSettingsError({ code: "QA403", message: "update_company_settings: the reviewer role cannot change …" })).toMatch(/^Only the owner can change the company settings/);
    expect(describeSettingsError({ code: "QA409", message: "update_company_settings: … version 4 is current …" })).toMatch(/reload to see their version/);
    expect(describeSettingsError({ code: "23514", message: "update_company_settings: the settings are invalid: quote_validity_days must be …" })).toMatch(/refused these settings as invalid/);
    const unknown = describeSettingsError(new Error("relation secret_table does not exist"));
    expect(unknown).toMatch(/Couldn't save the settings/);
    expect(unknown).not.toMatch(/secret_table/);
  });

  it("every refusal update_company_settings raises in 0040 is described (QA403 and QA409 by code), and every fragment is raised there", () => {
    const raised = [...MIGRATION.matchAll(/raise exception '(update_company_settings: (?:[^']|'')*)'([^;]*);/g)].map((m) => ({ text: m[1]!.replace(/''/g, "'"), byCode: /'QA40[39]'/.test(m[2]!) }));
    expect(raised.length).toBe(7);
    expect(raised.filter((r) => !r.byCode && !SETTINGS_RPC_REFUSALS.some(([f]) => r.text.includes(f))).map((r) => r.text)).toEqual([]);
    expect(SETTINGS_RPC_REFUSALS.map(([f]) => f).filter((f) => !MIGRATION.includes(f))).toEqual([]);
  });
});

describe("P3a-1 review — no lost update: a save names the version the draft was based on", () => {
  it("the base moves only with the owner's own successful save; a refused or invalid save keeps it", () => {
    expect(baseAfterSave(3, { status: "idle" })).toBe(3);
    expect(baseAfterSave(3, { status: "saved", message: "Saved as version 4.", version: 4 })).toBe(4);
    expect(baseAfterSave(4, { status: "refused", message: "…" })).toBe(4);
    expect(baseAfterSave(4, { status: "invalid", message: "…", errors: {} })).toBe(4);
  });

  it("when the live version moves past the base (someone else saved), the form says so; at or below it, nothing", () => {
    expect(staleNotice(3, 3)).toBeNull();
    expect(staleNotice(4, 3)).toBeNull(); // the page has not caught up with the owner's own save yet
    expect(staleNotice(3, 4)).toBe("Settings changed since you opened them — reload to see the new version. Saving now will be refused.");
  });

  it("…and the refusal of a save over the old base reads clearly (QA409)", () => {
    expect(describeSettingsError({ code: "QA409", message: "update_company_settings: … version 4 is current, you edited version 3 …" }))
      .toBe("Someone saved the settings after you opened them — reload to see their version, then make your change again.");
  });
});
