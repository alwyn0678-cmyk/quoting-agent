/**
 * Company settings on the dashboard (P3a-1, migration 0040): the owner's form, its validation, the read path and
 * the history. The form edits a SettingsDraft — what the inputs hold, all text and ticks — and docFromDraft turns
 * it into the settings document update_company_settings takes, or names every field that is wrong. The same
 * function runs in the browser (before submitting) and in the server action (authoritative); the database then
 * checks the shape again and the role, and the worker's core loadMarginRules judges the margin rules once more
 * when a quote is priced. Margin values are entered as percentages (12 → the wire's "0.12") and lane ends as a
 * country, a UN/LOCODE or * — never as raw JSON.
 *
 * Declared locally (no cross-package import: apps/web builds standalone): the currency, language, mode and
 * category lists and the margin-rule ranges mirror packages/core; settings.test.ts keeps them in step and checks
 * every accepted rule against the core loader itself. The company's time zone (0043) follows the one rule in
 * time-zone.ts, which is the database's pattern.
 */
import { isTimeZone } from "./time-zone";

export const CURRENCIES = ["EUR", "USD", "GBP", "CNY", "SGD", "ZAR", "BRL", "HKD", "INR", "JPY"] as const;
export type Currency = (typeof CURRENCIES)[number];
/** Minor-unit digits (ISO 4217), as core's CURRENCIES. */
export const CURRENCY_DECIMALS: Record<Currency, number> = { EUR: 2, USD: 2, GBP: 2, CNY: 2, SGD: 2, ZAR: 2, BRL: 2, HKD: 2, INR: 2, JPY: 0 };

export const LANGUAGES = ["en", "nl", "de", "es", "pt", "zh"] as const;
export type Language = (typeof LANGUAGES)[number];
export const LANGUAGE_LABEL: Record<Language, string> = { en: "English", nl: "Dutch", de: "German", es: "Spanish", pt: "Portuguese", zh: "Chinese" };

export const MODES = ["FCL", "LCL", "BARGE", "RAIL", "AIR", "LTL", "FTL"] as const;
export const CATEGORIES = ["FREIGHT", "SURCHARGE", "LOCAL", "DOCUMENT"] as const;
export type Category = (typeof CATEGORIES)[number];
export const CATEGORY_LABEL: Record<Category, string> = { FREIGHT: "Freight", SURCHARGE: "Surcharges", LOCAL: "Local charges", DOCUMENT: "Documents" };
export const KINDS = ["MARKUP_ON_BUY", "GROSS_MARGIN", "FLAT"] as const;
export type Kind = (typeof KINDS)[number];
export const KIND_LABEL: Record<Kind, string> = { MARKUP_ON_BUY: "Markup on buy", GROSS_MARGIN: "Gross margin", FLAT: "Flat fee" };
/** The kinds spelt out (the select's tooltip and the form's hint). */
export const KIND_HINT: Record<Kind, string> = {
  MARKUP_ON_BUY: "sell = buy × (1 + %)", GROSS_MARGIN: "sell = buy ÷ (1 − %): the % is the margin's share of the sell", FLAT: "one fee per shipment, in its currency; lines sell at buy",
};
export const CATEGORY_SHORT: Record<Category, string> = { FREIGHT: "Freight", SURCHARGE: "Surch.", LOCAL: "Local", DOCUMENT: "Docs" };

export const FUEL_SOURCES = ["eu_weekly_oil_bulletin", "manual"] as const;
export const FUEL_SOURCE_LABEL: Record<(typeof FUEL_SOURCES)[number], string> = { eu_weekly_oil_bulletin: "EU Weekly Oil Bulletin", manual: "Manual entry" };

/** Control characters — C0, DEL and C1 (U+0080–U+009F, NEL U+0085 among them) — refused in any printed setting.
 *  The same rule as 0040's company_settings_problems and the worker's loader; lengths count code points. */
export const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

export const MAX_MARGIN_RULES = 500;
export const MAX_CARRIER_LABELS = 200;
/** A carrier label: 1–40 characters (code points) of letters, digits, spaces and & . , ' ( ) -, no surrounding space —
 *  one rule with 0040's company_settings_problems and the worker (isCarrierLabel; a test compares them). */
export const CARRIER_LABEL = /^[\p{L}\p{N} &.,'()-]{1,40}$/u;
export const MAX_FUEL_SERIES = 50;
export const TERMS_MAX = 80;

// ── the document (as update_company_settings takes it and the history keeps it) ───────────────────────────
export type LaneEnd = { country: string } | { unlocode: string } | { any: true };
export interface MarginRuleWire {
  id: string;
  match: { mode?: string; origin?: LaneEnd; destination?: LaneEnd };
  kind: Kind;
  value: string;
  currency?: string;
  min_margin?: { amount: string; currency: string };
  applies_to: "ALL" | Category[];
  priority: number;
}
export interface CarrierLabel {
  /** The carrier exactly as tariffs give it (matched, never printed). */
  carrier: string;
  /** The name replies print. */
  label: string;
}
export interface CompanySettingsDoc {
  quote_currency: string;
  reply_languages: string[];
  terms_ref: string | null;
  show_carriers: { sea: boolean; air: boolean; road: boolean };
  /** The owner's carrier names — the only name a reply prints for a carrier. */
  carrier_labels: CarrierLabel[];
  quote_validity_days: number;
  margin_rules: MarginRuleWire[];
  fx_source: "ecb" | "manual";
  fuel_sources: Record<string, { source: (typeof FUEL_SOURCES)[number]; taxes: "with" | "without" }>;
  llm_caps: { per_call_usd: number; daily_usd: number; monthly_usd: number };
  llm_enabled: boolean;
  retention: {
    raw_mail_days: number;
    non_quote_mail_days: number;
    pseudonymise_after_days: number;
    receipts_years: number;
    archive_of_record: boolean;
    commercial_years: number;
    auto_purge: boolean;
  };
  /** The company's IANA time zone (0043): the Overview counts its days in it (src/lib/time-zone.ts: one rule with the database). */
  time_zone: string;
  /** Alerts (0045): a rate snapshot whose last valid day is at most this many days away (1–90). */
  alert_snapshot_days: number;
  /** Alerts (0045): an escalation waiting at least this many hours (1–168). */
  alert_escalation_hours: number;
}
export const SETTINGS_KEYS = [
  "quote_currency", "reply_languages", "terms_ref", "show_carriers", "carrier_labels", "quote_validity_days", "margin_rules",
  "fx_source", "fuel_sources", "llm_caps", "llm_enabled", "retention", "time_zone", "alert_snapshot_days", "alert_escalation_hours",
] as const satisfies readonly (keyof CompanySettingsDoc)[];
/** The alert thresholds' bounds (0045 company_settings_problems). */
export const ALERT_DAYS_MAX = 90;
export const ALERT_HOURS_MAX = 168;
export const SETTING_LABEL: Record<(typeof SETTINGS_KEYS)[number], string> = {
  quote_currency: "Quote currency", reply_languages: "Reply languages", terms_ref: "Terms reference", show_carriers: "Carriers named", carrier_labels: "Carrier names",
  quote_validity_days: "Quote validity", margin_rules: "Margin rules", fx_source: "FX source", fuel_sources: "Fuel index sources",
  llm_caps: "LLM spend caps", llm_enabled: "LLM switch", retention: "Retention policy", time_zone: "Time zone",
  alert_snapshot_days: "Rate alert window", alert_escalation_hours: "Escalation alert threshold",
};

// ── the draft (what the inputs hold) ─────────────────────────────────────────────────────────────────────
export interface MarginRuleDraft {
  id: string;
  mode: string; // "" = any mode
  origin: string; // "" | "*" | country | UN/LOCODE
  destination: string;
  kind: string;
  /** Percent for MARKUP_ON_BUY / GROSS_MARGIN ("12" = 12 %), an amount for FLAT. */
  value: string;
  /** FLAT only. */
  currency: string;
  min_amount: string;
  min_currency: string;
  /** All four = ALL. */
  applies_to: string[];
  priority: string;
}
export interface FuelSourceDraft {
  series: string;
  source: string;
  taxes: string;
}
export interface SettingsDraft {
  quote_currency: string;
  languages: string[];
  default_language: string;
  terms_ref: string;
  show_carriers: { sea: boolean; air: boolean; road: boolean };
  carrier_labels: CarrierLabel[];
  quote_validity_days: string;
  margin_rules: MarginRuleDraft[];
  fx_source: string;
  fuel_sources: FuelSourceDraft[];
  llm_caps: { per_call_usd: string; daily_usd: string; monthly_usd: string };
  llm_enabled: boolean;
  retention: {
    raw_mail_days: string;
    non_quote_mail_days: string;
    pseudonymise_after_days: string;
    receipts_years: string;
    commercial_years: string;
    archive_of_record: boolean;
    auto_purge: boolean;
  };
  time_zone: string;
  alert_snapshot_days: string;
  alert_escalation_hours: string;
}

/** A field's message, keyed by its path in the draft: "quote_currency", "margin_rules.2.value", "fuel_sources.0.series". */
export type FieldErrors = Record<string, string>;

export const blankMarginRule = (): MarginRuleDraft => ({
  id: "", mode: "", origin: "", destination: "", kind: "MARKUP_ON_BUY", value: "", currency: "", min_amount: "", min_currency: "",
  applies_to: [...CATEGORIES], priority: "0",
});
export const blankFuelSource = (): FuelSourceDraft => ({ series: "", source: "eu_weekly_oil_bulletin", taxes: "with" });
export const blankCarrierLabel = (): CarrierLabel => ({ carrier: "", label: "" });

// ── exact decimal text ───────────────────────────────────────────────────────────────────────────────────
const DECIMAL = /^(\d+)(?:\.(\d+))?$/;

/** "12.5" shifted by -2 → "0.125"; "0.125" by +2 → "12.5". Exact (string digits), canonical (no stray zeros). */
export function shiftDecimal(text: string, places: number): string {
  const m = DECIMAL.exec(text);
  if (!m) throw new Error(`not a decimal: ${text}`);
  const intPart = m[1]!;
  const frac = m[2] ?? "";
  const digits = intPart + frac;
  let point = intPart.length + places;
  let all = digits;
  if (point <= 0) {
    all = "0".repeat(1 - point) + all;
    point = 1;
  } else if (point > all.length) {
    all = all + "0".repeat(point - all.length);
  }
  const i = all.slice(0, point).replace(/^0+(?=\d)/, "");
  const f = all.slice(point).replace(/0+$/, "");
  return f ? `${i}.${f}` : i;
}

const decimals = (text: string): number => (DECIMAL.exec(text)?.[2] ?? "").length;
const cmpDecimal = (a: string, b: string): number => {
  const [ai, af = ""] = a.split(".");
  const [bi, bf = ""] = b.split(".");
  const ia = ai!.replace(/^0+(?=\d)/, "");
  const ib = bi!.replace(/^0+(?=\d)/, "");
  if (ia.length !== ib.length) return ia.length < ib.length ? -1 : 1;
  if (ia !== ib) return ia < ib ? -1 : 1;
  const n = Math.max(af.length, bf.length);
  const fa = af.padEnd(n, "0");
  const fb = bf.padEnd(n, "0");
  return fa === fb ? 0 : fa < fb ? -1 : 1;
};

// ── lane ends ────────────────────────────────────────────────────────────────────────────────────────────
const COUNTRY = /^[A-Z]{2}$/;
const UNLOCODE = /^[A-Z]{2}[A-Z2-9]{3}$/;

export function laneEndText(end: LaneEnd | undefined): string {
  if (!end) return "";
  if ("any" in end) return "*";
  if ("country" in end) return end.country;
  return end.unlocode;
}

/** A lane end as typed: empty = no condition, "*" = any place, two letters = a country, five = a UN/LOCODE. */
export function parseLaneEnd(text: string): { ok: true; end: LaneEnd | undefined } | { ok: false; message: string } {
  const t = text.trim().toUpperCase();
  if (t === "") return { ok: true, end: undefined };
  if (t === "*" || t === "ANY") return { ok: true, end: { any: true } };
  if (COUNTRY.test(t)) return { ok: true, end: { country: t } };
  if (UNLOCODE.test(t)) return { ok: true, end: { unlocode: t } };
  if (t.startsWith("GROUP:")) return { ok: false, message: "This company defines no port groups — use a country (NL), a UN/LOCODE (NLRTM) or *." };
  return { ok: false, message: "Write a country (NL), a UN/LOCODE (NLRTM), * for any place, or leave it empty." };
}

// ── document → draft ─────────────────────────────────────────────────────────────────────────────────────
function ruleDraft(r: MarginRuleWire): MarginRuleDraft {
  const pct = r.kind !== "FLAT";
  return {
    id: r.id,
    mode: r.match.mode ?? "",
    origin: laneEndText(r.match.origin),
    destination: laneEndText(r.match.destination),
    kind: r.kind,
    value: pct && DECIMAL.test(r.value) ? shiftDecimal(r.value, 2) : r.value,
    currency: r.currency ?? "",
    min_amount: r.min_margin?.amount ?? "",
    min_currency: r.min_margin?.currency ?? "",
    applies_to: r.applies_to === "ALL" ? [...CATEGORIES] : [...r.applies_to],
    priority: String(r.priority),
  };
}

export function draftFromDoc(doc: CompanySettingsDoc): SettingsDraft {
  return {
    quote_currency: doc.quote_currency,
    languages: [...doc.reply_languages],
    default_language: doc.reply_languages[0] ?? "en",
    terms_ref: doc.terms_ref ?? "",
    show_carriers: { ...doc.show_carriers },
    carrier_labels: doc.carrier_labels.map((e) => ({ ...e })),
    quote_validity_days: String(doc.quote_validity_days),
    margin_rules: doc.margin_rules.map(ruleDraft),
    fx_source: doc.fx_source,
    fuel_sources: Object.entries(doc.fuel_sources).map(([series, s]) => ({ series, source: s.source, taxes: s.taxes })),
    llm_caps: { per_call_usd: String(doc.llm_caps.per_call_usd), daily_usd: String(doc.llm_caps.daily_usd), monthly_usd: String(doc.llm_caps.monthly_usd) },
    llm_enabled: doc.llm_enabled,
    retention: {
      raw_mail_days: String(doc.retention.raw_mail_days),
      non_quote_mail_days: String(doc.retention.non_quote_mail_days),
      pseudonymise_after_days: String(doc.retention.pseudonymise_after_days),
      receipts_years: String(doc.retention.receipts_years),
      commercial_years: String(doc.retention.commercial_years),
      archive_of_record: doc.retention.archive_of_record,
      auto_purge: doc.retention.auto_purge,
    },
    time_zone: doc.time_zone,
    alert_snapshot_days: String(doc.alert_snapshot_days),
    alert_escalation_hours: String(doc.alert_escalation_hours),
  };
}

// ── draft → document (validation) ────────────────────────────────────────────────────────────────────────
const RULE_ID = /^[A-Za-z0-9._:-]{1,80}$/;
const SERIES = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,59}$/;
const has = <T extends string>(list: readonly T[], x: string): x is T => (list as readonly string[]).includes(x);

function wholeNumber(text: string, lo: number, hi: number): number | null {
  const t = text.trim();
  if (!/^\d{1,5}$/.test(t)) return null;
  const n = Number(t);
  return n >= lo && n <= hi ? n : null;
}

/** An amount in `currency`: a non-negative decimal with at most its minor-unit digits (≤ 12 integer digits). */
function amountIn(text: string, currency: Currency): string | null {
  const t = text.trim();
  if (!/^\d{1,12}(\.\d+)?$/.test(t) || decimals(t) > CURRENCY_DECIMALS[currency]) return null;
  return shiftDecimal(t, 0);
}

function marginRule(d: MarginRuleDraft, at: string, errors: FieldErrors): MarginRuleWire | null {
  const before = Object.keys(errors).length;
  const id = d.id.trim();
  if (!RULE_ID.test(id)) errors[`${at}.id`] = "Letters, digits and . _ : - only (1–80 characters).";
  if (d.mode !== "" && !has(MODES, d.mode)) errors[`${at}.mode`] = "Pick a mode, or any mode.";
  const origin = parseLaneEnd(d.origin);
  if (!origin.ok) errors[`${at}.origin`] = origin.message;
  const destination = parseLaneEnd(d.destination);
  if (!destination.ok) errors[`${at}.destination`] = destination.message;
  const kind = has(KINDS, d.kind) ? d.kind : null;
  if (!kind) errors[`${at}.kind`] = "Pick how the margin is computed.";

  let value: string | null = null;
  let currency: Currency | null = null;
  const v = d.value.trim();
  if (kind === "MARKUP_ON_BUY" || kind === "GROSS_MARGIN") {
    const max = kind === "MARKUP_ON_BUY" ? "1000" : "95";
    if (!/^\d{1,4}(\.\d{1,6})?$/.test(v) || cmpDecimal(v, max) > 0) {
      errors[`${at}.value`] = kind === "MARKUP_ON_BUY" ? "A markup from 0 to 1000 % (at most 6 decimals)." : "A margin from 0 to 95 % of the sell price (at most 6 decimals).";
    } else value = shiftDecimal(v, -2);
    if (d.currency.trim() !== "") errors[`${at}.currency`] = "Only a flat fee has a currency.";
  } else if (kind === "FLAT") {
    if (!has(CURRENCIES, d.currency)) errors[`${at}.currency`] = "A flat fee needs its currency.";
    else {
      currency = d.currency;
      value = amountIn(v, currency);
      if (value === null) errors[`${at}.value`] = `An amount in ${currency} with at most ${CURRENCY_DECIMALS[currency]} decimals.`;
    }
  }

  let min_margin: { amount: string; currency: string } | undefined;
  const minAmount = d.min_amount.trim();
  if (minAmount !== "" || d.min_currency !== "") {
    if (kind === "FLAT") errors[`${at}.min_amount`] = "A flat fee is the margin itself — it takes no minimum.";
    else if (!has(CURRENCIES, d.min_currency)) errors[`${at}.min_currency`] = "Pick the minimum's currency.";
    else {
      const amount = amountIn(minAmount, d.min_currency);
      if (amount === null) errors[`${at}.min_amount`] = `An amount in ${d.min_currency} with at most ${CURRENCY_DECIMALS[d.min_currency]} decimals.`;
      else min_margin = { amount, currency: d.min_currency };
    }
  }

  const categories = CATEGORIES.filter((c) => d.applies_to.includes(c));
  if (categories.length === 0 || d.applies_to.some((c) => !has(CATEGORIES, c))) errors[`${at}.applies_to`] = "Pick at least one kind of charge.";
  const p = d.priority.trim();
  const priority = /^-?\d{1,4}$/.test(p) && Math.abs(Number(p)) <= 1000 ? Number(p) : null;
  if (priority === null) errors[`${at}.priority`] = "A whole number from -1000 to 1000.";

  if (Object.keys(errors).length > before || !kind || value === null || priority === null) return null;
  const match: MarginRuleWire["match"] = {
    ...(d.mode !== "" ? { mode: d.mode } : {}),
    ...(origin.ok && origin.end ? { origin: origin.end } : {}),
    ...(destination.ok && destination.end ? { destination: destination.end } : {}),
  };
  return {
    id,
    match,
    kind,
    value,
    ...(currency ? { currency } : {}),
    ...(min_margin ? { min_margin } : {}),
    applies_to: categories.length === CATEGORIES.length ? "ALL" : categories,
    priority,
  };
}

/** A USD cap: above 0, at most 2 decimals, at most 1,000,000. */
function usd(text: string): number | null {
  const t = text.trim();
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(t)) return null;
  const n = Number(t);
  return n > 0 && n <= 1_000_000 ? n : null;
}

/** The settings document from the draft, or every field that is wrong (nothing partial). */
export function docFromDraft(d: SettingsDraft): { ok: true; doc: CompanySettingsDoc } | { ok: false; errors: FieldErrors } {
  const errors: FieldErrors = {};

  if (!has(CURRENCIES, d.quote_currency)) errors.quote_currency = "Pick one of the supported currencies.";

  const languages = LANGUAGES.filter((l) => d.languages.includes(l));
  if (languages.length === 0 || d.languages.some((l) => !has(LANGUAGES, l))) errors.languages = "Answer in at least one language.";
  else if (!languages.includes(d.default_language as Language)) errors.default_language = "The default must be one of the languages you answer in.";
  const reply_languages = [d.default_language, ...languages.filter((l) => l !== d.default_language)];

  const terms = d.terms_ref.trim();
  if ([...terms].length > TERMS_MAX) errors.terms_ref = `At most ${TERMS_MAX} characters (replies print it on one line).`;
  else if (CONTROL_CHARS.test(terms)) errors.terms_ref = "One line of text, without tabs or line breaks or other control characters.";

  const time_zone = d.time_zone.trim();
  if (!isTimeZone(time_zone)) errors.time_zone = "Choose a time zone from the list: an IANA name such as Europe/Amsterdam.";

  const validity = wholeNumber(d.quote_validity_days, 1, 90);
  if (validity === null) errors.quote_validity_days = "A whole number of days from 1 to 90.";

  const alertDays = wholeNumber(d.alert_snapshot_days, 1, ALERT_DAYS_MAX);
  if (alertDays === null) errors.alert_snapshot_days = `A whole number of days from 1 to ${ALERT_DAYS_MAX}.`;
  const alertHours = wholeNumber(d.alert_escalation_hours, 1, ALERT_HOURS_MAX);
  if (alertHours === null) errors.alert_escalation_hours = `A whole number of hours from 1 to ${ALERT_HOURS_MAX}.`;

  if (d.margin_rules.length > MAX_MARGIN_RULES) errors.margin_rules = `At most ${MAX_MARGIN_RULES} margin rules.`;
  const rules = d.margin_rules.map((r, i) => marginRule(r, `margin_rules.${i}`, errors));
  const ids = d.margin_rules.map((r) => r.id.trim());
  ids.forEach((id, i) => {
    if (id && ids.indexOf(id) !== i) errors[`margin_rules.${i}.id`] = "Another rule already has this id.";
  });

  if (d.carrier_labels.length > MAX_CARRIER_LABELS) errors.carrier_labels = `At most ${MAX_CARRIER_LABELS} carrier names.`;
  const carrier_labels: CarrierLabel[] = [];
  const named = new Set<string>();
  d.carrier_labels.forEach((e, i) => {
    const carrier = e.carrier.trim();
    const n = [...carrier].length;
    if (n < 1 || n > 80 || CONTROL_CHARS.test(carrier)) errors[`carrier_labels.${i}.carrier`] = "The carrier exactly as tariffs give it (1–80 characters).";
    else if (named.has(carrier)) errors[`carrier_labels.${i}.carrier`] = "This carrier already has a name above.";
    named.add(carrier);
    if (!CARRIER_LABEL.test(e.label) || e.label !== e.label.replace(/^ +| +$/g, "")) {
      errors[`carrier_labels.${i}.label`] = "1–40 letters, digits, spaces or & . , ' ( ) - (no leading or trailing space).";
    }
    carrier_labels.push({ carrier, label: e.label });
  });

  if (d.fx_source !== "ecb" && d.fx_source !== "manual") errors.fx_source = "Pick where FX rates come from.";

  if (d.fuel_sources.length > MAX_FUEL_SERIES) errors.fuel_sources = `At most ${MAX_FUEL_SERIES} fuel index series.`;
  const fuel: CompanySettingsDoc["fuel_sources"] = {};
  d.fuel_sources.forEach((f, i) => {
    const series = f.series.trim();
    if (!SERIES.test(series)) errors[`fuel_sources.${i}.series`] = "The series as tariffs name it: 1–60 letters, digits or . _ : - (e.g. WOB-DE-DIESEL).";
    else if (Object.hasOwn(fuel, series)) errors[`fuel_sources.${i}.series`] = "This series is listed twice.";
    if (!has(FUEL_SOURCES, f.source)) errors[`fuel_sources.${i}.source`] = "Pick the index's source.";
    if (f.taxes !== "with" && f.taxes !== "without") errors[`fuel_sources.${i}.taxes`] = "With or without taxes.";
    if (SERIES.test(series) && has(FUEL_SOURCES, f.source) && (f.taxes === "with" || f.taxes === "without")) fuel[series] = { source: f.source, taxes: f.taxes };
  });

  const per_call = usd(d.llm_caps.per_call_usd);
  const daily = usd(d.llm_caps.daily_usd);
  const monthly = usd(d.llm_caps.monthly_usd);
  if (per_call === null) errors["llm_caps.per_call_usd"] = "USD above 0 (at most 2 decimals).";
  if (daily === null) errors["llm_caps.daily_usd"] = "USD above 0 (at most 2 decimals).";
  if (monthly === null) errors["llm_caps.monthly_usd"] = "USD above 0, at most 1,000,000 (at most 2 decimals).";
  if (per_call !== null && daily !== null && per_call > daily) errors["llm_caps.per_call_usd"] = "A call cannot be allowed more than a day.";
  if (daily !== null && monthly !== null && daily > monthly) errors["llm_caps.daily_usd"] = "A day cannot be allowed more than a month.";

  const r = d.retention;
  const days = (k: "raw_mail_days" | "non_quote_mail_days" | "pseudonymise_after_days") => {
    const n = wholeNumber(r[k], 1, 3650);
    if (n === null) errors[`retention.${k}`] = "A whole number of days from 1 to 3650.";
    return n;
  };
  const years = (k: "receipts_years" | "commercial_years") => {
    const n = wholeNumber(r[k], 1, 30);
    if (n === null) errors[`retention.${k}`] = "A whole number of years from 1 to 30.";
    return n;
  };
  const retention = {
    raw_mail_days: days("raw_mail_days"),
    non_quote_mail_days: days("non_quote_mail_days"),
    pseudonymise_after_days: days("pseudonymise_after_days"),
    receipts_years: years("receipts_years"),
    archive_of_record: r.archive_of_record === true,
    commercial_years: years("commercial_years"),
    auto_purge: r.auto_purge === true,
  };

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    doc: {
      quote_currency: d.quote_currency,
      reply_languages,
      terms_ref: terms === "" ? null : terms,
      show_carriers: { sea: d.show_carriers.sea === true, air: d.show_carriers.air === true, road: d.show_carriers.road === true },
      carrier_labels,
      quote_validity_days: validity!,
      margin_rules: rules as MarginRuleWire[],
      fx_source: d.fx_source as "ecb" | "manual",
      fuel_sources: fuel,
      llm_caps: { per_call_usd: per_call!, daily_usd: daily!, monthly_usd: monthly! },
      llm_enabled: d.llm_enabled === true,
      retention: retention as CompanySettingsDoc["retention"],
      time_zone,
      alert_snapshot_days: alertDays!,
      alert_escalation_hours: alertHours!,
    },
  };
}

// ── the draft as posted (untrusted JSON) ─────────────────────────────────────────────────────────────────
/** The largest draft the server action reads (500 rules fit well inside it). */
export const MAX_DRAFT_BYTES = 400_000;

const str = (x: unknown): x is string => typeof x === "string" && x.length <= 2000;
const bool = (x: unknown): x is boolean => typeof x === "boolean";
const obj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const strs = (x: unknown): x is string[] => Array.isArray(x) && x.length <= 20 && x.every(str);
const fields = <K extends string>(o: Record<string, unknown>, keys: readonly K[], check: (x: unknown) => boolean): o is Record<K, unknown> =>
  keys.every((k) => check(o[k]));

/** The posted draft, if it is a draft at all (shape only: docFromDraft judges the values); null otherwise. */
export function draftFromJson(text: string): SettingsDraft | null {
  if (text.length > MAX_DRAFT_BYTES) return null;
  let x: unknown;
  try {
    x = JSON.parse(text);
  } catch {
    return null;
  }
  if (!obj(x)) return null;
  if (!fields(x, ["quote_currency", "default_language", "terms_ref", "quote_validity_days", "fx_source", "time_zone", "alert_snapshot_days", "alert_escalation_hours"], str)) return null;
  if (!strs(x.languages) || !bool(x.llm_enabled)) return null;
  const sc = x.show_carriers;
  if (!obj(sc) || !fields(sc, ["sea", "air", "road"], bool)) return null;
  const caps = x.llm_caps;
  if (!obj(caps) || !fields(caps, ["per_call_usd", "daily_usd", "monthly_usd"], str)) return null;
  const ret = x.retention;
  if (!obj(ret) || !fields(ret, ["raw_mail_days", "non_quote_mail_days", "pseudonymise_after_days", "receipts_years", "commercial_years"], str)
      || !fields(ret, ["archive_of_record", "auto_purge"], bool)) return null;
  const ruleKeys = ["id", "mode", "origin", "destination", "kind", "value", "currency", "min_amount", "min_currency", "priority"] as const;
  if (!Array.isArray(x.margin_rules) || x.margin_rules.length > MAX_MARGIN_RULES
      || !x.margin_rules.every((r) => obj(r) && fields(r, ruleKeys, str) && strs(r.applies_to))) return null;
  if (!Array.isArray(x.carrier_labels) || x.carrier_labels.length > MAX_CARRIER_LABELS
      || !x.carrier_labels.every((e) => obj(e) && fields(e, ["carrier", "label"] as const, str))) return null;
  if (!Array.isArray(x.fuel_sources) || x.fuel_sources.length > MAX_FUEL_SERIES
      || !x.fuel_sources.every((f) => obj(f) && fields(f, ["series", "source", "taxes"] as const, str))) return null;
  const pick = <K extends string>(o: Record<string, unknown>, keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, o[k]])) as Record<K, never>;
  return {
    quote_currency: x.quote_currency as string,
    languages: [...(x.languages as string[])],
    default_language: x.default_language as string,
    terms_ref: x.terms_ref as string,
    show_carriers: pick(sc, ["sea", "air", "road"]),
    carrier_labels: (x.carrier_labels as Record<string, unknown>[]).map((e) => pick(e, ["carrier", "label"])),
    quote_validity_days: x.quote_validity_days as string,
    margin_rules: (x.margin_rules as Record<string, unknown>[]).map((r) => ({ ...pick(r, ruleKeys), applies_to: [...(r.applies_to as string[])] })),
    fx_source: x.fx_source as string,
    fuel_sources: (x.fuel_sources as Record<string, unknown>[]).map((f) => pick(f, ["series", "source", "taxes"])),
    llm_caps: pick(caps, ["per_call_usd", "daily_usd", "monthly_usd"]),
    llm_enabled: x.llm_enabled as boolean,
    retention: pick(ret, ["raw_mail_days", "non_quote_mail_days", "pseudonymise_after_days", "receipts_years", "commercial_years", "archive_of_record", "auto_purge"]),
    time_zone: x.time_zone as string,
    alert_snapshot_days: x.alert_snapshot_days as string,
    alert_escalation_hours: x.alert_escalation_hours as string,
  };
}

// ── the read path (RLS: the caller's own company; history for owners and reviewers only) ─────────────────
type QueryResult = PromiseLike<{ data: unknown; error: unknown }>;
interface HistoryQuery extends QueryResult {
  order(column: string, options: { ascending: boolean }): HistoryQuery;
  limit(count: number): HistoryQuery;
}
export interface SettingsReader {
  from(table: string): { select(columns: string): HistoryQuery & { maybeSingle(): QueryResult } };
}

export interface HistoryEntry {
  version: number;
  changed_at: string;
  /** The owner's e-mail, or who wrote it without a session (the migration, owner SQL). */
  changed_by: string;
  /** The settings this version changed (labels), against the version before it; "created" for version 1. */
  changes: string[];
}
export interface SettingsView {
  doc: CompanySettingsDoc;
  version: number;
  updated_by: string;
  updated_at: string;
  history: HistoryEntry[];
}

/** The history shown: the latest versions (each compared with the one before it, so one more is read). */
export const HISTORY_SHOWN = 25;
const SYSTEM_ACTOR = "the system (migration or owner SQL)";

const canonical = (x: unknown): string => JSON.stringify(x, (_k, v: unknown) => (obj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));

/** The keys a version changed against the one before it (labels, in the form's order). */
export function changedSettings(prev: Record<string, unknown> | null, next: Record<string, unknown>): string[] {
  if (!prev) return ["created"];
  return SETTINGS_KEYS.filter((k) => canonical(prev[k]) !== canonical(next[k])).map((k) => SETTING_LABEL[k]);
}

/** The stored row as the document, if it is one (the database checks the shape; this only refuses a surprise). */
export function docFromRow(row: Record<string, unknown>): CompanySettingsDoc | null {
  const doc = Object.fromEntries(SETTINGS_KEYS.map((k) => [k, row[k]])) as unknown as CompanySettingsDoc;
  const ok = typeof doc.quote_currency === "string" && Array.isArray(doc.reply_languages) && (doc.terms_ref === null || typeof doc.terms_ref === "string")
    && obj(doc.show_carriers) && Array.isArray(doc.carrier_labels) && typeof doc.quote_validity_days === "number" && Array.isArray(doc.margin_rules) && typeof doc.fx_source === "string"
    && obj(doc.fuel_sources) && obj(doc.llm_caps) && typeof doc.llm_enabled === "boolean" && obj(doc.retention) && typeof doc.time_zone === "string"
    && typeof doc.alert_snapshot_days === "number" && typeof doc.alert_escalation_hours === "number";
  return ok ? doc : null;
}

export async function readSettingsView(client: SettingsReader): Promise<SettingsView | null> {
  const [rowRes, histRes] = await Promise.all([
    client.from("company_settings").select("*").maybeSingle(),
    client.from("company_settings_history").select("version, settings, changed_by_email, changed_at").order("version", { ascending: false }).limit(HISTORY_SHOWN + 1),
  ]);
  if (rowRes.error) throw rowRes.error;
  if (histRes.error) throw histRes.error;
  const row = rowRes.data as Record<string, unknown> | null;
  if (!row) return null;
  const doc = docFromRow(row);
  if (!doc) throw new Error("company_settings: the stored row is not a settings document");
  const hist = ((histRes.data ?? []) as { version: number; settings: Record<string, unknown>; changed_by_email: string | null; changed_at: string }[]);
  const history = hist.slice(0, HISTORY_SHOWN).map((h, i) => ({
    version: h.version,
    changed_at: h.changed_at,
    changed_by: h.changed_by_email ?? SYSTEM_ACTOR,
    changes: changedSettings(hist[i + 1]?.version === h.version - 1 ? hist[i + 1]!.settings : h.version === 1 ? null : {}, h.settings),
  }));
  return {
    doc,
    version: row.version as number,
    updated_by: (row.updated_by_email as string | null) ?? SYSTEM_ACTOR,
    updated_at: row.updated_at as string,
    history,
  };
}

// ── the owner's save ─────────────────────────────────────────────────────────────────────────────────────
export interface RpcCaller {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}

export async function updateCompanySettings(client: RpcCaller, doc: CompanySettingsDoc, expectedVersion: number): Promise<{ version: number; changed: string[] }> {
  const { data, error } = await client.rpc("update_company_settings", { p_settings: doc, p_expected_version: expectedVersion });
  if (error) throw error;
  const r = data as { version?: unknown; changed?: unknown } | null;
  return { version: Number(r?.version), changed: Array.isArray(r?.changed) ? (r!.changed as string[]) : [] };
}

/** The form's state after a save attempt (useActionState). */
export type SettingsFormState =
  | { status: "idle" }
  | { status: "invalid"; message: string; errors: FieldErrors }
  | { status: "refused"; message: string }
  | { status: "saved"; message: string; version: number };

/**
 * No lost update (P3a-1 review). A draft is based on the version it was opened at; a save names that base as the
 * expected version, so a save after someone else's lands is refused (QA409) — never the live version the page has
 * since refreshed to, which would overwrite their change unseen. The base moves only with the owner's own
 * successful save.
 */
export function baseAfterSave(base: number, state: SettingsFormState): number {
  return state.status === "saved" ? state.version : base;
}

/** Shown while the live version is ahead of the draft's base: someone else saved since it was opened. */
export function staleNotice(base: number, live: number): string | null {
  return live > base ? "Settings changed since you opened them — reload to see the new version. Saving now will be refused." : null;
}

/**
 * update_company_settings' refusals in plain English (migration 0040), matched by code and then by a fragment of
 * the refusal's own text — a test asserts every fragment occurs in 0040 and every refusal there is matched. The
 * database text is never shown.
 */
export const SETTINGS_RPC_REFUSALS: readonly [fragment: string, message: string][] = [
  ["only a signed-in owner", "Sign in again — only a signed-in owner can change the company settings."],
  ["caller has no tenant", "Your account is not linked to a company, so it cannot change settings."],
  ["the version the owner edited is required", "The form lost track of the version you edited — reload and make your change again."],
  ["the settings are invalid", "The database refused these settings as invalid — reload and try again; if it repeats, tell the operator."],
  ["has no settings row yet", "This company has no settings row yet — the operator creates it (docs/setup/p3a-deploy.md)."],
];

export function describeSettingsError(error: unknown): string {
  const e = error as { code?: unknown; message?: unknown } | null;
  if (e?.code === "QA403") return "Only the owner can change the company settings — your role can read them.";
  if (e?.code === "QA409") return "Someone saved the settings after you opened them — reload to see their version, then make your change again.";
  if (e?.code === "23514") {
    const text = typeof e.message === "string" ? e.message : "";
    const hit = SETTINGS_RPC_REFUSALS.find(([fragment]) => text.includes(fragment));
    if (hit) return hit[1];
  }
  return "Couldn't save the settings. Please try again; if it keeps failing, check the server logs.";
}
