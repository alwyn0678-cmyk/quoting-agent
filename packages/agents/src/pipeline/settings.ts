import { z } from "zod";
import type { FxSnapshot } from "../../../core/src/money/fx.js";
import { isCurrency, type Currency } from "../../../core/src/money/money.js";
import type { FuelIndex } from "../../../core/src/pricing/fuel.js";
import type { PricingContext } from "../../../core/src/pricing/engine.js";
import type { TenantPresentation } from "../../../core/src/draft/render.js";
import { LANGUAGES, type Language } from "../../../core/src/draft/phrasebook.js";
import { loadMarginRules, type MarginRule } from "../../../core/src/margin/margin.js";
import { TariffConfigError } from "../sources/tariff-source.js";
import type { CarrierPolicy, TenantConfig } from "./tenant.js";

/**
 * The hosted tenant's configuration from its company settings (P3a-1, migration 0040), read once when a run's
 * dependencies are built: quote currency, reply languages, terms reference, which carriers replies name and the
 * owner's names for them (the trusted carrier registry), quote validity and margin rules (through the core loadMarginRules, so a rule it refuses is the tenant's
 * configuration error, never a silent drop). What the settings do not hold stays legacyTenantConfig's: the
 * name, signature and locale (`base`), three options at most, no port groups.
 *
 * What is dated is fetched for each quote's as-of date through PricingSources — the seams P3a-2 (FX: ECB or the
 * company's manual table, by `fx_source`) and P3a-3 (fuel index, by `fuel_sources`) fill. Until then they return
 * today's hosted sources: no FX snapshot and no fuel index (ASSUMPTIONS P11, N9).
 *
 * Fail closed: a missing row, a row that is not the settings' shape, another tenant's row or margin rules the
 * core loader refuses all make pricing throw TariffConfigError naming it, so the run escalates
 * `tariff_config_error` (never a crash, never a quote priced on defaults). A store that cannot be read is an
 * infrastructure fault: it throws and the durable run retries.
 */

/** The columns the worker reads (the LLM caps, the switch and the retention policy are read by P3a-5 / P3b). */
export const COMPANY_SETTINGS_COLUMNS =
  "tenant_id, version, quote_currency, reply_languages, terms_ref, show_carriers, carrier_labels, quote_validity_days, margin_rules, fx_source, fuel_sources";

/** At most this many options per quote — legacyTenantConfig's, not a company setting. */
export const HOSTED_MAX_OPTIONS = 3;

export interface CompanySettings {
  version: number;
  quote_currency: Currency;
  reply_languages: Language[];
  terms_ref: string | null;
  show_carriers: CarrierPolicy;
  /** The owner's carrier names: tariff carrier (as tariffs give it) → the name replies print. The only source of a
   *  printed carrier name — a carrier without an entry is never named (invariant 3: tariff text is untrusted). */
  carrier_labels: Record<string, string>;
  quote_validity_days: number;
  margin_rules: MarginRule[];
  fx_source: "ecb" | "manual";
  fuel_sources: Record<string, { source: "eu_weekly_oil_bulletin" | "manual"; taxes: "with" | "without" }>;
}

/** The tenant a pricing source is asked for: its id and its settings (fx_source, fuel_sources …). */
export interface SettingsTenant {
  id: string;
  settings: CompanySettings;
}

/** What is fetched per quote date. P3a-2 fills fxSnapshotFor, P3a-3 fuelIndexFor. */
export interface PricingSources {
  fxSnapshotFor(tenant: SettingsTenant, asOf: string): Promise<FxSnapshot | null>;
  fuelIndexFor(tenant: SettingsTenant, asOf: string): Promise<readonly FuelIndex[]>;
}

/** Today's hosted sources, until P3a-2/3: no FX snapshot, no fuel index — exactly what legacyTenantConfig prices with. */
export const TODAYS_PRICING_SOURCES: PricingSources = {
  fxSnapshotFor: async () => null,
  fuelIndexFor: async () => [],
};

/** Reads one tenant's company settings row: null when it has none. */
export interface CompanySettingsStore {
  read(tenantId: string): Promise<unknown | null>;
}

/** The terms reference rule, as 0040's company_settings_problems and the dashboard state it: 1–80 characters counted
 *  in code points, no control character (C0, DEL, C1 — U+0085 among them), no leading or trailing space. */
export function isTermsRef(s: string): boolean {
  const n = [...s].length;
  return n >= 1 && n <= 80 && !/[\u0000-\u001f\u007f-\u009f]/.test(s) && s === s.replace(/^ +| +$/g, "");
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** A carrier label, as 0040's company_settings_problems and the dashboard state it: 1–40 characters (code points) of
 *  letters, digits, spaces and & . , ' ( ) - — no control character, no surrounding space. */
export function isCarrierLabel(s: string): boolean {
  return /^[\p{L}\p{N} &.,'()-]{1,40}$/u.test(s) && s === s.replace(/^ +| +$/g, "");
}
/** The carrier a label is for, exactly as tariffs give it (core: 1–80 characters): never printed, only matched. */
export function isCarrierKey(s: string): boolean {
  const n = [...s].length;
  return n >= 1 && n <= 80 && !CONTROL.test(s);
}

const CompanySettingsRowSchema = z
  .object({
    tenant_id: z.string(),
    version: z.number().int().min(1),
    quote_currency: z.string().refine(isCurrency, "not a supported currency"),
    reply_languages: z
      .array(z.enum(LANGUAGES))
      .min(1)
      .max(LANGUAGES.length)
      .refine((l) => new Set(l).size === l.length, "a language is listed twice"),
    terms_ref: z.string().refine(isTermsRef, "one line of 1–80 characters, without control characters or surrounding spaces").nullable(),
    show_carriers: z.object({ sea: z.boolean(), air: z.boolean(), road: z.boolean() }).strict(),
    carrier_labels: z
      .array(
        z.object({
          carrier: z.string().refine(isCarrierKey, "1–80 characters, without control characters"),
          label: z.string().refine(isCarrierLabel, "1–40 letters, digits, spaces or & . , ' ( ) - (no surrounding space)"),
        }).strict(),
      )
      .max(200)
      .refine((l) => new Set(l.map((e) => e.carrier)).size === l.length, "a carrier is listed twice"),
    quote_validity_days: z.number().int().min(1).max(90),
    margin_rules: z.unknown(),
    fx_source: z.enum(["ecb", "manual"]),
    fuel_sources: z.record(
      z.string(),
      z.object({ source: z.enum(["eu_weekly_oil_bulletin", "manual"]), taxes: z.enum(["with", "without"]) }).strict(),
    ),
  })
  .strict();

type Loaded = { ok: true; settings: CompanySettings } | { ok: false; what: string; errors: string[] };

/** The row as settings, or every reason it is not (fail closed). */
export function parseCompanySettings(tenantId: string, row: unknown | null): Loaded {
  if (row === null || row === undefined) {
    return {
      ok: false,
      what: "company settings",
      errors: [`tenant ${tenantId} has no company_settings row — apply migration 0040 or create it (docs/setup/p3a-deploy.md)`],
    };
  }
  const parsed = CompanySettingsRowSchema.safeParse(row);
  if (!parsed.success) {
    return { ok: false, what: `company settings of ${tenantId}`, errors: parsed.error.issues.map((i) => `${i.path.join(".") || "(row)"}: ${i.message}`) };
  }
  const r = parsed.data;
  if (r.tenant_id !== tenantId) {
    return { ok: false, what: `company settings of ${tenantId}`, errors: [`the row read belongs to tenant ${r.tenant_id}`] };
  }
  const rules = loadMarginRules(r.margin_rules);
  if (!rules.ok) return { ok: false, what: `margin rules of ${tenantId} (company settings v${r.version})`, errors: rules.errors };
  return {
    ok: true,
    settings: {
      version: r.version,
      quote_currency: r.quote_currency as Currency,
      reply_languages: r.reply_languages,
      terms_ref: r.terms_ref,
      show_carriers: r.show_carriers,
      carrier_labels: Object.fromEntries(r.carrier_labels.map((e) => [e.carrier, e.label])),
      quote_validity_days: r.quote_validity_days,
      margin_rules: rules.rules,
      fx_source: r.fx_source,
      fuel_sources: r.fuel_sources,
    },
  };
}

/** The hosted tenant's configuration from its settings row (see the module comment). */
export function settingsTenantConfig(
  tenantId: string,
  base: TenantPresentation,
  row: unknown | null,
  sources: PricingSources = TODAYS_PRICING_SOURCES,
): TenantConfig<Promise<PricingContext>> {
  const loaded = parseCompanySettings(tenantId, row);
  if (!loaded.ok) {
    return {
      id: tenantId,
      presentation: base,
      pricing: async () => {
        throw new TariffConfigError(loaded.errors, loaded.what);
      },
    };
  }
  const s = loaded.settings;
  const tenant: SettingsTenant = { id: tenantId, settings: s };
  return {
    id: tenantId,
    presentation: { ...base, terms_ref: s.terms_ref, carrier_labels: s.carrier_labels },
    reply_languages: s.reply_languages,
    show_carriers: s.show_carriers,
    settings_version: s.version,
    pricing: async (as_of) => {
      const [fx, fuel] = await Promise.all([sources.fxSnapshotFor(tenant, as_of), sources.fuelIndexFor(tenant, as_of)]);
      return {
        as_of,
        quote_currency: s.quote_currency,
        max_options: HOSTED_MAX_OPTIONS,
        quote_validity_days: s.quote_validity_days,
        fx,
        margin_rules: s.margin_rules,
        port_groups: {},
        ...(fuel.length > 0 ? { fuel_indices: fuel } : {}),
        settings_version: s.version,
      };
    },
  };
}

/** Read the tenant's settings from `store` and build its configuration. */
export async function loadTenantConfig(
  store: CompanySettingsStore,
  tenantId: string,
  base: TenantPresentation,
  sources: PricingSources = TODAYS_PRICING_SOURCES,
): Promise<TenantConfig<Promise<PricingContext>>> {
  return settingsTenantConfig(tenantId, base, await store.read(tenantId), sources);
}
