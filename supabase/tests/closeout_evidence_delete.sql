-- P1a close-out C2 follow-up (migration 0027): evidence survives parent deletes. The FKs from
-- quotes / drafts / quote_internals (ON DELETE CASCADE) and audit_log (ON DELETE SET NULL) run as
-- the table owner, so a DELETE of the parent request used to erase the receipts of a sent quote and
-- orphan its audit trail, straight past the 0024/0025 freeze triggers. Proves, as service_role:
--   1. no DELETE / TRUNCATE on quote_requests, quotes, drafts (a sending, a sent and an
--      awaiting_review request with pricing receipts all survive, with their audit linkage);
--   2. no INSERT on audit_log (a forged "user" transition into 'sending' needs DB-owner access);
--   3. even with DELETE granted back (simulating a future grant), the BEFORE DELETE guard refuses to
--      delete a 'sending' or 'sent' request for any role but the table owner;
--   4. a 'sent' request cannot be moved out of 'sent' (that would unfreeze its draft and quote).
-- Positive: the table owner can still delete (the future explicit purge path), cascading normally.
-- Failures are collected and raised together. Runs in a transaction that ROLLS BACK.
begin;

insert into public.tenants (id, name) values ('0e270000-0000-4000-8000-000000000001','Evidence Delete Tenant');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000','1e270000-0000-4000-8000-000000000001','authenticated','authenticated','evidence27@test.local', now(), now());
insert into public.profiles (user_id, tenant_id) values
  ('1e270000-0000-4000-8000-000000000001','0e270000-0000-4000-8000-000000000001');

-- c1: will be 'sending'   c2: will be 'sent'   c3: awaiting_review with pricing receipts
insert into public.quote_requests (id, tenant_id, source, from_email, status) values
  ('0e270000-0000-4000-8000-0000000000c1','0e270000-0000-4000-8000-000000000001','sample','customer@example.com','awaiting_review'),
  ('0e270000-0000-4000-8000-0000000000c2','0e270000-0000-4000-8000-000000000001','sample','customer@example.com','awaiting_review'),
  ('0e270000-0000-4000-8000-0000000000c3','0e270000-0000-4000-8000-000000000001','sample','customer@example.com','awaiting_review');
insert into public.drafts (request_id, tenant_id, subject, body)
  select id, tenant_id, 'Re', 'draft' from public.quote_requests where tenant_id = '0e270000-0000-4000-8000-000000000001';
insert into public.quotes (request_id, tenant_id, rate_card_version, container_type, container_qty, all_in_total, breakdown_snapshot, validity_through)
  select id, tenant_id, 't', '40HC', 1, 100, '{}'::jsonb, '2026-12-31'
    from public.quote_requests where tenant_id = '0e270000-0000-4000-8000-000000000001';
insert into public.quote_internals (request_id, tenant_id, pricing_result)
  select id, tenant_id, '{"candidates":[]}'::jsonb
    from public.quote_requests where tenant_id = '0e270000-0000-4000-8000-000000000001';
insert into public.audit_log (tenant_id, request_id, event, model)
  select tenant_id, id, 'quote', 'model-x' from public.quote_requests where tenant_id = '0e270000-0000-4000-8000-000000000001';

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e270000-0000-4000-8000-000000000001"}', true);
do $$
begin
  perform public.approve_request('0e270000-0000-4000-8000-0000000000c1', (select q.approval_fingerprint from public.quote_requests q where q.id = '0e270000-0000-4000-8000-0000000000c1'));
  perform public.approve_request('0e270000-0000-4000-8000-0000000000c2', (select q.approval_fingerprint from public.quote_requests q where q.id = '0e270000-0000-4000-8000-0000000000c2'));
end $$;
reset role;
select set_config('request.jwt.claims', '', true);
do $$
begin
  perform public.finalize_send('0e270000-0000-4000-8000-0000000000c2','0e270000-0000-4000-8000-000000000001', true);
end $$;

create temp table evidence_failures (msg text) on commit drop;
grant insert, select on evidence_failures to service_role;

create function pg_temp.expect_refused(p_sql text, p_what text) returns void language plpgsql as $$
begin
  execute p_sql;
  insert into evidence_failures values (p_what);
exception
  when insufficient_privilege or check_violation then null;
  when others then  -- refused, but not by the privilege/guard under test
    insert into evidence_failures values (format('%s — not refused by privilege or guard (%s)', p_what, sqlerrm));
end $$;

-- evidence still in place for every request, with its audit linkage
create function pg_temp.check_evidence(p_phase text) returns void language plpgsql as $$
declare v_id uuid;
begin
  foreach v_id in array array['0e270000-0000-4000-8000-0000000000c1','0e270000-0000-4000-8000-0000000000c2',
                              '0e270000-0000-4000-8000-0000000000c3']::uuid[] loop
    if not exists (select 1 from public.quote_requests where id = v_id)
       or not exists (select 1 from public.quotes where request_id = v_id)
       or not exists (select 1 from public.drafts where request_id = v_id)
       or not exists (select 1 from public.quote_internals where request_id = v_id)
       or not exists (select 1 from public.audit_log where request_id = v_id and event = 'quote') then
      insert into evidence_failures values (format('%s: evidence of %s was erased or unlinked', p_phase, v_id));
    end if;
  end loop;
end $$;

-- ── 1–2, 4. as service_role ──
set local role service_role;
do $$
begin
  perform pg_temp.expect_refused($q$delete from public.quote_requests where id = '0e270000-0000-4000-8000-0000000000c1'$q$, 'service_role DELETEd a sending request');
  perform pg_temp.expect_refused($q$delete from public.quote_requests where id = '0e270000-0000-4000-8000-0000000000c2'$q$, 'service_role DELETEd a sent request');
  perform pg_temp.expect_refused($q$delete from public.quote_requests where id = '0e270000-0000-4000-8000-0000000000c3'$q$, 'service_role DELETEd a request holding pricing receipts');
  perform pg_temp.expect_refused($q$delete from public.quotes where request_id = '0e270000-0000-4000-8000-0000000000c3'$q$, 'service_role DELETEd a quote');
  perform pg_temp.expect_refused($q$delete from public.drafts where request_id = '0e270000-0000-4000-8000-0000000000c3'$q$, 'service_role DELETEd a draft');
  perform pg_temp.expect_refused($q$truncate public.quotes$q$, 'service_role TRUNCATEd quotes');
  perform pg_temp.expect_refused($q$truncate public.drafts$q$, 'service_role TRUNCATEd drafts');
  perform pg_temp.expect_refused($q$truncate public.quote_requests cascade$q$, 'service_role TRUNCATEd quote_requests');
  perform pg_temp.expect_refused($q$insert into public.audit_log (tenant_id, request_id, event, actor_type, detail) values ('0e270000-0000-4000-8000-000000000001','0e270000-0000-4000-8000-0000000000c3','transition','user','{"from":"awaiting_review","to":"sending"}')$q$, 'service_role INSERTed a forged user transition into audit_log');
  perform pg_temp.expect_refused($q$update public.quote_requests set status = 'escalated' where id = '0e270000-0000-4000-8000-0000000000c2'$q$, 'service_role moved a sent request out of sent');
  perform pg_temp.check_evidence('service_role');
end $$;
reset role;

-- ── 3. the guard, independent of privileges: grant DELETE back for this transaction only ──
grant delete on public.quote_requests to service_role;
set local role service_role;
do $$
begin
  perform pg_temp.expect_refused($q$delete from public.quote_requests where id = '0e270000-0000-4000-8000-0000000000c1'$q$, 'guard: a non-owner role with DELETE removed a sending request');
  perform pg_temp.expect_refused($q$delete from public.quote_requests where id = '0e270000-0000-4000-8000-0000000000c2'$q$, 'guard: a non-owner role with DELETE removed a sent request');
  perform pg_temp.check_evidence('guard');
end $$;
reset role;

-- ── positive: the table owner (the future explicit purge path) can still delete ──
do $$
begin
  delete from public.quote_requests where id = '0e270000-0000-4000-8000-0000000000c2';
  if exists (select 1 from public.quote_requests where id = '0e270000-0000-4000-8000-0000000000c2')
     or exists (select 1 from public.quotes where request_id = '0e270000-0000-4000-8000-0000000000c2') then
    insert into evidence_failures values ('the table owner could not purge a sent request');
  end if;
exception when others then
  insert into evidence_failures values (format('the table owner could not purge a sent request: %s', sqlerrm));
end $$;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from evidence_failures;
  if v_fail is not null then
    raise exception E'EVIDENCE FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'closeout_evidence_delete PASS — service_role cannot delete/truncate requests, quotes or drafts, nor forge audit rows; sending/sent requests are delete-guarded for non-owners; sent is terminal; the owner can still purge' as result;
