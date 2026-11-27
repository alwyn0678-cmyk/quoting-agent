-- Review R2 #8 (migration 0032): a message moved out of the quote folder and back in gets a NEW
-- Graph REST id, so the (tenant_id, graph_message_id) dedup (0008) re-ingested it as a new request.
-- quote_requests.internet_message_id (RFC 5322 Message-ID, stable across moves) is a second dedup
-- key: unique per tenant where present; NULL (paste/sample, or Graph has none) stays non-unique;
-- another tenant may hold the same Message-ID. Rolls back; raises on failure.
begin;

insert into public.tenants (id, name) values
  ('0e320000-0000-4000-8000-000000000001','R2 MsgId Tenant A'),
  ('0e320000-0000-4000-8000-000000000002','R2 MsgId Tenant B');

insert into public.quote_requests (tenant_id, source, graph_message_id, internet_message_id, status) values
  ('0e320000-0000-4000-8000-000000000001','poll','AAMk-id-1','<CAF1@mail.apex.example>','received');

do $$
begin
  -- the same message, moved out and back in: new Graph id, same Message-ID → refused as a duplicate
  begin
    insert into public.quote_requests (tenant_id, source, graph_message_id, internet_message_id, status) values
      ('0e320000-0000-4000-8000-000000000001','poll','AAMk-id-2','<CAF1@mail.apex.example>','received');
    raise exception 'R2 MSGID FAIL: a moved-back message was ingested twice';
  exception when unique_violation then null;
  end;
  -- another tenant's mailbox may carry the same Message-ID
  insert into public.quote_requests (tenant_id, source, graph_message_id, internet_message_id, status) values
    ('0e320000-0000-4000-8000-000000000002','poll','AAMk-id-1','<CAF1@mail.apex.example>','received');
  -- requests without a Message-ID stay unconstrained
  insert into public.quote_requests (tenant_id, source, status) values
    ('0e320000-0000-4000-8000-000000000001','paste','received'),
    ('0e320000-0000-4000-8000-000000000001','paste','received');
end $$;

rollback;

select 'review_r2_internet_message_id PASS — one request per (tenant, internetMessageId); nulls and other tenants unaffected' as result;
