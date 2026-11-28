import { COMPANY_SETTINGS_COLUMNS, type CompanySettingsStore } from "../pipeline/settings.js";

/** One read of a tenant's row, e.g. supabase.from("company_settings").select(COMPANY_SETTINGS_COLUMNS)
 *  .eq("tenant_id", id).maybeSingle() — a function, so this module needs no supabase-js types. */
export type SettingsRowQuery = (tenantId: string, columns: string) => PromiseLike<{ data: unknown; error: unknown }>;

/** PostgREST / Postgres: the table is not there — a database without migration 0040. */
const TABLE_MISSING = new Set(["PGRST205", "42P01"]);
const errorCode = (e: unknown): unknown => (typeof e === "object" && e !== null ? (e as { code?: unknown }).code : undefined);

/**
 * Production settings store (P3a-1): the tenant's company_settings row (migration 0040), read as the worker
 * (service_role). No row — and no table, on a database without 0040 — is null: the tenant's configuration
 * then refuses to price (tariff_config_error naming it; docs/setup/p3a-deploy.md). Any other error is an
 * infrastructure fault and propagates (the run retries).
 */
export class SupabaseCompanySettingsStore implements CompanySettingsStore {
  constructor(private readonly query: SettingsRowQuery) {}

  async read(tenantId: string): Promise<unknown | null> {
    const { data, error } = await this.query(tenantId, COMPANY_SETTINGS_COLUMNS);
    if (error) {
      if (TABLE_MISSING.has(errorCode(error) as string)) return null;
      throw error;
    }
    return data ?? null;
  }
}
