-- 0032 — review R2 #8: dedup inbound mail on the RFC 5322 Message-ID as well as the Graph id.
-- Graph REST ids are mutable: a message moved out of the quote folder and back in (inside the poll's
-- lookback window, 0026/C3) comes back under a NEW id, and the (tenant_id, graph_message_id) key
-- (0008) ingested it as a second request. The poll now stores internetMessageId; one request per
-- (tenant, Message-ID). Nullable — existing rows, paste/sample requests and messages Graph reports
-- without one are unconstrained (partial index). The ingest store treats this index's unique
-- violation as "already ingested" (packages/ingest/src/supabase-store.ts). Immutable Graph ids
-- (Prefer: IdType="ImmutableId") are the P4 alternative — docs/ASSUMPTIONS.md D7.
-- Proof: supabase/tests/review_r2_internet_message_id.sql.
alter table public.quote_requests add column if not exists internet_message_id text;
create unique index if not exists quote_requests_tenant_internet_message_id_key
  on public.quote_requests (tenant_id, internet_message_id)
  where internet_message_id is not null;
