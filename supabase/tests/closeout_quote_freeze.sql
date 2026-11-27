-- P1a close-out C1 follow-up (migration 0025): the quote (price receipt) is frozen once the request is
-- 'sending' or 'sent', like the draft (0024). Proves, as service_role (full table writes, bypasses
-- RLS): no column of an approved request's quote can be UPDATEd (v1 price, v2 price/currency/options,
-- breakdown snapshot, validity, rate-card version), it cannot be DELETEd (delete + re-insert would
-- replace it), and no quote can be attached to an approved request. Positive: before approval the
-- quote row is untouched by the gate (requeue of an escalated request still deletes its quote), and
-- the approve → claim → finalize path still completes. Failures are collected and raised together.
-- Runs in a transaction that ROLLS BACK.
begin;

insert into public.tenants (id, name) values ('0e250000-0000-4000-8000-000000000001','Quote Freeze Tenant');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000','1e250000-0000-4000-8000-000000000001','authenticated','authenticated','quotefreeze@test.local', now(), now());
insert into public.profiles (user_id, tenant_id) values
  ('1e250000-0000-4000-8000-000000000001','0e250000-0000-4000-8000-000000000001');

-- b1: v1 quote, approved          b2: v2 quote, approved
-- b3: escalated with a leftover quote (requeue must still delete it)
-- b4: approved request whose quote has been removed by the DB owner (no quote may be attached later)
insert into public.quote_requests (id, tenant_id, source, from_email, status) values
  ('0e250000-0000-4000-8000-0000000000b1','0e250000-0000-4000-8000-000000000001','sample','customer@example.com','awaiting_review'),
  ('0e250000-0000-4000-8000-0000000000b2','0e250000-0000-4000-8000-000000000001','sample','customer@example.com','awaiting_review'),
  ('0e250000-0000-4000-8000-0000000000b3','0e250000-0000-4000-8000-000000000001','sample','customer@example.com','escalated'),
  ('0e250000-0000-4000-8000-0000000000b4','0e250000-0000-4000-8000-000000000001','sample','customer@example.com','awaiting_review');
insert into public.drafts (request_id, tenant_id, subject, body)
  select id, tenant_id, 'Re', 'draft' from public.quote_requests where tenant_id = '0e250000-0000-4000-8000-000000000001';
insert into public.quotes (request_id, tenant_id, rate_card_version, container_type, container_qty, all_in_total, breakdown_snapshot, validity_through) values
  ('0e250000-0000-4000-8000-0000000000b1','0e250000-0000-4000-8000-000000000001','t','40HC',1,100,'{"lines":[]}'::jsonb,'2026-12-31'),
  ('0e250000-0000-4000-8000-0000000000b3','0e250000-0000-4000-8000-000000000001','t','40HC',1,100,'{}'::jsonb,'2026-12-31'),
  ('0e250000-0000-4000-8000-0000000000b4','0e250000-0000-4000-8000-000000000001','t','40HC',1,100,'{}'::jsonb,'2026-12-31');
insert into public.quotes (request_id, tenant_id, quote_version, mode, currency, total_minor, option_count, breakdown_snapshot, validity_through) values
  ('0e250000-0000-4000-8000-0000000000b2','0e250000-0000-4000-8000-000000000001',2,'FCL','EUR',876803,1,'{"options":[{"id":"o1"}]}'::jsonb,'2026-12-31');

create temp table freeze_failures (msg text) on commit drop;
grant insert, select on freeze_failures to authenticated, service_role;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e250000-0000-4000-8000-000000000001"}', true);
do $$
begin
  perform public.approve_request('0e250000-0000-4000-8000-0000000000b1', (select q.approval_fingerprint from public.quote_requests q where q.id = '0e250000-0000-4000-8000-0000000000b1'));
  perform public.approve_request('0e250000-0000-4000-8000-0000000000b2', (select q.approval_fingerprint from public.quote_requests q where q.id = '0e250000-0000-4000-8000-0000000000b2'));
  perform public.approve_request('0e250000-0000-4000-8000-0000000000b4', (select q.approval_fingerprint from public.quote_requests q where q.id = '0e250000-0000-4000-8000-0000000000b4'));
  -- positive: requeue of an escalated request still clears its (unfrozen) quote
  perform public.requeue_request('0e250000-0000-4000-8000-0000000000b3');
  if exists (select 1 from public.quotes where request_id = '0e250000-0000-4000-8000-0000000000b3') then
    insert into freeze_failures values ('requeue could not delete the quote of an escalated request');
  end if;
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

-- the DB owner (not an API role) removes b4's quote, to probe re-attaching one later
alter table public.quotes disable trigger user;
delete from public.quotes where request_id = '0e250000-0000-4000-8000-0000000000b4';
alter table public.quotes enable trigger user;

create function pg_temp.expect_frozen(p_sql text, p_what text) returns void language plpgsql as $$
begin
  execute p_sql;
  insert into freeze_failures values (p_what);
exception when check_violation then null;
end $$;

-- 0027 revoked DELETE on quotes from service_role; grant it back for this transaction only so the
-- freeze trigger's DELETE branch stays proven on its own (defense in depth behind the revoke).
grant delete on public.quotes to service_role;
set local role service_role;
do $$
declare n int;
begin
  -- while 'sending'
  perform pg_temp.expect_frozen($q$update public.quotes set all_in_total = 1 where request_id = '0e250000-0000-4000-8000-0000000000b1'$q$, 'v1 all_in_total of a sending request was UPDATEd');
  perform pg_temp.expect_frozen($q$update public.quotes set breakdown_snapshot = '{"lines":["x"]}' where request_id = '0e250000-0000-4000-8000-0000000000b1'$q$, 'breakdown_snapshot of a sending request was UPDATEd');
  perform pg_temp.expect_frozen($q$update public.quotes set validity_through = '2030-01-01' where request_id = '0e250000-0000-4000-8000-0000000000b1'$q$, 'validity_through of a sending request was UPDATEd');
  perform pg_temp.expect_frozen($q$update public.quotes set rate_card_version = 'forged' where request_id = '0e250000-0000-4000-8000-0000000000b1'$q$, 'rate_card_version of a sending request was UPDATEd');
  perform pg_temp.expect_frozen($q$update public.quotes set total_minor = 1 where request_id = '0e250000-0000-4000-8000-0000000000b2'$q$, 'v2 total_minor of a sending request was UPDATEd');
  perform pg_temp.expect_frozen($q$update public.quotes set currency = 'USD' where request_id = '0e250000-0000-4000-8000-0000000000b2'$q$, 'v2 currency of a sending request was UPDATEd');
  perform pg_temp.expect_frozen($q$update public.quotes set breakdown_snapshot = '{"options":[{"id":"forged"}]}' where request_id = '0e250000-0000-4000-8000-0000000000b2'$q$, 'v2 options of a sending request were UPDATEd');
  perform pg_temp.expect_frozen($q$delete from public.quotes where request_id = '0e250000-0000-4000-8000-0000000000b1'$q$, 'the quote of a sending request was DELETEd');
  perform pg_temp.expect_frozen($q$insert into public.quotes (request_id, tenant_id, rate_card_version, container_type, container_qty, all_in_total, breakdown_snapshot, validity_through) values ('0e250000-0000-4000-8000-0000000000b4','0e250000-0000-4000-8000-000000000001','t','40HC',1,1,'{}','2030-01-01')$q$, 'a quote was attached to a sending request');

  -- the send path still completes
  select count(*) into n from public.claim_for_send('0e250000-0000-4000-8000-000000000001');
  if n <> 3 then insert into freeze_failures values (format('claim_for_send claimed %s rows (expected 3)', n)); end if;
  perform public.finalize_send('0e250000-0000-4000-8000-0000000000b1','0e250000-0000-4000-8000-000000000001', true);
  if not exists (select 1 from public.quote_requests where id = '0e250000-0000-4000-8000-0000000000b1' and status = 'sent') then
    insert into freeze_failures values ('finalize_send did not reach sent');
  end if;

  -- and once 'sent'
  perform pg_temp.expect_frozen($q$update public.quotes set all_in_total = 1 where request_id = '0e250000-0000-4000-8000-0000000000b1'$q$, 'v1 all_in_total of a sent request was UPDATEd');
  perform pg_temp.expect_frozen($q$delete from public.quotes where request_id = '0e250000-0000-4000-8000-0000000000b1'$q$, 'the quote of a sent request was DELETEd');
end $$;
reset role;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from freeze_failures;
  if v_fail is not null then
    raise exception E'QUOTE-FREEZE FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'closeout_quote_freeze PASS — an approved request''s quote cannot be updated, deleted or replaced while sending/sent; requeue and the send path still work' as result;
