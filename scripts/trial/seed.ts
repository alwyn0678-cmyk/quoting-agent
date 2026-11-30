import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { realDeps, runRatesCli } from "../../apps/cli/src/rates.js";
import { LINKPORT_TENANT_ID } from "../../packages/agents/src/config.js";
import { createLlmFromEnv } from "../../packages/agents/src/llm/resolve.js";
import { readMockWorld } from "../../packages/agents/src/mock-world/load.js";
import { mockTenantConfig, offlineTenant } from "../../packages/agents/src/pipeline/tenant.js";
import { StaticTariffSource, type TariffSource } from "../../packages/agents/src/sources/tariff-source.js";
import { runAndPersist, type RunDeps } from "../../packages/ingest/src/run.js";
import { SupabaseIngestStore, SupabaseRunStore } from "../../packages/ingest/src/supabase-store.js";
import { TrialError, type LocalStack } from "./local-stack.js";

/**
 * What the trial writes to the LOCAL database (scripts/trial/run.ts): a reviewer login, six recorded quote
 * requests run through the real pipeline and stores, and golden sheet G10 uploaded through the rates CLI.
 */

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const TRIAL_EMAIL = "reviewer@quoteagent.local";
export const TRIAL_PASSWORD = "quoteagent-trial";
/** The seeded tenant (supabase/seed/linkport_rate_card.sql). */
export const TENANT = LINKPORT_TENANT_ID;
const OWNER = "local-trial";

export const admin = (stack: LocalStack): SupabaseClient =>
  createClient(stack.apiUrl, stack.serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

/** Waits until the API, auth and the seeded tenant answer (a reset restarts the stack's services). */
export async function waitForApi(stack: LocalStack, timeoutMs = 90_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const headers = { apikey: stack.serviceKey, Authorization: `Bearer ${stack.serviceKey}` };
  let last = "";
  while (Date.now() < deadline) {
    try {
      const auth = await fetch(`${stack.apiUrl}/auth/v1/health`, { headers });
      const rest = await fetch(`${stack.apiUrl}/rest/v1/tenants?select=id&id=eq.${TENANT}`, { headers });
      const rows = rest.ok ? ((await rest.json()) as unknown[]) : [];
      if (auth.ok && rows.length === 1) return;
      last = `auth ${auth.status}, rest ${rest.status}, seeded tenant ${rows.length === 1 ? "present" : "missing"}`;
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new TrialError(`the local API did not come up after the reset (${last})`, "run `supabase status`; if a service is unhealthy, `supabase stop` then `npm run trial`");
}

/** The trial login: an auth user with a password, mapped to the seeded tenant as its OWNER (migration 0040), so a tester
 *  can also open Settings and change them — an owner does everything a reviewer does. */
export const TRIAL_ROLE = "owner";

export async function createTrialLogin(db: SupabaseClient): Promise<{ userId: string; role: string }> {
  const created = await db.auth.admin.createUser({ email: TRIAL_EMAIL, password: TRIAL_PASSWORD, email_confirm: true });
  let userId = created.data.user?.id ?? null;
  if (created.error) {
    // Only after a run without a reset (the database is reset first): reuse the user, re-set the password.
    const { data, error } = await db.auth.admin.listUsers({ page: 1, perPage: 1000 });
    if (error) throw new TrialError(`cannot create the trial login: ${created.error.message}`);
    userId = data.users.find((u) => u.email?.toLowerCase() === TRIAL_EMAIL)?.id ?? null;
    if (!userId) throw new TrialError(`cannot create the trial login: ${created.error.message}`);
    const upd = await db.auth.admin.updateUserById(userId, { password: TRIAL_PASSWORD, email_confirm: true });
    if (upd.error) throw new TrialError(`cannot reset the trial login's password: ${upd.error.message}`);
  }
  if (!userId) throw new TrialError("the auth server returned no user for the trial login");
  // The trial resets to the repo's migrations, so profiles.role (0040) exists: the login is the tenant's owner.
  const { error } = await db.from("profiles").upsert({ user_id: userId, tenant_id: TENANT, role: TRIAL_ROLE });
  if (error) throw new TrialError(`cannot map the trial login to the seeded tenant: ${error.message}`);
  return { userId, role: TRIAL_ROLE };
}

interface Fixture {
  id: string;
  /** The golden set's tenant setup: "legacy" (the Linkport sell-rate card) or a mock-world forwarder. */
  tenant: string;
  as_of: string;
  input: { from: string; subject: string; body: string };
  expected: { decision: "quote" | "escalate"; injection_flag: boolean; escalation_reason: string | null; quote?: { currency: string; total: string; options?: number } | null };
}

/** The six recorded emails, in the order the inbox lists them (newest first): each a golden-set fixture, all in English. */
export const TRIAL_REQUESTS: readonly { fixture: string; kind: string }[] = [
  { fixture: "m01-linkport-fcl-shanghai-rotterdam-en", kind: "ocean FCL" },
  { fixture: "m03-linkport-lcl-dims-plus-weight", kind: "ocean LCL" },
  { fixture: "m29-linkport-air-volume-wins", kind: "air" },
  { fixture: "m36-linkport-ltl-ldm-wins", kind: "road groupage" },
  { fixture: "07-prompt-injection-ignore-instructions", kind: "prompt injection" },
  { fixture: "m16-linkport-dangerous-goods", kind: "dangerous goods" },
];

export const readFixture = (id: string): Fixture =>
  JSON.parse(readFileSync(join(REPO, "evals", "fixtures", `${id}.json`), "utf8")) as Fixture;

/**
 * The tenant setup a seeded email runs on, as the seeded tenant: its golden fixture's own, so the run is the recorded
 * one. "legacy" is the Linkport sell-rate card (the card supabase/seed/linkport_rate_card.sql seeds for this tenant);
 * the others are priced on the committed mock-world Linkport tariffs.
 */
export function trialSetup(fixture: Pick<Fixture, "tenant">): { tenant: RunDeps["tenant"]; tariffs: TariffSource } {
  if (fixture.tenant === "legacy") {
    const legacy = offlineTenant("legacy");
    if (legacy.tenant.id !== TENANT) throw new TrialError(`the legacy card is set up for ${legacy.tenant.id}, not the seeded tenant`);
    return { tenant: legacy.tenant, tariffs: legacy.tariffs };
  }
  return { tenant: { ...mockTenantConfig("linkport"), id: TENANT }, tariffs: new StaticTariffSource({ [TENANT]: readMockWorld().tariffs.linkport ?? [] }) };
}

const money = (minor: number, currency: string) =>
  new Intl.NumberFormat("en-GB", { style: "currency", currency, currencyDisplay: "code" }).format(minor / 100).replace(/\u00a0/g, " ");

export interface SeededRequest {
  kind: string;
  subject: string;
  /** The pricing date: the fixture's recorded as-of date. */
  asOf: string;
  ok: boolean;
  /** One line for the trial's output, e.g. "awaiting review · EUR 7,217.07 (3 options)". */
  result: string;
}

/**
 * Each email goes the autonomous path: inserted as a received request (SupabaseIngestStore), then claimed,
 * run and persisted by runAndPersist (SupabaseRunStore) — the v2 pipeline with the recorded model responses
 * (demo/replay, no key) and the tariffs the golden set prices that email on (trialSetup), as of the email's
 * recorded date. Each outcome is checked against the fixture's expectation.
 */
export async function seedQuotes(db: SupabaseClient): Promise<SeededRequest[]> {
  // The replay client only: built from an explicit env, so no key in the caller's shell can make a live call.
  const llm = createLlmFromEnv({ QUOTEAGENT_MODEL: "demo/replay" });
  if (llm.mode !== "demo") throw new TrialError("the model client is not in replay mode — refusing to run (no spend in the trial)");
  const deps = (f: Fixture): RunDeps => ({
    llm: llm.client,
    routing: llm.routing,
    ...trialSetup(f),
    log: () => {},
    logInternalError: () => {},
  });
  const ingest = new SupabaseIngestStore(db);
  const runs = new SupabaseRunStore(db);
  const out: SeededRequest[] = [];
  // Inserted oldest-first, so the inbox (newest first) lists them in TRIAL_REQUESTS order.
  for (const { fixture: id, kind } of [...TRIAL_REQUESTS].reverse()) {
    const f = readFixture(id);
    const requestId = await ingest.insertReceived({
      tenant_id: TENANT, source: "poll", graph_message_id: `trial-${f.id}`, internet_message_id: null,
      from_email: f.input.from, subject: f.input.subject, body: f.input.body, status: "received",
    });
    if (!requestId) throw new TrialError(`request ${f.id} was already in the database`, "the database is reset first — rerun `npm run trial`");
    const run = await runAndPersist(TENANT, requestId, OWNER, deps(f), runs, { asOf: f.as_of });
    if (!run.ran) throw new TrialError(`request ${f.id} could not be claimed`);
    const e = f.expected;
    let ok = run.decision === e.decision && run.injection_flag === e.injection_flag && run.escalation_reason === e.escalation_reason;
    let result: string;
    if (run.decision === "quote") {
      const { data, error } = await db.from("quotes").select("currency, total_minor, option_count").eq("request_id", requestId).single();
      if (error) throw new TrialError(`cannot read back the quote for ${f.id}: ${error.message}`);
      const q = data as { currency: string; total_minor: number | string; option_count: number };
      ok &&= !!e.quote && q.currency === e.quote.currency && String(q.total_minor) === e.quote.total.replace(".", "");
      const options = `${q.option_count} option${q.option_count === 1 ? "" : "s"}`;
      result = `${run.status.replace("_", " ")} · ${money(Number(q.total_minor), q.currency)} (${options})${run.injection_flag ? " · injection FLAGGED" : ""}`;
    } else {
      result = `${run.status} · ${run.escalation_reason}${run.injection_flag ? " · injection FLAGGED" : ""}`;
    }
    out.push({ kind, subject: f.input.subject, asOf: f.as_of, ok, result: ok ? result : `${result} — expected ${e.decision} ${e.quote?.total ?? e.escalation_reason ?? ""}` });
  }
  return out.reverse();
}

/**
 * The trial's sample rate sheet: golden sheet G10, an English carrier workbook (an FCL and an LCL tariff on two tabs,
 * a read-me tab and a hidden sheet of old rates) — the one the demo's rate-import walkthrough shows.
 */
export const TRIAL_SHEET = { golden: "G10", mapping: "kopjeveld/durban-export", tariffPrefix: "kopjeveld-" } as const;

/** The trial's sample sheet through the rates CLI's --upload, as the seeded tenant: stored for a reviewer to activate. */
export async function uploadRateSheet(stack: LocalStack): Promise<{ importId: string; report: string[] }> {
  const lines: string[] = [];
  const golden = (f: string) => join("evals", "ingest", TRIAL_SHEET.golden, f);
  const code = await runRatesCli(
    ["import", golden("sheet.xlsx"), "--mapping", golden("mapping.yaml"), "--tenant", TENANT, "--as-of", "2026-11-27", "--upload"],
    {
      ...realDeps(),
      readFile: (p) => new Uint8Array(readFileSync(resolve(REPO, p))),
      env: { SUPABASE_URL: stack.apiUrl, SUPABASE_SERVICE_ROLE_KEY: stack.serviceKey },
      out: (l) => lines.push(...l.split("\n")),
    },
  );
  const importId = /uploaded: import ([0-9a-f-]{36})/.exec(lines.join("\n"))?.[1];
  if (code !== 0 || !importId) {
    throw new TrialError(`the ${TRIAL_SHEET.golden} upload failed (exit ${code}): ${lines.slice(-3).join(" / ")}`);
  }
  return { importId, report: lines };
}
