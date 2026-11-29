/**
 * Usage / cost observability (1C.6). Reads the caller's latest audit_log usage rows (RLS-scoped to
 * their tenant) and the tenant totals from the usage_summary() RPC (migration 0026): per-run model +
 * tokens + estimated cost, plus totals. This is the observability evidence for the learning goal
 * (P-1C.6 / T13 parity) and the cost signal behind the K2 kill switch. Same structural-client
 * discipline as dashboard.ts — no supabase-js type dep, immune to dependency duplication, trivially
 * fakeable.
 */

type QueryResult = PromiseLike<{ data: unknown; error: unknown }>;
interface AuditQuery extends QueryResult {
  not(column: string, operator: string, value: null): AuditQuery;
  order(column: string, options: { ascending: boolean }): AuditQuery;
  limit(count: number): AuditQuery;
}
export interface UsageReader {
  from(table: string): { select(columns: string): AuditQuery };
  rpc(fn: string): QueryResult;
}

/** The per-run table shows at most this many (latest) runs; the totals always cover every run. */
export const USAGE_ROW_LIMIT = 200;

export interface UsageRow {
  id: string;
  request_id: string | null;
  event: string;
  model: string | null;
  input_tokens: number;
  output_tokens: number;
  est_cost_usd: number;
  created_at: string;
}

export interface UsageView {
  rows: UsageRow[];
  totals: { runs: number; input_tokens: number; output_tokens: number; est_cost_usd: number };
}

/** A raw audit_log row as selected below. Token/cost columns are nullable in the DB; numeric may
 *  arrive as a string from PostgREST, so it is coerced. */
export interface RawUsageRow {
  id: string;
  request_id: string | null;
  event: string;
  model: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  est_cost_usd: number | string | null;
  created_at: string;
}

const num = (x: unknown): number => {
  const n = typeof x === "string" ? Number(x) : typeof x === "number" ? x : 0;
  return Number.isFinite(n) ? n : 0;
};

/** The usage_summary() result: one aggregate row (PostgREST returns a set-returning function as an
 *  array; bigint/numeric may arrive as strings). No row is an error — never shown as zero usage. */
function buildUsageTotals(summary: unknown): UsageView["totals"] {
  const row: unknown = Array.isArray(summary) ? summary[0] : summary;
  if (typeof row !== "object" || row === null) throw new Error("usage_summary() returned no row");
  const r = row as Record<string, unknown>;
  return { runs: num(r.runs), input_tokens: num(r.input_tokens), output_tokens: num(r.output_tokens), est_cost_usd: num(r.est_cost_usd) };
}

/** Pure: normalize raw audit rows (nullable/string numerics) to the per-run log, with the tenant totals
 *  taken from usage_summary() — never summed from the fetched rows, which are only the latest page.
 *  Only usage-bearing rows (a model was recorded) are surfaced — that is the per-invocation token log. */
export function buildUsageView(rows: RawUsageRow[], summary: unknown): UsageView {
  const usageRows: UsageRow[] = rows
    .filter((r) => r.model !== null)
    .map((r) => ({
      id: r.id,
      request_id: r.request_id,
      event: r.event,
      model: r.model,
      input_tokens: num(r.input_tokens),
      output_tokens: num(r.output_tokens),
      est_cost_usd: num(r.est_cost_usd),
      created_at: r.created_at,
    }));
  return { rows: usageRows, totals: buildUsageTotals(summary) };
}

const USAGE_SELECT = "id, request_id, event, model, input_tokens, output_tokens, est_cost_usd, created_at";

/** The caller's latest usage rows (bounded) + their tenant's totals over every run. Both reads are
 *  RLS-scoped; usage_summary() is SECURITY INVOKER and also filters to auth_tenant_id(). */
export async function listUsageForTenant(client: UsageReader): Promise<UsageView> {
  const [rowsRes, summaryRes] = await Promise.all([
    client
      .from("audit_log")
      .select(USAGE_SELECT)
      .not("model", "is", null)
      .order("created_at", { ascending: false })
      .limit(USAGE_ROW_LIMIT),
    client.rpc("usage_summary"),
  ]);
  if (rowsRes.error) throw rowsRes.error;
  if (summaryRes.error) throw summaryRes.error;
  return buildUsageView(rowsRes.data as unknown as RawUsageRow[], summaryRes.data);
}

/** The recorded model column as its steps: "claude-x (extract), gpt-y (draft)" → [{ claude-x, extract }, { gpt-y, draft }]. */
export function modelSteps(model: string | null): { model: string; step: string | null }[] {
  if (!model) return [];
  return model
    .split(/,\s*/)
    .filter((p) => p.trim().length > 0)
    .map((p) => {
      const m = /^(.*\S)\s+\(([a-z_]+)\)$/.exec(p.trim());
      return m ? { model: m[1]!, step: m[2]! } : { model: p.trim(), step: null };
    });
}
