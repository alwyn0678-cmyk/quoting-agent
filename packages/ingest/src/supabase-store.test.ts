import { describe, it, expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { SupabaseIngestStore } from "./supabase-store.js";
import type { ReceivedRequest } from "./poll.js";

const ROW: ReceivedRequest = {
  tenant_id: "aaaaaaaa-0000-4000-8000-00000000000a",
  source: "poll",
  graph_message_id: "AAMk-id-2",
  internet_message_id: "<CAF1@mail.apex.example>",
  from_email: "a@b.example",
  subject: "s",
  body: "b",
  status: "received",
};

/** A client whose quote_requests upsert answers with `result` and records what it was sent. */
function client(result: { data: unknown; error: unknown }) {
  const sent: unknown[] = [];
  const c = {
    from: () => ({
      upsert: (row: unknown) => {
        sent.push(row);
        return { select: () => Promise.resolve(result) };
      },
    }),
  };
  return { client: c as unknown as SupabaseClient, sent };
}

describe("SupabaseIngestStore.insertReceived — dedup (review R2 #8)", () => {
  it("a fresh insert returns the new id and sends the internet_message_id", async () => {
    const f = client({ data: [{ id: "req-1" }], error: null });
    expect(await new SupabaseIngestStore(f.client).insertReceived(ROW)).toBe("req-1");
    expect(f.sent[0]).toMatchObject({ internet_message_id: "<CAF1@mail.apex.example>" });
  });
  it("a unique violation on the internetMessageId index (same message under a new Graph id) is a duplicate, not an error", async () => {
    const f = client({ data: null, error: { code: "23505", message: 'duplicate key value violates unique constraint "quote_requests_tenant_internet_message_id_key"' } });
    expect(await new SupabaseIngestStore(f.client).insertReceived(ROW)).toBeNull();
  });
  it("any other database error still throws", async () => {
    const f = client({ data: null, error: { code: "42501", message: "permission denied" } });
    await expect(new SupabaseIngestStore(f.client).insertReceived(ROW)).rejects.toBeTruthy();
  });
});
