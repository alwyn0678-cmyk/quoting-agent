import { describe, it, expect } from "vitest";
import {
  pollMailbox,
  pollLookbackHours,
  LEASE_MINUTES,
  type IngestStore,
  type MailboxReader,
  type ReceivedRequest,
} from "./poll.js";
import type { InboundMessage } from "../../graph/src/outlook.js";

function msg(id: string): InboundMessage {
  return {
    id,
    from: "maria@apex.example",
    subject: "Quote 1x40HC RTM->NY",
    body: "Please quote 1 x 40HC Rotterdam to New York.",
    receivedDateTime: `2026-05-25T10:0${id.slice(-1)}:00Z`,
  };
}

/** In-memory store mirroring the DB invariants: graph_message_id is GLOBALLY unique (the dedup key);
 *  rows + cursor are tenant-scoped. */
class FakeStore implements IngestStore {
  rows = new Map<string, { id: string; tenant_id: string; status: string; claimed_at: number | null; requeue_generation: number; internet_message_id: string | null }>(); // keyed by graph_message_id
  private cursors = new Map<string, string>();
  private seq = 0;
  async getCursor(t: string, m: string) {
    return this.cursors.get(`${t}:${m}`) ?? "1970-01-01T00:00:00Z";
  }
  async setCursor(t: string, m: string, c: string) {
    this.cursors.set(`${t}:${m}`, c);
  }
  async insertReceived(row: ReceivedRequest) {
    if (this.rows.has(row.graph_message_id)) return null; // UNIQUE graph_message_id -> dedup (AC-1)
    // UNIQUE (tenant_id, internet_message_id) where not null -> dedup across folder moves (0032)
    if (row.internet_message_id !== null && [...this.rows.values()].some((r) => r.tenant_id === row.tenant_id && r.internet_message_id === row.internet_message_id)) return null;
    const id = `req-${++this.seq}`;
    this.rows.set(row.graph_message_id, { id, tenant_id: row.tenant_id, status: "received", claimed_at: null, requeue_generation: 0, internet_message_id: row.internet_message_id });
    return id;
  }
  now = Date.parse("2026-05-25T12:00:00Z");
  async listRunnable(t: string) {
    const expired = (r: { claimed_at: number | null }) => r.claimed_at === null || r.claimed_at < this.now - LEASE_MINUTES * 60_000;
    return [...this.rows.values()]
      .filter((r) => r.tenant_id === t && (r.status === "received" || (r.status === "processing" && expired(r))))
      .map((r) => ({
        id: r.id,
        claimed_at: r.claimed_at === null ? null : new Date(r.claimed_at).toISOString(),
        requeue_generation: r.requeue_generation,
      }));
  }
  claim(graphId: string, minutesAgo: number) {
    const r = this.rows.get(graphId)!;
    r.status = "processing";
    r.claimed_at = this.now - minutesAgo * 60_000;
  }
  complete(graphId: string) {
    const r = this.rows.get(graphId);
    if (r) r.status = "awaiting_review"; // its agent-run finished
  }
  /** requeue_request (0021 + 0026): back to 'received', lease cleared, generation bumped. */
  requeue(graphId: string) {
    const r = this.rows.get(graphId)!;
    r.status = "received";
    r.claimed_at = null;
    r.requeue_generation += 1;
  }
}

/** Forward reads (no `before`) serve one batch per call; window reads (`before` set — the lookback)
 *  serve the messages of `folder` whose receivedDateTime is in [cursor, before), like Graph's filter. */
class FakeMailbox implements MailboxReader {
  private i = 0;
  windows: { since: string; before: string }[] = [];
  constructor(
    private readonly batches: InboundMessage[][],
    private readonly folder: InboundMessage[] = [],
  ) {}
  async listSince(cursor: string, before?: string) {
    if (before !== undefined) {
      this.windows.push({ since: cursor, before });
      const messages = this.folder.filter((m) => m.receivedDateTime >= cursor && m.receivedDateTime < before);
      return { messages, cursor: messages.at(-1)?.receivedDateTime ?? cursor };
    }
    const messages = this.batches[this.i++] ?? [];
    const last = messages.at(-1);
    return { messages, cursor: last ? last.receivedDateTime : cursor };
  }
}

const TA = "aaaaaaaa-0000-4000-8000-00000000000a";
const TB = "bbbbbbbb-0000-4000-8000-00000000000b";
const MB = "inbox";

describe("1C.1 — scheduled poll (cursor + dedup + re-enqueue)", () => {
  it("AC-1: the same graph message polled twice yields exactly ONE quote_request", async () => {
    const store = new FakeStore();
    const mailbox = new FakeMailbox([
      [msg("m1"), msg("m2")],
      [msg("m2"), msg("m3")], // m2 reappears in the next cycle
    ]);

    const r1 = await pollMailbox(TA, MB, mailbox, store);
    expect(r1.insertedIds).toHaveLength(2);
    expect(r1.duplicates).toBe(0);
    expect(r1.reEnqueued).toEqual([]); // nothing stranded yet
    expect(r1.toRun).toEqual(r1.insertedIds);

    store.complete("m1"); // m1's run finished -> no longer 'received'

    const r2 = await pollMailbox(TA, MB, mailbox, store);
    expect(r2.duplicates).toBe(1); // m2 already seen — dedup hit (AC-1)
    expect(r2.insertedIds).toHaveLength(1); // only m3 is new
    expect(store.rows.size).toBe(3); // m1, m2, m3 — m2 never created a 2nd row

    // W5: m2 is stranded 'received' (pre-existing, not just-inserted) -> re-enqueued; m1 (done) is not.
    const m2id = store.rows.get("m2")!.id;
    const m3id = store.rows.get("m3")!.id;
    expect(r2.reEnqueued).toEqual([m2id]);
    expect(r2.toRun).toEqual([m3id, m2id]);
  });

  it("advances the cursor to the latest receivedDateTime seen, and persists it", async () => {
    const store = new FakeStore();
    const mailbox = new FakeMailbox([[msg("m1"), msg("m2")]]);
    const r = await pollMailbox(TA, MB, mailbox, store);
    expect(r.cursor).toBe("2026-05-25T10:02:00Z"); // m2's receivedDateTime
    expect(await store.getCursor(TA, MB)).toBe("2026-05-25T10:02:00Z");
  });

  it("advances the cursor monotonically — an unsorted/stale page never moves it backward (#4)", async () => {
    const store = new FakeStore();
    await pollMailbox(TA, MB, new FakeMailbox([[msg("m1"), msg("m2")]]), store); // cursor -> 10:02
    expect(await store.getCursor(TA, MB)).toBe("2026-05-25T10:02:00Z");

    // Unsorted page: a NEW message (10:05) followed by a STALE one (10:01). The cursor must jump to the
    // max (10:05), not regress to the last element (10:01) — else newer mail would be polled forever.
    const at = (rdt: string, id: string): InboundMessage => ({ id, from: "a@b.example", subject: "s", body: "b", receivedDateTime: rdt });
    const r = await pollMailbox(TA, MB, new FakeMailbox([[at("2026-05-25T10:05:00Z", "m5"), at("2026-05-25T10:01:00Z", "m1b")]]), store);
    expect(r.cursor).toBe("2026-05-25T10:05:00Z");
    expect(await store.getCursor(TA, MB)).toBe("2026-05-25T10:05:00Z");
  });

  it("P-TENANT: a poll for tenant A inserts/re-enqueues only A's rows, never B's", async () => {
    const store = new FakeStore();
    // B already has a stranded 'received' row from its own ingest.
    await store.insertReceived({
      tenant_id: TB,
      source: "poll",
      graph_message_id: "mb1",
      internet_message_id: null,
      from_email: "x@b.example",
      subject: "s",
      body: "b",
      status: "received",
    });
    const bId = store.rows.get("mb1")!.id;

    const rA = await pollMailbox(TA, MB, new FakeMailbox([[msg("ma1")]]), store);

    expect(rA.insertedIds).toHaveLength(1);
    expect(rA.toRun).not.toContain(bId); // A never enqueues B's request
    expect(rA.reEnqueued).not.toContain(bId);
    expect((await store.listRunnable(TA)).map((r) => r.id)).not.toContain(bId);
  });

  it("recovery: a 'processing' row whose lease expired is re-enqueued; a live lease is not", async () => {
    const store = new FakeStore();
    await pollMailbox(TA, MB, new FakeMailbox([[msg("m1"), msg("m2")]]), store);
    store.claim("m1", LEASE_MINUTES + 1); // crashed run
    store.claim("m2", 5); // in flight
    const r = await pollMailbox(TA, MB, new FakeMailbox([[]]), store);
    expect(r.reEnqueued).toEqual([store.rows.get("m1")!.id]);
  });

  it("enqueue keys: stable across re-polls of the same lease, new for a recovered (expired) lease", async () => {
    const store = new FakeStore();
    const first = await pollMailbox(TA, MB, new FakeMailbox([[msg("m1")]]), store);
    const id = first.insertedIds[0]!;
    const again = await pollMailbox(TA, MB, new FakeMailbox([[]]), store);
    expect(again.enqueueKeys[id]).toBe(first.enqueueKeys[id]); // still received → same key → deduplicated
    store.claim("m1", LEASE_MINUTES + 1);
    const recovered = await pollMailbox(TA, MB, new FakeMailbox([[]]), store);
    expect(recovered.enqueueKeys[id]).not.toBe(first.enqueueKeys[id]); // crashed lease → fresh key
  });
});

describe("C3 — lookback window for mail moved in late; fresh run key after requeue", () => {
  const at = (rdt: string, id: string): InboundMessage => ({ id, from: "a@b.example", subject: "s", body: "b", receivedDateTime: rdt });
  const CURSOR = "2026-05-25T12:00:00Z";

  it("fetches a message whose receivedDateTime is 3 h before the cursor but is in the folder now (default 24 h)", async () => {
    const store = new FakeStore();
    await store.setCursor(TA, MB, CURSOR);
    const mailbox = new FakeMailbox([[]], [at("2026-05-25T09:00:00Z", "moved-in")]);
    const r = await pollMailbox(TA, MB, mailbox, store, { lookbackHours: pollLookbackHours({}) });
    expect(r.insertedIds).toHaveLength(1);
    expect(store.rows.has("moved-in")).toBe(true);
    expect(mailbox.windows).toEqual([{ since: "2026-05-24T12:00:00.000Z", before: CURSOR }]);
    expect(r.cursor).toBe(CURSOR); // a late message never moves the cursor backward
  });

  it("a message re-seen by the next poll's lookback is not inserted twice (tenant-scoped dedup)", async () => {
    const store = new FakeStore();
    await store.setCursor(TA, MB, CURSOR);
    const folder = [at("2026-05-25T09:00:00Z", "moved-in")];
    const first = await pollMailbox(TA, MB, new FakeMailbox([[]], folder), store, { lookbackHours: 24 });
    const again = await pollMailbox(TA, MB, new FakeMailbox([[]], folder), store, { lookbackHours: 24 });
    expect(first.insertedIds).toHaveLength(1);
    expect(again.insertedIds).toEqual([]);
    expect(again.duplicates).toBe(1);
    expect(store.rows.size).toBe(1);
  });

  it("the window is bounded: mail older than the lookback is not read (residual limit)", async () => {
    const store = new FakeStore();
    await store.setCursor(TA, MB, CURSOR);
    const folder = [at("2026-05-25T09:00:00Z", "3h-late"), at("2026-05-25T05:00:00Z", "7h-late")];
    const r = await pollMailbox(TA, MB, new FakeMailbox([[]], folder), store, { lookbackHours: 6 });
    expect([...store.rows.keys()]).toEqual(["3h-late"]);
    expect(r.insertedIds).toHaveLength(1);
  });

  it("QUOTEAGENT_POLL_LOOKBACK_HOURS: default 24, positive numbers accepted, anything else refused", () => {
    expect(pollLookbackHours({})).toBe(24);
    expect(pollLookbackHours({ QUOTEAGENT_POLL_LOOKBACK_HOURS: "" })).toBe(24);
    expect(pollLookbackHours({ QUOTEAGENT_POLL_LOOKBACK_HOURS: "6" })).toBe(6);
    expect(pollLookbackHours({ QUOTEAGENT_POLL_LOOKBACK_HOURS: "0.5" })).toBe(0.5);
    for (const bad of ["0", "-1", "abc", "Infinity", "12h"]) {
      expect(() => pollLookbackHours({ QUOTEAGENT_POLL_LOOKBACK_HOURS: bad })).toThrow(/QUOTEAGENT_POLL_LOOKBACK_HOURS/);
    }
  });

  it("an invalid lookback passed directly is refused before any read", async () => {
    const mailbox = new FakeMailbox([[msg("m1")]]);
    await expect(pollMailbox(TA, MB, mailbox, new FakeStore(), { lookbackHours: -2 })).rejects.toThrow(/lookback/);
    expect(mailbox.windows).toEqual([]);
  });

  it("after requeue the run idempotency key differs from the original run's key", async () => {
    const store = new FakeStore();
    const first = await pollMailbox(TA, MB, new FakeMailbox([[msg("m1")]]), store, { lookbackHours: 24 });
    const id = first.insertedIds[0]!;
    store.claim("m1", 5);
    store.complete("m1"); // the run escalated / errored; a reviewer re-runs it
    store.requeue("m1");
    const rerun = await pollMailbox(TA, MB, new FakeMailbox([[]]), store, { lookbackHours: 24 });
    expect(rerun.toRun).toContain(id);
    expect(rerun.enqueueKeys[id]).not.toBe(first.enqueueKeys[id]);
    store.requeue("m1"); // a second re-run is fresh again
    const rerun2 = await pollMailbox(TA, MB, new FakeMailbox([[]]), store, { lookbackHours: 24 });
    expect(new Set([first.enqueueKeys[id], rerun.enqueueKeys[id], rerun2.enqueueKeys[id]]).size).toBe(3);
  });
});

describe("R2 #8 — dedup on internetMessageId across folder moves", () => {
  const CURSOR = "2026-05-25T12:00:00Z";
  const moved = (graphId: string): InboundMessage => ({
    id: graphId, // Graph REST ids change when a message moves folders
    internetMessageId: "<CAF1@mail.apex.example>",
    from: "a@b.example",
    subject: "s",
    body: "b",
    receivedDateTime: "2026-05-25T09:00:00Z",
  });

  it("a message moved out and back in (new Graph id, same internetMessageId) within the lookback is not re-ingested", async () => {
    const store = new FakeStore();
    await store.setCursor(TA, MB, CURSOR);
    const first = await pollMailbox(TA, MB, new FakeMailbox([[]], [moved("AAMk-id-1")]), store, { lookbackHours: 24 });
    const again = await pollMailbox(TA, MB, new FakeMailbox([[]], [moved("AAMk-id-2")]), store, { lookbackHours: 24 });
    expect(first.insertedIds).toHaveLength(1);
    expect(again.insertedIds).toEqual([]);
    expect(again.duplicates).toBe(1);
    expect(store.rows.size).toBe(1);
  });

  it("the internetMessageId is persisted with the request (null when Graph has none)", async () => {
    const store = new FakeStore();
    const seen: ReceivedRequest[] = [];
    const recording: IngestStore = { ...store, getCursor: (t, m) => store.getCursor(t, m), setCursor: (t, m, c) => store.setCursor(t, m, c),
      listRunnable: (t) => store.listRunnable(t), insertReceived: (r) => (seen.push(r), store.insertReceived(r)) };
    await pollMailbox(TA, MB, new FakeMailbox([[moved("g1"), msg("m2")]]), recording, { lookbackHours: 24 });
    expect(seen.map((r) => r.internet_message_id)).toEqual(["<CAF1@mail.apex.example>", null]);
  });
});
