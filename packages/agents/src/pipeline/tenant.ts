import type { PricingContext } from "../../../core/src/pricing/engine.js";
import type { DraftChoice, TenantPresentation } from "../../../core/src/draft/render.js";
import type { Language } from "../../../core/src/draft/phrasebook.js";
import type { PricingResult } from "../../../core/src/pricing/types.js";
import { readMockWorld, redateMockWorld, tenantRuntime, mockWorldSource, type TenantRuntime } from "../mock-world/load.js";
import { legacyStaticSource, type TariffSource } from "../sources/tariff-source.js";
import { LINKPORT_TENANT_ID } from "../config.js";

/** Whether replies name the carrier, per mode group (company settings, P3a-1): sea = FCL, LCL and barge; air;
 *  road = LTL and FTL. A rail leg is in no group, so it is never named (ASSUMPTIONS P9). */
export interface CarrierPolicy {
  sea: boolean;
  air: boolean;
  road: boolean;
}

/**
 * Everything the pipeline needs to know about the forwarder it quotes for: identity (tariff scope),
 * TRUSTED presentation (admin-authored) and the pricing context for a given as-of date. Three kinds: the
 * hosted tenant, built from its company settings (settings.ts, P3a-1), the legacy production tenant and the
 * mock world (offline: CLI, evals, demo).
 */
export interface TenantConfig<Ctx extends PricingContext | Promise<PricingContext> = PricingContext | Promise<PricingContext>> {
  id: string;
  presentation: TenantPresentation;
  /** Throws (or rejects with) TariffConfigError when the tenant's pricing configuration (e.g. margin rules)
   *  is invalid. The hosted tenant's is asynchronous: it fetches what is dated (FX, fuel index) for the as-of. */
  pricing(asOf: string): Ctx;
  /** The languages replies may be in, the first the default for any other (company settings). Omitted:
   *  whichever the draft-style step chose. */
  reply_languages?: readonly Language[];
  /** Name carriers per mode group (company settings). Omitted: the presentation's carrier registry decides. */
  show_carriers?: CarrierPolicy;
  /** The company settings version this configuration was built from (hosted); the run's receipts name it. */
  settings_version?: number;
}

/** An offline tenant: its pricing context is computed, never fetched. */
export type OfflineTenantConfig = TenantConfig<PricingContext>;

/** The reply's style with the tenant's language rule applied: a language it does not answer in becomes its
 *  default (the first). Code, after the model's closed-enum choice — the prompt is unchanged. */
export function replyChoice(tenant: Pick<TenantConfig, "reply_languages">, choice: DraftChoice): DraftChoice {
  const allowed = tenant.reply_languages;
  if (!allowed || allowed.length === 0 || allowed.includes(choice.language)) return choice;
  return { ...choice, language: allowed[0]! };
}

const CARRIER_GROUP: Readonly<Record<string, keyof CarrierPolicy>> = { FCL: "sea", LCL: "sea", BARGE: "sea", AIR: "air", LTL: "road", FTL: "road" };

/**
 * The presentation a reply is rendered with. With a carrier policy, an option's carrier is named — by the TRUSTED,
 * owner-authored registry's label for it, never by the tariff's own text (invariant 3) — when the policy shows every
 * one of its legs' mode groups and the registry has an entry for the carrier; a carrier without an entry, or one that
 * also heads an option the policy hides, is not named at all (fail closed). The core renderer still never names a
 * road haulier (ASSUMPTIONS L75), whatever the policy says.
 */
export function presentationFor(tenant: Pick<TenantConfig, "presentation" | "show_carriers">, result: PricingResult): TenantPresentation {
  const policy = tenant.show_carriers;
  if (!policy || result.kind !== "priced") return tenant.presentation;
  const shown = new Set<string>();
  const hidden = new Set<string>();
  for (const id of result.presented) {
    const o = result.candidates.find((c) => c.id === id);
    if (!o) continue;
    const named = o.legs.length > 0 && o.legs.every((leg) => {
      const group = CARRIER_GROUP[leg.mode];
      return group !== undefined && policy[group];
    });
    (named ? shown : hidden).add(o.carrier);
  }
  const registry = tenant.presentation.carrier_labels;
  const carrier_labels: Record<string, string> = {};
  for (const c of shown) {
    if (!hidden.has(c) && Object.hasOwn(registry, c)) carrier_labels[c] = registry[c]!;
  }
  return { ...tenant.presentation, carrier_labels };
}

/**
 * The legacy production tenant (Linkport, seeded in Supabase). Its rate cards are SELL rates in EUR,
 * so no margin rules and no FX are needed. Quote validity = min(card validity, as_of + 14 days)
 * (ASSUMPTIONS.md H — quote validity default).
 */
export function legacyTenantConfig(tenantId: string = LINKPORT_TENANT_ID): OfflineTenantConfig {
  return {
    id: tenantId,
    presentation: {
      name: "Linkport Forwarders BV",
      locale: "en-GB",
      signature: "Kind regards,\nLinkport Forwarders BV\nRotterdam, the Netherlands",
      terms_ref: null,
      carrier_labels: {},
    },
    pricing: (as_of) => ({
      as_of,
      quote_currency: "EUR",
      max_options: 3,
      quote_validity_days: 14,
      fx: null,
      margin_rules: [],
      port_groups: {},
    }),
  };
}

export function fromMockRuntime(rt: TenantRuntime): OfflineTenantConfig {
  return { id: rt.tenant.id, presentation: rt.presentation, pricing: rt.context };
}

/** A mock-world tenant by id (linkport, elbkai, prairiegate, lumenstrait, kopjeveld, ventoleste). */
export function mockTenantConfig(id: string): OfflineTenantConfig {
  return fromMockRuntime(tenantRuntime(readMockWorld(), id));
}

export interface OfflineOptions {
  /** CLI `--fresh-mock-world` only: re-date the mock world to this pricing date (live demos). Evals
   *  never pass it — they price on the pinned data. No effect on the legacy demo card. */
  freshMockWorldAsOf?: string;
}

/** Offline setups by name (CLI, evals): "legacy" = the Linkport demo rate card; otherwise a mock-world
 *  forwarder priced from the committed mock-world tariffs. `fresh` reports a re-dating, null if none. */
export function offlineTenant(
  name: string,
  options: OfflineOptions = {},
): { tenant: OfflineTenantConfig; tariffs: TariffSource; fresh: { from: string; to: string; shift_days: number } | null } {
  if (name === "legacy") return { tenant: legacyTenantConfig(), tariffs: legacyStaticSource(LINKPORT_TENANT_ID), fresh: null };
  const pinned = readMockWorld();
  const asOf = options.freshMockWorldAsOf;
  const redated = asOf ? redateMockWorld(pinned, asOf) : null;
  const world = redated?.world ?? pinned;
  const fresh = redated && asOf ? { from: pinned.fx.as_of, to: asOf, shift_days: redated.shift_days } : null;
  return { tenant: fromMockRuntime(tenantRuntime(world, name)), tariffs: mockWorldSource(world), fresh };
}
