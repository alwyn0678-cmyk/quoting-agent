-- Review R2 #1, #3, #4 (migration 0028): the send state machine and sent rows are closed.
--   #1  a 'sending' request leaves 'sending' only via finalize_send: ok → 'sent'; a definite
--       pre-send failure → 'awaiting_review', and only while it is NOT yet claimed (a claimed send may
--       have gone out — it stays claimed for the owner to reconcile, 0011's at-most-once rule). Direct
--       status updates out of 'sending' are refused for every non-owner role. requeue_request refuses
--       a request that was ever approved (a user transition into 'sending'): approval evidence is
--       never deleted. Probe: /private/tmp/claude-501/review-r2/p1_regress.sql.
--   #3  send_claimed_at is frozen once set (nulling it re-issued the row to claim_for_send — a
--       duplicate send); nothing is inserted already claimed.
--   #4  a 'sent' request is frozen except archived_at; tenant_id is immutable always.
--       Probe: /private/tmp/claude-501/review-r2/p2_sent_mutable.sql.
-- Positive: the owner can still reconcile a stuck 'sending' row; a never-approved escalated request
-- still requeues; archive of a sent request works. Failures are collected. Rolls back.
begin;

insert into public.tenants (id, name) values
  ('0e280000-0000-4000-8000-000000000001','R2 State Tenant'),
  ('0e280000-0000-4000-8000-000000000002','R2 Other Tenant');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000','1e280000-0000-4000-8000-000000000001','authenticated','authenticated','r2state@test.local', now(), now());
insert into public.profiles (user_id, tenant_id) values
  ('1e280000-0000-4000-8000-000000000001','0e280000-0000-4000-8000-000000000001');

-- d1: approved + claimed (mail may be out)   d2: approved, unclaimed   d3: approved → sent
-- d4: approved, claimed, reconciled by the owner to error   d5: never approved, escalated   d6: awaiting_review
insert into public.quote_requests (id, tenant_id, source, from_email, subject, body, status) values
  ('0e280000-0000-4000-8000-0000000000d1','0e280000-0000-4000-8000-000000000001','sample','c@example.com','s','b','awaiting_review'),
  ('0e280000-0000-4000-8000-0000000000d2','0e280000-0000-4000-8000-000000000001','sample','c@example.com','s','b','awaiting_review'),
  ('0e280000-0000-4000-8000-0000000000d3','0e280000-0000-4000-8000-000000000001','sample','c@example.com','orig subj','orig inbound','awaiting_review'),
  ('0e280000-0000-4000-8000-0000000000d4','0e280000-0000-4000-8000-000000000001','sample','c@example.com','s','b','awaiting_review'),
  ('0e280000-0000-4000-8000-0000000000d6','0e280000-0000-4000-8000-000000000001','sample','c@example.com','s','b','awaiting_review');
insert into public.quote_requests (id, tenant_id, source, status, escalation_reason) values
  ('0e280000-0000-4000-8000-0000000000d5','0e280000-0000-4000-8000-000000000001','sample','escalated','low_confidence');
insert into public.drafts (request_id, tenant_id, subject, body)
  select id, tenant_id, 'Re', 'approved body' from public.quote_requests where tenant_id = '0e280000-0000-4000-8000-000000000001';
insert into public.quotes (request_id, tenant_id, rate_card_version, container_type, container_qty, all_in_total, breakdown_snapshot, validity_through)
  select id, tenant_id, 't', '40HC', 1, 100, '{}'::jsonb, '2026-12-31'
    from public.quote_requests where tenant_id = '0e280000-0000-4000-8000-000000000001';
insert into public.quote_internals (request_id, tenant_id, pricing_result)
  select id, tenant_id, '{"receipt":"orig"}'::jsonb from public.quote_requests where tenant_id = '0e280000-0000-4000-8000-000000000001';

create temp table state_failures (msg text) on commit drop;
grant insert, select on state_failures to authenticated, service_role;
create function pg_temp.expect_refused(p_sql text, p_what text) returns void language plpgsql as $$
begin
  execute p_sql;
  insert into state_failures values (p_what);
exception
  when insufficient_privilege or check_violation then null;
  when others then insert into state_failures values (format('%s — refused for another reason (%s)', p_what, sqlerrm));
end $$;

-- the reviewer approves d1–d4 (with the fingerprint of what it can see, 0031)
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e280000-0000-4000-8000-000000000001"}', true);
do $$
declare v uuid;
begin
  foreach v in array array['0e280000-0000-4000-8000-0000000000d1','0e280000-0000-4000-8000-0000000000d2',
                           '0e280000-0000-4000-8000-0000000000d3','0e280000-0000-4000-8000-0000000000d4']::uuid[] loop
    perform public.approve_request(v, (select q.approval_fingerprint from public.quote_requests q where q.id = v));
  end loop;
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

-- the worker claims d1, d3, d4 (d2 is withdrawn below before it is claimed)
do $$
begin
  perform public.finalize_send('0e280000-0000-4000-8000-0000000000d2','0e280000-0000-4000-8000-000000000001', false);
  perform public.claim_for_send('0e280000-0000-4000-8000-000000000001');
  perform public.finalize_send('0e280000-0000-4000-8000-0000000000d3','0e280000-0000-4000-8000-000000000001', true);
  -- owner reconciliation of a stuck claimed send (positive: the owner may still do this)
  update public.quote_requests set status = 'error' where id = '0e280000-0000-4000-8000-0000000000d4';
exception when others then
  insert into state_failures values (format('setup: the owner could not reconcile a stuck sending row (%s)', sqlerrm));
end $$;

set local role service_role;
do $$
declare v_id uuid; n int;
begin
  -- #1 leaving 'sending'
  perform pg_temp.expect_refused($q$update public.quote_requests set status = 'error' where id = '0e280000-0000-4000-8000-0000000000d1'$q$, '#1 service_role moved a claimed sending row to error');
  perform pg_temp.expect_refused($q$update public.quote_requests set status = 'awaiting_review' where id = '0e280000-0000-4000-8000-0000000000d1'$q$, '#1 service_role returned a claimed sending row to review directly');
  v_id := public.finalize_send('0e280000-0000-4000-8000-0000000000d1','0e280000-0000-4000-8000-000000000001', false);
  if v_id is not null then
    insert into state_failures values ('#1 finalize_send(false) returned a CLAIMED send (it may have gone out) to review');
  end if;
  -- #3 the lease
  perform pg_temp.expect_refused($q$update public.quote_requests set send_claimed_at = null where id = '0e280000-0000-4000-8000-0000000000d1'$q$, '#3 service_role cleared a send lease');
  perform pg_temp.expect_refused($q$update public.quote_requests set send_claimed_at = now() - interval '1 day' where id = '0e280000-0000-4000-8000-0000000000d1'$q$, '#3 service_role rewrote a send lease');
  select count(*) into n from public.claim_for_send('0e280000-0000-4000-8000-000000000001');
  if n <> 0 then insert into state_failures values (format('#3 claim_for_send re-issued %s already-claimed row(s)', n)); end if;
  perform pg_temp.expect_refused($q$insert into public.quote_requests (tenant_id, source, status, send_claimed_at) values ('0e280000-0000-4000-8000-000000000001','sample','received', now())$q$, '#3 a row was inserted already claimed');
  if not exists (select 1 from public.quote_requests where id = '0e280000-0000-4000-8000-0000000000d1' and status = 'sending' and send_claimed_at is not null) then
    insert into state_failures values ('#1/#3 the claimed send is no longer claimed-sending');
  end if;
  -- #4 a sent row is frozen except archived_at; tenant_id never moves
  perform pg_temp.expect_refused($q$update public.quote_requests set body = 'rewritten inbound' where id = '0e280000-0000-4000-8000-0000000000d3'$q$, '#4 sent row: body rewritten');
  perform pg_temp.expect_refused($q$update public.quote_requests set subject = 'rewritten' where id = '0e280000-0000-4000-8000-0000000000d3'$q$, '#4 sent row: subject rewritten');
  perform pg_temp.expect_refused($q$update public.quote_requests set extraction = '{"forged":1}' where id = '0e280000-0000-4000-8000-0000000000d3'$q$, '#4 sent row: extraction rewritten');
  perform pg_temp.expect_refused($q$update public.quote_requests set created_at = '2000-01-01' where id = '0e280000-0000-4000-8000-0000000000d3'$q$, '#4 sent row: created_at rewritten');
  perform pg_temp.expect_refused($q$update public.quote_requests set graph_message_id = 'zz' where id = '0e280000-0000-4000-8000-0000000000d3'$q$, '#4 sent row: graph_message_id rewritten');
  perform pg_temp.expect_refused($q$update public.quote_requests set tenant_id = '0e280000-0000-4000-8000-000000000002' where id = '0e280000-0000-4000-8000-0000000000d3'$q$, '#4 sent row moved to another tenant');
  perform pg_temp.expect_refused($q$update public.quote_requests set tenant_id = '0e280000-0000-4000-8000-000000000002' where id = '0e280000-0000-4000-8000-0000000000d6'$q$, '#4 an awaiting_review row moved to another tenant');
  begin
    update public.quote_requests set archived_at = now() where id = '0e280000-0000-4000-8000-0000000000d3';
  exception when others then
    insert into state_failures values (format('#4 archived_at of a sent row could not be set (%s)', sqlerrm));
  end;
  -- → 'sent' only from 'sending', even with the one-shot setting forged
  perform set_config('quoteagent.allow_sent', 'on', true);
  perform pg_temp.expect_refused($q$update public.quote_requests set status = 'sent' where id = '0e280000-0000-4000-8000-0000000000d6'$q$, '#1 awaiting_review → sent skipped sending');
  perform set_config('quoteagent.allow_sent', 'off', true);
end $$;
reset role;

-- requeue: never for a request that was ever approved; still for a never-approved escalation
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e280000-0000-4000-8000-000000000001"}', true);
do $$
begin
  perform pg_temp.expect_refused($q$select public.requeue_request('0e280000-0000-4000-8000-0000000000d4')$q$, '#1 requeue deleted the evidence of an approved request');
  begin
    perform public.requeue_request('0e280000-0000-4000-8000-0000000000d5');
  exception when others then
    insert into state_failures values (format('requeue of a never-approved escalation failed (%s)', sqlerrm));
  end;
end $$;
reset role;

do $$
declare v_fail text;
begin
  if (select count(*) from public.quotes where request_id = '0e280000-0000-4000-8000-0000000000d4') <> 1
     or (select count(*) from public.drafts where request_id = '0e280000-0000-4000-8000-0000000000d4') <> 1
     or (select count(*) from public.quote_internals where request_id = '0e280000-0000-4000-8000-0000000000d4') <> 1 then
    insert into state_failures values ('#1 the approved request''s quote/draft/receipt were deleted');
  end if;
  if not exists (select 1 from public.quote_requests where id = '0e280000-0000-4000-8000-0000000000d2' and status = 'awaiting_review') then
    insert into state_failures values ('finalize_send(false) did not return an UNCLAIMED approved request to review');
  end if;
  select string_agg('  ' || msg, E'\n') into v_fail from state_failures;
  if v_fail is not null then
    raise exception E'R2 SEND-STATE FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'review_r2_send_state PASS — sending exits only via finalize_send (claimed sends stay claimed); lease frozen; sent rows frozen except archived_at; tenant_id immutable; approved requests never requeued' as result;
