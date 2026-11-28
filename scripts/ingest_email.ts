import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { runAndPersist } from "../packages/ingest/src/run.js";
import { productionRunDeps } from "../packages/ingest/src/production.js";
import { SupabaseRunStore, createServiceClient } from "../packages/ingest/src/supabase-store.js";
import {
  createLlmFromEnv,
  LINKPORT_TENANT_ID,
} from "../packages/agents/src/index.js";

/**
 * Run ONE email through the live pipeline and persist it so it appears in the dashboard — the same
 * extract -> gate -> price -> guard -> render -> atomic-persist the autonomous run-request task does, but
 * in-process (no Trigger.dev worker needed). Inserts the email as a 'paste' quote_request under the
 * Linkport demo tenant, then runAndPersist (live Anthropic + live Supabase rate card).
 *
 * Usage: node --env-file=.env --import tsx scripts/ingest_email.ts <email.json>
 * The JSON may be {from,subject,body} or a golden fixture ({input:{from,subject,body}}).
 */
function loadEmail(path: string): { from: string; subject: string; body: string } {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  const e = ((parsed as { input?: unknown }).input ?? parsed) as Record<string, unknown>;
  if (typeof e.from !== "string" || typeof e.subject !== "string" || typeof e.body !== "string") {
    throw new Error("email JSON must have string fields: from, subject, body");
  }
  return { from: e.from, subject: e.subject, body: e.body };
}

async function main(): Promise<void> {
  const path = process.argv[2];
  if (!path) {
    console.error("usage: node --env-file=.env --import tsx scripts/ingest_email.ts <email.json>");
    process.exit(1);
  }
  const email = loadEmail(path);
  const tenantId = LINKPORT_TENANT_ID;
  const supabase = createServiceClient();

/** The env-configured LLM; this script processes real mail, so demo (recorded) mode is refused. */
function liveLlm() {
  const llm = createLlmFromEnv();
  if (llm.mode === "demo") throw new Error("ingest needs a live LLM provider (ANTHROPIC_API_KEY or QUOTEAGENT_MODEL)");
  return { client: llm.client, routing: llm.routing };
}

  const { data, error } = await supabase
    .from("quote_requests")
    .insert({ tenant_id: tenantId, source: "paste", from_email: email.from, subject: email.subject, body: email.body, status: "received" })
    .select("id")
    .single();
  if (error) throw error;
  const requestId = data.id as string;
  console.log(`ingested request ${requestId} (source=paste) — running the live pipeline...`);

  // Paste rows have no dedup, so a pipeline failure must not strand the row in 'received'/'processing'
  // forever — mark it 'error' (same markError the Trigger.dev run task uses on failure) and exit 1.
  const store = new SupabaseRunStore(supabase);
  const owner = `ingest_email:${randomUUID()}`;
  let summary;
  try {
    summary = await runAndPersist(tenantId, requestId, owner, await productionRunDeps(supabase, tenantId, liveLlm()), store);
  } catch (err) {
    console.error(`pipeline FAILED for request ${requestId}: ${err instanceof Error ? err.message : String(err)}`);
    try {
      await store.markError(tenantId, requestId, owner);
      console.error(`request ${requestId} marked status=error`);
    } catch (markErr) {
      console.error(`could not mark request ${requestId} as error: ${markErr instanceof Error ? markErr.message : String(markErr)}`);
    }
    process.exit(1);
  }

  console.log(JSON.stringify(summary, null, 2));
  console.log("Done — refresh the dashboard to see it.");
  process.exit(0);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
