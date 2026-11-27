-- Review R4 #3, #5 (migration 0033): a sent request's send record and pricing receipts are final.
--   #3  freeze_approved_draft (0024) froze only subject/body/edited_body/request_id/tenant_id, so
--       service_role could rewrite a sent draft's send record (sent_at -> 2001-01-01, status -> 'draft').
--       Now: once the request is 'sent', every drafts column is frozen; while it is 'sending', sent_at/
--       status change only inside finalize_send(ok) (one-shot setting), every other column stays frozen.
--       Probe: /private/tmp/claude-501/review-r4/sentat.sql.
--   #5  service_role kept INSERT on quote_internals; UNIQUE(request_id) protected only requests that
--       already had a receipt, so a fabricated receipt could be added to a sent request without one.
--       Now: no receipt is added to, changed on or removed from a 'sending'/'sent' request (UPDATE and
--       DELETE stay revoked from service_role; they are granted back here, in this transaction only, so
--       the trigger's own UPDATE/DELETE branch is proven behind the revoke).
--       Probe: /private/tmp/claude-501/review-r4/qi.sql.
-- Positive: approve -> claim -> finalize(ok) still completes with drafts.sent_at set; a receipt can
-- still be written for a request that is not yet approved. Failures are collected. Rolls back.
begin;

insert into public.tenants (id, name) values ('0e330000-0000-4000-8000-000000000001','R4 Sent Record Tenant');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000','1e330000-0000-4000-8000-000000000001','authenticated','authenticated','r4sent@test.local', now(), now());
insert into public.profiles (user_id, tenant_id) values
  ('1e330000-0000-4000-8000-000000000001','0e330000-0000-4000-8000-000000000001');

-- e1: approved -> claimed -> sent, no receipt   e2: approved, still 'sending', no receipt
-- e3: approved -> sent, WITH a receipt           e4: awaiting_review, no receipt (not frozen)
insert into public.quote_requests (id, tenant_id, source, from_email, status) values
  ('0e330000-0000-4000-8000-0000000000e1','0e330000-0000-4000-8000-000000000001','sample','c@example.com','awaiting_review'),
  ('0e330000-0000-4000-8000-0000000000e2','0e330000-0000-4000-8000-000000000001','sample','c@example.com','awaiting_review'),
  ('0e330000-0000-4000-8000-0000000000e3','0e330000-0000-4000-8000-000000000001','sample','c@example.com','awaiting_review'),
  ('0e330000-0000-4000-8000-0000000000e4','0e330000-0000-4000-8000-000000000001','sample','c@example.com','awaiting_review');
insert into public.drafts (request_id, tenant_id, subject, body)
  select id, tenant_id, 'Re', 'approved body' from public.quote_requests where tenant_id = '0e330000-0000-4000-8000-000000000001';
insert into public.quotes (request_id, tenant_id, rate_card_version, container_type, container_qty, all_in_total, breakdown_snapshot, validity_through)
  select id, tenant_id, 't', '40HC', 1, 100, '{}'::jsonb, '2026-12-31'
    from public.quote_requests where tenant_id = '0e330000-0000-4000-8000-000000000001';
insert into public.quote_internals (request_id, tenant_id, pricing_result) values
  ('0e330000-0000-4000-8000-0000000000e3','0e330000-0000-4000-8000-000000000001','{"receipt":"orig"}'::jsonb);

create temp table r4_failures (msg text) on commit drop;
grant insert, select on r4_failures to authenticated, service_role;
-- refused only counts when the freeze trigger refuses it (the grants needed are in place below)
create function pg_temp.expect_frozen(p_sql text, p_what text) returns void language plpgsql as $$
begin
  execute p_sql;
  insert into r4_failures values (p_what);
exception
  when check_violation then null;
  when others then insert into r4_failures values (format('%s — refused for another reason (%s)', p_what, sqlerrm));
end $$;

-- the reviewer approves e1–e3
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e330000-0000-4000-8000-000000000001"}', true);
do $$
declare v uuid;
begin
  foreach v in array array['0e330000-0000-4000-8000-0000000000e1','0e330000-0000-4000-8000-0000000000e2',
                           '0e330000-0000-4000-8000-0000000000e3']::uuid[] loop
    perform public.approve_request(v, (select q.approval_fingerprint from public.quote_requests q where q.id = v));
  end loop;
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

grant update, delete on public.quote_internals to service_role;  -- this transaction only (see header)
set local role service_role;
do $$
declare n int;
begin
  -- positive: approve -> claim -> finalize(ok) completes, stamping the draft's send record (e1, e3)
  select count(*) into n from public.claim_for_send('0e330000-0000-4000-8000-000000000001');
  if n <> 3 then insert into r4_failures values (format('setup: claim_for_send claimed %s rows (expected 3)', n)); end if;
  perform public.finalize_send('0e330000-0000-4000-8000-0000000000e1','0e330000-0000-4000-8000-000000000001', true);
  perform public.finalize_send('0e330000-0000-4000-8000-0000000000e3','0e330000-0000-4000-8000-000000000001', true);
  select count(*) into n from public.quote_requests q join public.drafts d on d.request_id = q.id
   where q.id in ('0e330000-0000-4000-8000-0000000000e1','0e330000-0000-4000-8000-0000000000e3')
     and q.status = 'sent' and d.status = 'sent' and d.sent_at = now();
  if n <> 2 then insert into r4_failures values (format('approve -> claim -> finalize(ok) stamped %s of 2 sent drafts', n)); end if;

  -- #3 a sent draft's send record (and every other column) is final — even with the setting forged
  perform pg_temp.expect_frozen($q$update public.drafts set sent_at = '2001-01-01' where request_id = '0e330000-0000-4000-8000-0000000000e1'$q$, '#3 sent draft: sent_at rewritten');
  perform pg_temp.expect_frozen($q$update public.drafts set status = 'draft' where request_id = '0e330000-0000-4000-8000-0000000000e1'$q$, '#3 sent draft: status set back to draft');
  perform pg_temp.expect_frozen($q$update public.drafts set sent_at = null where request_id = '0e330000-0000-4000-8000-0000000000e1'$q$, '#3 sent draft: sent_at cleared');
  perform pg_temp.expect_frozen($q$update public.drafts set simulated_sent_at = now() where request_id = '0e330000-0000-4000-8000-0000000000e1'$q$, '#3 sent draft: simulated_sent_at rewritten');
  perform set_config('quoteagent.allow_draft_sent', 'on', true);
  perform pg_temp.expect_frozen($q$update public.drafts set sent_at = '2001-01-01' where request_id = '0e330000-0000-4000-8000-0000000000e1'$q$, '#3 sent draft: sent_at rewritten with the finalize_send setting forged');
  perform set_config('quoteagent.allow_draft_sent', 'off', true);
  -- ... and a 'sending' draft's send record changes only inside finalize_send
  perform pg_temp.expect_frozen($q$update public.drafts set sent_at = '2001-01-01' where request_id = '0e330000-0000-4000-8000-0000000000e2'$q$, '#3 sending draft: sent_at stamped outside finalize_send');
  perform pg_temp.expect_frozen($q$update public.drafts set status = 'sent' where request_id = '0e330000-0000-4000-8000-0000000000e2'$q$, '#3 sending draft: status set outside finalize_send');
  perform pg_temp.expect_frozen($q$update public.drafts set simulated_sent_at = now() where request_id = '0e330000-0000-4000-8000-0000000000e2'$q$, '#3 sending draft: simulated_sent_at rewritten');
  if exists (select 1 from public.drafts where request_id = '0e330000-0000-4000-8000-0000000000e1'
              and (sent_at is distinct from now() or status <> 'sent')) then
    insert into r4_failures values ('#3 the sent draft''s send record changed');
  end if;

  -- #5 no receipt is added to a sent or sending request, and an existing one is not rewritten
  -- (positive first: a request that is not yet approved still takes its receipt — persist_run_outcome's window)
  begin
    insert into public.quote_internals (request_id, tenant_id, pricing_result) values
      ('0e330000-0000-4000-8000-0000000000e4','0e330000-0000-4000-8000-000000000001','{"receipt":"pre-review"}');
  exception when others then
    insert into r4_failures values (format('a receipt for an awaiting_review request was refused (%s)', sqlerrm));
  end;
  perform pg_temp.expect_frozen($q$insert into public.quote_internals (request_id, tenant_id, pricing_result) values ('0e330000-0000-4000-8000-0000000000e1','0e330000-0000-4000-8000-000000000001','{"fabricated":true}')$q$, '#5 a fabricated receipt was added to a sent request');
  perform pg_temp.expect_frozen($q$insert into public.quote_internals (request_id, tenant_id, pricing_result) values ('0e330000-0000-4000-8000-0000000000e2','0e330000-0000-4000-8000-000000000001','{"fabricated":true}')$q$, '#5 a fabricated receipt was added to a sending request');
  perform pg_temp.expect_frozen($q$update public.quote_internals set pricing_result = '{"rewritten":true}' where request_id = '0e330000-0000-4000-8000-0000000000e3'$q$, '#5 the receipt of a sent request was rewritten');
  perform pg_temp.expect_frozen($q$delete from public.quote_internals where request_id = '0e330000-0000-4000-8000-0000000000e3'$q$, '#5 the receipt of a sent request was deleted');
  perform pg_temp.expect_frozen($q$update public.quote_internals set request_id = '0e330000-0000-4000-8000-0000000000e2' where request_id = '0e330000-0000-4000-8000-0000000000e4'$q$, '#5 a receipt was moved onto a sending request');
  select count(*) into n from public.quote_internals
   where request_id in ('0e330000-0000-4000-8000-0000000000e1','0e330000-0000-4000-8000-0000000000e2','0e330000-0000-4000-8000-0000000000e3');
  if n <> 1 or not exists (select 1 from public.quote_internals where request_id = '0e330000-0000-4000-8000-0000000000e3'
                            and pricing_result = '{"receipt":"orig"}'::jsonb) then
    insert into r4_failures values ('#5 the receipts of the approved requests changed');
  end if;
end $$;
reset role;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from r4_failures;
  if v_fail is not null then
    raise exception E'R4 SENT-RECORD FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'review_r4_sent_record PASS — a sent draft is fully frozen and a sending one''s send record changes only in finalize_send; no receipt is added, rewritten or removed once a request is sending/sent; approve -> claim -> finalize(ok) still stamps sent_at' as result;
