import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Dec } from "../../../core/src/money/dec.js";
import { isCurrency, type Currency } from "../../../core/src/money/money.js";
import type { FxSnapshot } from "../../../core/src/money/fx.js";
import { loadMarginRules, type MarginRulesLoadResult } from "../../../core/src/margin/margin.js";
import type { PricingContext } from "../../../core/src/pricing/engine.js";
import type { TenantPresentation } from "../../../core/src/draft/render.js";
import type { TariffWire } from "../../../core/src/tariff/model.js";
import { addDays, dayNumber, isIsoDate, isoWeek } from "../../../core/src/time/dates.js";
import type { FuelIndex } from "../../../core/src/pricing/fuel.js";
import { StaticTariffSource, TariffConfigError } from "../sources/tariff-source.js";
import type { MockTenant, MockWorld } from "./build.js";

/** Loads the committed mock world (examples/mock-world) into a tariff source + per-tenant context. */

export const MOCK_WORLD_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../examples/mock-world");

export function readMockWorld(dir = MOCK_WORLD_DIR): MockWorld {
  const read = (f: string) => JSON.parse(readFileSync(resolve(dir, f), "utf8"));
  const tenants = read("tenants.json") as MockTenant[];
  const tariffs: Record<string, TariffWire[]> = {};
  for (const t of tenants) tariffs[t.id] = read(`tariffs/${t.id}.json`) as TariffWire[];
  return { readme: "", tenants, tariffs, fx: read("fx.json"), fuel: read("fuel.json") };
}

/**
 * LIVE CLI demos only (`--fresh-mock-world`): the committed world re-dated so its FX snapshot is as of
 * `asOf` and every tariff date moves by the same number of days — validity windows, the early-expiring
 * carrier and quote validity keep their shape (ASSUMPTIONS.md I11). Same rates, never new ones. The
 * re-dated tariffs carry a new version (a different snapshot), and the FX source no longer reads as an
 * ECB fixing of that date. The fuel index moves by the same days (its period re-computed as the ISO week
 * of its new date), so road quotes stay fresh too (P1b road R8). Pure: the committed world is untouched.
 * Evals and replay never call this — they price on the pinned MOCK_WORLD_AS_OF data
 * (evals/expectations.test.ts).
 */
export function redateMockWorld(world: MockWorld, asOf: string): { world: MockWorld; shift_days: number } {
  if (!isIsoDate(asOf)) throw new Error(`as-of '${asOf}' is not a real calendar date (YYYY-MM-DD)`);
  const days = dayNumber(asOf) - dayNumber(world.fx.as_of);
  const shift = (iso: string | undefined) => (iso === undefined ? undefined : addDays(iso, days));
  const tariffs: Record<string, TariffWire[]> = {};
  for (const [id, list] of Object.entries(world.tariffs)) {
    tariffs[id] = list.map((t) => ({
      ...t,
      version: `${t.version}+redated-${asOf}`,
      valid_from: addDays(t.valid_from, days),
      valid_to: addDays(t.valid_to, days),
      lines: t.lines.map((l) => ({
        ...l,
        ...(l.valid_from !== undefined ? { valid_from: shift(l.valid_from) } : {}),
        ...(l.valid_to !== undefined ? { valid_to: shift(l.valid_to) } : {}),
      })),
    }));
  }
  const fx = { ...world.fx, as_of: asOf, source: `Mock FX: ${world.fx.source} of ${world.fx.as_of}, re-dated to ${asOf} (demo)` };
  const fuel = {
    source: `Mock fuel index: ${world.fuel.source} Then re-dated to ${asOf} (demo).`,
    indices: world.fuel.indices.map((x) => {
      const as_of = addDays(x.as_of, days);
      return { ...x, as_of, period: isoWeek(as_of) };
    }),
  };
  return { world: { ...world, tariffs, fx, fuel }, shift_days: days };
}

/** The world's fuel index snapshots as pricing reads them (every tenant's context, like FX). */
export function fuelIndices(world: MockWorld): FuelIndex[] {
  return world.fuel.indices.map((x) => ({ ...x, value: Dec.parse(x.value) }));
}

export function fxSnapshot(world: MockWorld): FxSnapshot {
  const rates: Partial<Record<Currency, Dec>> = {};
  for (const [ccy, r] of Object.entries(world.fx.rates)) if (isCurrency(ccy)) rates[ccy] = Dec.parse(r);
  if (!isCurrency(world.fx.base)) throw new Error(`unsupported FX base ${world.fx.base}`);
  return { base: world.fx.base, rates, source: world.fx.source, as_of: world.fx.as_of };
}

/** The tenant's margin rules through the strict core loader — nothing cast, nothing dropped. */
export function marginRules(t: MockTenant): MarginRulesLoadResult {
  return loadMarginRules(t.margin_rules);
}

export interface TenantRuntime {
  tenant: MockTenant;
  presentation: TenantPresentation;
  context: (asOf: string) => PricingContext;
}

export function tenantRuntime(world: MockWorld, tenantId: string): TenantRuntime {
  const tenant = world.tenants.find((t) => t.id === tenantId);
  if (!tenant) throw new Error(`unknown mock-world tenant '${tenantId}' (known: ${world.tenants.map((t) => t.id).join(", ")})`);
  if (!isCurrency(tenant.quote_currency)) throw new Error(`unsupported quote currency ${tenant.quote_currency}`);
  const quote_currency = tenant.quote_currency;
  const fx = fxSnapshot(world);
  const fuel_indices = fuelIndices(world);
  const rules = marginRules(tenant);
  return {
    tenant,
    presentation: {
      name: tenant.name,
      locale: tenant.locale,
      signature: tenant.signature,
      terms_ref: tenant.terms_ref,
      carrier_labels: tenant.carrier_labels,
    },
    // Invalid rules surface where pricing is configured, so the pipeline escalates tariff_config_error.
    context: (as_of) => {
      if (!rules.ok) throw new TariffConfigError(rules.errors, `margin rules for '${tenant.id}'`);
      return {
        as_of,
        quote_currency,
        max_options: tenant.max_options,
        quote_validity_days: tenant.quote_validity_days,
        fx,
        margin_rules: rules.rules,
        port_groups: {},
        fuel_indices,
      };
    },
  };
}

export function mockWorldSource(world: MockWorld): StaticTariffSource {
  return new StaticTariffSource(world.tariffs);
}
