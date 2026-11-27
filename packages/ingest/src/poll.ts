import type { InboundMessage } from "../../graph/src/outlook.js";

/**
 * Scheduled-poll logic (1C.1). One cycle for ONE tenant mailbox: read the stored cursor, list mail
 * newer than it (OutlookMailbox.listSince), persist each message as a 'received' quote_request —
 * de-duplicated by the UNIQUE graph_message_id so the same message polled twice yields exactly one
 * request (AC-1) — advance the cursor, then surface the 'received' requests to (re-)enqueue an
 * agent-run for (AUTONOMY W5: stranded received are recovered, not lost).
 *
 * The autonomous path runs as service_role, which BYPASSES RLS — so tenant isolation here is
 * CODE-LEVEL: every store call is explicitly scoped to `tenantId` (P-TENANT), never left to RLS.
 * Triggering the durable agent-run for `toRun` is the caller's job (the Trigger.dev task, 1C.2);
 * that run is idempotent, so re-enqueuing an in-flight request is harmless.
 *
 * Lookback (P1a close-out C3): mail MOVED into the quote folder keeps its original receivedDateTime,
 * so a cursor-only read never sees it once the cursor has passed that time. Each cycle therefore
 * also reads the window [cursor − lookback, cursor) — default 24 h, QUOTEAGENT_POLL_LOOKBACK_HOURS.
 * Re-seen messages are dedup no-ops (tenant-scoped graph_message_id, migration 0008). The forward
 * read [cursor, …) stays separate so the cursor always advances, however busy the window is.
 * Residual limit: a message moved in more than the lookback after it was received is still missed
 * (and a window read is capped at 1000 messages); Graph delta sync replaces this in P4.
 */

/** A claimed run older than this is presumed crashed and may be re-claimed (claim_request default;
 *  beyond the run task's 60-minute max duration). */
export const LEASE_MINUTES = 70;

/** Default lookback for mail moved into the folder late (hours). */
export const DEFAULT_POLL_LOOKBACK_HOURS = 24;

function assertLookback(hours: number, source: string): number {
  if (!Number.isFinite(hours) || hours <= 0) {
    throw new Error(`poll lookback must be a positive number of hours — ${source}`);
  }
  return hours;
}

/** The lookback from QUOTEAGENT_POLL_LOOKBACK_HOURS (unset/empty → 24). Anything that is not a
 *  positive number is refused loudly rather than silently shrinking or disabling the window. */
export function pollLookbackHours(env: Record<string, string | undefined> = process.env): number {
  const raw = env.QUOTEAGENT_POLL_LOOKBACK_HOURS;
  if (raw === undefined || raw.trim() === "") return DEFAULT_POLL_LOOKBACK_HOURS;
  return assertLookback(Number(raw), `QUOTEAGENT_POLL_LOOKBACK_HOURS="${raw}"`);
}

/** A new message to persist. Dedup keys (per tenant): graph_message_id (0008) and, when Graph has one,
 *  internet_message_id (0032) — the Graph REST id changes when a message moves folders, the
 *  RFC 5322 Message-ID does not, so a message moved out and back in is not ingested twice. */
export interface ReceivedRequest {
  tenant_id: string;
  source: "poll";
  graph_message_id: string;
  internet_message_id: string | null;
  from_email: string;
  subject: string;
  body: string;
  status: "received";
}

/** The narrow persistence the poll needs. Every method is tenant-scoped by argument (P-TENANT). */
export interface IngestStore {
  getCursor(tenantId: string, mailbox: string): Promise<string>;
  setCursor(tenantId: string, mailbox: string, cursor: string): Promise<void>;
  /** Insert a received request; dedup on the UNIQUE graph_message_id. Returns the new request id, or
   *  null if a request for that graph_message_id already existed (the dedup hit — AC-1). */
  insertReceived(row: ReceivedRequest): Promise<string | null>;
  /** Requests to (re-)run for THIS tenant: 'received', or 'processing' with an expired lease. */
  listRunnable(tenantId: string): Promise<RunnableRequest[]>;
}

export interface RunnableRequest {
  id: string;
  /** The current lease's claim time (null for a never-claimed or requeued request). */
  claimed_at: string | null;
  /** Bumped by every human requeue (requeue_request, migration 0026); 0 for a fresh request. */
  requeue_generation: number;
}

/**
 * Enqueue idempotency key for one run attempt: the request, its requeue generation and its current
 * lease. A re-poll while a run is queued or in flight reuses the key (deduplicated by Trigger.dev
 * within its TTL), while a crashed run's expired lease or a human requeue (which clears the lease, so
 * the lease part alone would repeat the original run's key) yields a new key — recovery and re-runs
 * are never answered with the old completed run.
 */
export function enqueueKey(r: RunnableRequest): string {
  return `run-request:${r.id}:g${r.requeue_generation}:${r.claimed_at ?? "unclaimed"}`;
}

/** Just the read half of OutlookMailbox the poll uses (structural — real wrapper + fakes satisfy it).
 *  With `before`, a window read of [cursor, before). */
export interface MailboxReader {
  listSince(cursor: string, before?: string): Promise<{ messages: InboundMessage[]; cursor: string }>;
}

export interface PollResult {
  insertedIds: string[]; // request ids newly ingested this cycle
  duplicates: number; // messages already seen (dedup hits — AC-1)
  cursor: string; // advanced cursor
  reEnqueued: string[]; // pre-existing stranded request ids (W5 + expired leases)
  toRun: string[]; // the set to trigger an agent-run for: new ∪ stranded
  /** One idempotency key per id in toRun (enqueueKey). */
  enqueueKeys: Record<string, string>;
}

export interface PollOptions {
  /** Hours before the cursor to re-read for late-moved mail (default: pollLookbackHours()). */
  lookbackHours?: number;
}

export async function pollMailbox(
  tenantId: string,
  mailbox: string,
  reader: MailboxReader,
  store: IngestStore,
  options: PollOptions = {},
): Promise<PollResult> {
  const lookbackHours =
    options.lookbackHours === undefined
      ? pollLookbackHours()
      : assertLookback(options.lookbackHours, `got ${options.lookbackHours}`);
  const cursor = await store.getCursor(tenantId, mailbox);
  const since = new Date(Date.parse(cursor) - lookbackHours * 3_600_000).toISOString();
  const late = await reader.listSince(since, cursor); // mail moved in after the cursor passed it
  const fresh = await reader.listSince(cursor);
  const messages = [...late.messages, ...fresh.messages];

  // Advance the cursor ONLY to the latest receivedDateTime actually seen, never backward — robust to a
  // stale or unsorted page (a non-monotonic cursor would silently skip mail). ISO-8601 sorts
  // lexicographically = chronologically, so a string compare is a time compare here.
  let next = cursor;
  for (const m of messages) if (m.receivedDateTime > next) next = m.receivedDateTime;

  const insertedIds: string[] = [];
  let duplicates = 0;
  for (const m of messages) {
    const id = await store.insertReceived({
      tenant_id: tenantId,
      source: "poll",
      graph_message_id: m.id,
      internet_message_id: m.internetMessageId ?? null,
      from_email: m.from,
      subject: m.subject,
      body: m.body,
      status: "received",
    });
    if (id) insertedIds.push(id);
    else duplicates += 1;
  }

  await store.setCursor(tenantId, mailbox, next);

  // Stranded = runnable requests that aren't the ones we just inserted: 'received' whose run never
  // started, or 'processing' whose lease expired (the run crashed mid-flight).
  const runnable = await store.listRunnable(tenantId);
  const reEnqueued = runnable.map((r) => r.id).filter((id) => !insertedIds.includes(id));
  const enqueueKeys: Record<string, string> = {};
  for (const id of insertedIds) enqueueKeys[id] = enqueueKey({ id, claimed_at: null, requeue_generation: 0 });
  for (const r of runnable) if (!insertedIds.includes(r.id)) enqueueKeys[r.id] = enqueueKey(r);

  return { insertedIds, duplicates, cursor: next, reEnqueued, toRun: [...insertedIds, ...reEnqueued], enqueueKeys };
}
