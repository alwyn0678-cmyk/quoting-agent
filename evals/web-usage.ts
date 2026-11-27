import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { listUsageForTenant } from "../apps/web/src/lib/usage.js";
import { DRAFT_MODEL, EXTRACTION_MODEL } from "../packages/agents/src/config.js";

/**
 * Live P-1C.6 (npm run eval:web-usage): the BROWSER path surfaces well-formed usage on BOTH the
 * quote and escalate paths (T13 parity), and audit_log is RLS-isolated to the caller's tenant.
 * Seeds tenant TI with a 'quote' and an 'escalate' run, and a SECOND tenant TO with its own run;
 * signs in as TI's user and asserts listUsageForTenant (the exact /usage read) returns only TI's two
 * usage rows — both well-formed — and never TO's. Usage rows are written the way production writes
 * them (claim_request + persist_run_outcome): service_role cannot insert audit rows (migration 0027).
 * Tenants are per run and their rows are left in place (evidence is not deletable); only the
 * seeded user is removed. Requires
 * SUPABASE_URL + SUPABASE_ANON_KEY + SUPABASE_SERVICE_ROLE_KEY.
 */

const url = process.env.SUPABASE_URL ?? "";
const anonKey = process.env.SUPABASE_ANON_KEY ?? "";
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
if (!url || !anonKey || !serviceKey) {
  console.error("SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY required");
  process.exit(1);
}

const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

/** supabase-js never throws — fail LOUDLY with context instead of ignoring a returned error. */
function must<T extends { error: unknown }>(res: T, what: string): T {
  if (res.error) throw new Error(`${what} failed: ${res.error instanceof Error ? res.error.message : JSON.stringify(res.error)}`);
  return res;
}

const RUN = new Date().toISOString();
const TI = randomUUID(); // per run: evidence rows are never deleted (migration 0027)
const TO = randomUUID();
const OWNER = `eval-web-usage-${RUN}`;
const EMAIL = "usage-demo@test.local";
const PW = "Test-USG-pw-2a8f44";
const TO_MARKER = 999; // input_tokens value only TO's row carries — must never be visible to TI

async function deleteUserByEmail(email: string): Promise<void> {
  const { data } = must(await admin.auth.admin.listUsers({ page: 1, perPage: 200 }), "listUsers");
  const u = data.users.find((x) => x.email === email);
  if (u) must(await admin.auth.admin.deleteUser(u.id), `deleteUser ${email}`);
}

/** Only the seeded user (and, by cascade, its profile) is removed; tenants, requests and audit rows stay. */
async function cleanup(): Promise<void> {
  await deleteUserByEmail(EMAIL);
}

interface Usage {
  model: string;
  input_tokens: number;
  output_tokens: number;
  est_cost_usd: number;
}

/** One run's usage row, through the production path: a received request, claimed under an owner,
 *  persisted as a quote (with a minimal v1 quote) or an escalation — persist_run_outcome writes the row. */
async function seedRun(tenantId: string, outcome: "quote" | "escalate", usage: Usage): Promise<void> {
  const { data: req, error } = await admin
    .from("quote_requests")
    .insert({ tenant_id: tenantId, source: "sample", subject: `usage ${outcome} ${RUN}`, status: "received" })
    .select("id")
    .single();
  if (error) throw error;
  must(await admin.rpc("claim_request", { p_tenant_id: tenantId, p_request_id: req.id, p_owner: OWNER }), `claim ${outcome}`);
  const quote =
    outcome === "quote"
      ? { rate_card_version: "eval-usage", container_type: "40HC", container_qty: 1, all_in_total: 3520,
          breakdown_snapshot: { all_in_total: 3520 }, validity_through: "2026-12-31" }
      : null;
  const { data: transitioned } = must(
    await admin.rpc("persist_run_outcome", {
      p_request_id: req.id,
      p_tenant_id: tenantId,
      p_status: outcome === "quote" ? "awaiting_review" : "escalated",
      p_escalation_reason: outcome === "quote" ? null : "missing_required_field",
      p_injection_flag: false,
      p_quote: quote,
      p_draft: null,
      p_usage: usage,
      p_owner: OWNER,
    }),
    `persist ${outcome}`,
  );
  if (transitioned !== true) throw new Error(`persist ${outcome}: the run did not transition`);
}

async function main(): Promise<void> {
  await cleanup(); // a leftover user from an aborted run
  must(
    await admin.from("tenants").insert([
      { id: TI, name: `eval:web-usage ${RUN}` },
      { id: TO, name: `eval:web-usage other ${RUN}` },
    ]),
    "seed tenants",
  );
  const { data: created, error } = await admin.auth.admin.createUser({ email: EMAIL, password: PW, email_confirm: true });
  if (error || !created.user) throw error ?? new Error("createUser failed");
  must(await admin.from("profiles").upsert({ user_id: created.user.id, tenant_id: TI }), "seed profile");

  // The usage.model format the pipeline writes ("<model> (<step>)", run.ts usageOf), on the configured models.
  const QUOTE_MODELS = `${EXTRACTION_MODEL} (extract), ${DRAFT_MODEL} (draft)`;
  const EXTRACT_ONLY = `${EXTRACTION_MODEL} (extract)`;
  await seedRun(TI, "quote", {
    model: QUOTE_MODELS,
    input_tokens: 1280,
    output_tokens: 360,
    est_cost_usd: 0.0462,
  });
  await seedRun(TI, "escalate", { model: EXTRACT_ONLY, input_tokens: 760, output_tokens: 110, est_cost_usd: 0.0196 });
  // another tenant's run — must stay invisible to TI
  await seedRun(TO, "quote", { model: EXTRACT_ONLY, input_tokens: TO_MARKER, output_tokens: 50, est_cost_usd: 0.9 });

  // ── browser path: anon client + session, the exact /usage read ──
  const client = createClient(url, anonKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const { error: sErr } = await client.auth.signInWithPassword({ email: EMAIL, password: PW });
  if (sErr) throw sErr;
  const view = await listUsageForTenant(client);

  const events = view.rows.map((r) => r.event).sort();
  const wellFormed = view.rows.every(
    (r) => typeof r.model === "string" && (r.model ?? "").length > 0 && r.input_tokens > 0 && r.output_tokens > 0 && r.est_cost_usd >= 0,
  );
  const isolated = view.rows.every((r) => r.input_tokens !== TO_MARKER); // never sees TO's row

  const bothPaths = events.length === 2 && events[0] === "escalate" && events[1] === "quote";
  const totalsOk = view.totals.runs === 2 && view.totals.input_tokens === 2040 && view.totals.output_tokens === 470;

  console.log(`rows=${view.rows.length} events=[${events.join(",")}] well-formed=${wellFormed} -> ${bothPaths && wellFormed ? "PASS" : "FAIL"} (T13 parity, both paths)`);
  console.log(`totals: runs=${view.totals.runs} in=${view.totals.input_tokens} out=${view.totals.output_tokens} cost=$${view.totals.est_cost_usd.toFixed(4)} -> ${totalsOk ? "PASS" : "FAIL"}`);
  console.log(`audit_log RLS isolation (TO row hidden): ${isolated ? "PASS" : "FAIL"}`);

  await cleanup();
  const pass = bothPaths && wellFormed && totalsOk && isolated;
  console.log(`\nP-1C.6 usage observability (browser): ${pass ? "PASS" : "FAIL"}`);
  process.exit(pass ? 0 : 1);
}

main().catch(async (e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e));
  try {
    await cleanup();
  } catch {
    /* best effort */
  }
  process.exit(1);
});
