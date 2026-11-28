import type { SupabaseClient } from "@supabase/supabase-js";
import type { LlmClient } from "../../agents/src/llm.js";
import type { ModelRouting } from "../../agents/src/config.js";
import { SupabaseLegacyTariffSource } from "../../agents/src/sources/tariff-source.js";
import { SupabaseCanonicalTariffSource } from "../../agents/src/sources/canonical.js";
import { CompositeTariffSource } from "../../agents/src/sources/composite.js";
import { SupabaseCompanySettingsStore } from "../../agents/src/sources/company-settings.js";
import { legacyTenantConfig } from "../../agents/src/pipeline/tenant.js";
import { loadTenantConfig, TODAYS_PRICING_SOURCES, type PricingSources } from "../../agents/src/pipeline/settings.js";
import { LINKPORT_TENANT_ID } from "../../agents/src/config.js";
import type { RunDeps } from "./run.js";

/**
 * The production run dependencies for one tenant — the single place the Trigger.dev run task and the
 * operator scripts (poll_once, ingest_email) get them from, so they can never price differently:
 * the tenant's tariffs — its live legacy rate cards (atomic get_rate_card RPC) together with its
 * reviewer-activated tariff snapshots in effect on the pricing date (get_tariff_snapshots, migration
 * 0036: every mode, so hosted air and road price from activated rate sheets) — and its configuration,
 * built from its company settings (migration 0040, read here: once per Trigger run, once per poll_once /
 * ingest invocation). FX and fuel index come from `sources` per quote date (P3a-2/3 fill them; until then
 * none, as before). A missing or invalid settings row escalates tariff_config_error; it never crashes.
 */
export async function productionRunDeps(
  client: SupabaseClient,
  tenantId: string,
  llm: { client: LlmClient; routing: ModelRouting },
  sources: PricingSources = TODAYS_PRICING_SOURCES,
): Promise<RunDeps> {
  // The only configured production tenant until the company's name, signature and locale are settings too
  // (they are not in company_settings): any other tenant would be quoted under Linkport's name and
  // signature, so it is refused rather than mis-signed.
  if (tenantId !== LINKPORT_TENANT_ID) {
    throw new Error(`no tenant configuration for ${tenantId} — the company's name, signature and locale are not settings yet (only the Linkport tenant is configured)`);
  }
  return {
    llm: llm.client,
    routing: llm.routing,
    tariffs: new CompositeTariffSource([new SupabaseLegacyTariffSource(client), new SupabaseCanonicalTariffSource(client)]),
    tenant: await loadTenantConfig(
      new SupabaseCompanySettingsStore((id, columns) => client.from("company_settings").select(columns).eq("tenant_id", id).maybeSingle()),
      tenantId,
      legacyTenantConfig(tenantId).presentation,
      sources,
    ),
  };
}
