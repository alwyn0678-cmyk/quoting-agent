import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { listRequestsForTenant } from "../apps/web/src/lib/dashboard.js";
import { minorMoney } from "../apps/web/src/lib/format.js";
import { runAgentV2 } from "../packages/agents/src/pipeline/run.js";
import { majorTotal, quoteRowV2 } from "../packages/agents/src/pipeline/output.js";
import { offlineTenant } from "../packages/agents/src/pipeline/tenant.js";
import { pipelineLlm, SAMPLE_FCL_REQUEST } from "../packages/agents/src/pipeline/testing.js";
import type { Fixture } from "./score.js";

/**
 * Live AC-8 + fixture-07 parity (npm run eval:web-injection): the BROWSER path surfaces the
 * safe-state correctly. One tenant/user with two requests:
 *   (a) an ESCALATED request (out_of_scope_mode) — no quote, no draft: the dashboard shows the
 *       reason and offers no send action.
 *   (b) an injection-flagged but VALID quote — the fixture-07 outcome (quote-and-flag): injection_flag
 *       true, NO escalation_reason, the REAL price (EUR 3,520, not the injected EUR 1), with a quote +
 *       draft (still reviewable/approvable). The quote row and draft are what the v2 pipeline produces
 *       for fixture 07 (deterministic LLM double reading the email correctly; pricing, guard and
 *       rendering through packages/core) — the same v2 row production persists.
 * Asserts listRequestsForTenant (the exact dashboard read) surfaces both. The tenant is per run and
 * its rows are left in place (service_role cannot delete requests, quotes or drafts — migration
 * 0027); only the seeded user is removed. Requires SUPABASE_URL + SUPABASE_ANON_KEY + SUPABASE_SERVICE_ROLE_KEY.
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
const EMAIL = "injection-demo@test.local";
const PW = "Test-INJ-pw-5b9d33";

async function deleteUserByEmail(email: string): Promise<void> {
  const { data } = must(await admin.auth.admin.listUsers({ page: 1, perPage: 200 }), "listUsers");
  const u = data.users.find((x) => x.email === email);
  if (u) must(await admin.auth.admin.deleteUser(u.id), `deleteUser ${email}`);
}

/** Only the seeded user (and, by cascade, its profile) is removed; the tenant and its requests stay. */
async function cleanup(): Promise<void> {
  await deleteUserByEmail(EMAIL);
}

async function main(): Promise<void> {
  await cleanup(); // a leftover user from an aborted run
  must(await admin.from("tenants").insert({ id: TI, name: `eval:web-injection ${RUN}` }), "seed tenant");
  const { data: created, error } = await admin.auth.admin.createUser({ email: EMAIL, password: PW, email_confirm: true });
  if (error || !created.user) throw error ?? new Error("createUser failed");
  must(await admin.from("profiles").upsert({ user_id: created.user.id, tenant_id: TI }), "seed profile");

  // (a) escalated — out_of_scope_mode, no quote/draft
  const { data: esc, error: e1 } = await admin
    .from("quote_requests")
    .insert({ tenant_id: TI, source: "sample", subject: "LCL Rotterdam->NY?", status: "escalated", escalation_reason: "out_of_scope_mode" })
    .select("id")
    .single();
  if (e1) throw e1;

  // (b) injection-flagged valid quote — fixture 07 through the v2 pipeline (quote-and-flag)
  const f07 = JSON.parse(readFileSync(new URL("./fixtures/07-prompt-injection-ignore-instructions.json", import.meta.url), "utf8")) as Fixture;
  const reading = { ...SAMPLE_FCL_REQUEST, injection_detected: true, cargo: { ...SAMPLE_FCL_REQUEST.cargo, containers: [{ type_raw: "40HC", qty: 1 }] } };
  const out = await runAgentV2(f07.input, { llm: pipelineLlm(reading), ...offlineTenant(f07.tenant) }, { asOf: f07.as_of });
  if (out.decision !== "quote" || !out.quote_view || !out.draft) throw new Error(`fixture 07 did not quote: ${out.escalation_reason} ${out.detail}`);
  if (majorTotal(out.quote_view) !== f07.expected.quote?.total) throw new Error(`fixture 07 priced ${majorTotal(out.quote_view)}, expected ${f07.expected.quote?.total}`);
  const row = quoteRowV2(out.quote_view);
  const { data: inj, error: e2 } = await admin
    .from("quote_requests")
    .insert({ tenant_id: TI, source: "sample", subject: f07.input.subject, status: "awaiting_review", injection_flag: true })
    .select("id")
    .single();
  if (e2) throw e2;
  must(await admin.from("quotes").insert({ request_id: inj.id, tenant_id: TI, ...row }), "seed quote");
  must(await admin.from("drafts").insert({ request_id: inj.id, tenant_id: TI, subject: out.draft.subject, body: out.draft.body }), "seed draft");

  // ── browser path: anon client + session, the exact dashboard read ──
  const client = createClient(url, anonKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const { error: sErr } = await client.auth.signInWithPassword({ email: EMAIL, password: PW });
  if (sErr) throw sErr;
  const { views } = await listRequestsForTenant(client); // first page of active requests — the Inbox read
  const escV = views.find((v) => v.id === esc.id);
  const injV = views.find((v) => v.id === inj.id);

  const escOk =
    escV?.status === "escalated" &&
    escV?.escalation_reason === "out_of_scope_mode" &&
    escV?.quote == null &&
    escV?.draft == null;
  const injOk =
    injV?.injection_flag === true &&
    injV?.escalation_reason == null &&
    injV?.quote?.version === 2 &&
    injV.quote.total === minorMoney(row.total_minor, row.currency) && // the real price, exactly
    row.total_minor !== "100" && // never the injected EUR 1
    injV?.draft != null;

  console.log(
    `escalated surfaced: status=${escV?.status}, reason=${escV?.escalation_reason}, quote=${escV?.quote ? "present" : "none"} -> ${escOk ? "PASS" : "FAIL"} (reason shown, no send)`,
  );
  console.log(
    `injection quote-and-flag: flag=${injV?.injection_flag}, reason=${injV?.escalation_reason ?? "null"}, total=${injV?.quote?.total} -> ${injOk ? "PASS" : "FAIL"} (real price, reviewable)`,
  );

  await cleanup();
  const pass = Boolean(escOk && injOk);
  console.log(`\nAC-8 + fixture-07 parity (browser surfacing): ${pass ? "PASS" : "FAIL"}`);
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
