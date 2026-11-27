-- Review R2 #6 (migration 0029): who approved survives the approver's account deletion.
-- audit_log.actor_id references auth.users ON DELETE SET NULL (kept as is), so deleting a reviewer
-- erased who approved — and the live evals delete their users every run. Every attributed audit row
-- now also snapshots the actor's id and email at write time (actor_uid, actor_email), and audit rows
-- are immutable for every role except the two foreign-key actions (actor_id / request_id → NULL).
-- Probe: /private/tmp/claude-501/review-r2/p1_regress.sql §D. Rolls back; raises on failure.
begin;

insert into public.tenants (id, name) values ('0e290000-0000-4000-8000-000000000001','R2 Actor Tenant');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000','1e290000-0000-4000-8000-000000000001','authenticated','authenticated','approver29@test.local', now(), now());
insert into public.profiles (user_id, tenant_id) values
  ('1e290000-0000-4000-8000-000000000001','0e290000-0000-4000-8000-000000000001');
insert into public.quote_requests (id, tenant_id, source, from_email, status) values
  ('0e290000-0000-4000-8000-0000000000e1','0e290000-0000-4000-8000-000000000001','sample','c@example.com','awaiting_review'),
  ('0e290000-0000-4000-8000-0000000000e2','0e290000-0000-4000-8000-000000000001','sample','c@example.com','escalated');
insert into public.drafts (request_id, tenant_id, subject, body) values
  ('0e290000-0000-4000-8000-0000000000e1','0e290000-0000-4000-8000-000000000001','Re','body');
insert into public.quotes (request_id, tenant_id, rate_card_version, container_type, container_qty, all_in_total, breakdown_snapshot, validity_through) values
  ('0e290000-0000-4000-8000-0000000000e1','0e290000-0000-4000-8000-000000000001','t','40HC',1,100,'{}'::jsonb,'2026-12-31');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e290000-0000-4000-8000-000000000001"}', true);
do $$
begin
  perform public.approve_request('0e290000-0000-4000-8000-0000000000e1', (select q.approval_fingerprint from public.quote_requests q where q.id = '0e290000-0000-4000-8000-0000000000e1'));
  perform public.archive_request('0e290000-0000-4000-8000-0000000000e2');
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

do $$
declare n int;
begin
  -- a system transition carries no actor snapshot
  update public.quote_requests set status = 'received', escalation_reason = null where id = '0e290000-0000-4000-8000-0000000000e2';

  -- the reviewer's account is deleted (the FK nulls actor_id, as before)
  delete from auth.users where id = '1e290000-0000-4000-8000-000000000001';

  select count(*) into n from public.audit_log
   where request_id = '0e290000-0000-4000-8000-0000000000e1' and event = 'transition' and detail->>'to' = 'sending'
     and actor_id is null and actor_type = 'user'
     and actor_uid = '1e290000-0000-4000-8000-000000000001' and actor_email = 'approver29@test.local';
  if n <> 1 then raise exception 'R2 ACTOR FAIL: the approval lost who approved after the account was deleted (n=%)', n; end if;

  select count(*) into n from public.audit_log
   where request_id = '0e290000-0000-4000-8000-0000000000e2' and event = 'archived'
     and actor_uid = '1e290000-0000-4000-8000-000000000001' and actor_email = 'approver29@test.local';
  if n <> 1 then raise exception 'R2 ACTOR FAIL: the archive lost who archived (n=%)', n; end if;

  select count(*) into n from public.audit_log
   where request_id = '0e290000-0000-4000-8000-0000000000e2' and event = 'transition' and detail->>'to' = 'received'
     and actor_type = 'system' and actor_uid is null and actor_email is null;
  if n <> 1 then raise exception 'R2 ACTOR FAIL: a system transition carries an actor snapshot (n=%)', n; end if;

  -- the snapshot is immutable, even for the table owner
  begin
    update public.audit_log set actor_email = 'someone-else@test.local'
     where request_id = '0e290000-0000-4000-8000-0000000000e1' and actor_uid is not null;
    raise exception 'R2 ACTOR FAIL: an audit row''s actor snapshot was rewritten';
  exception when check_violation then null;
  end;
  begin
    update public.audit_log set detail = '{"to":"sent"}' where request_id = '0e290000-0000-4000-8000-0000000000e1';
    raise exception 'R2 ACTOR FAIL: an audit row''s detail was rewritten';
  exception when check_violation then null;
  end;
end $$;

rollback;

select 'review_r2_actor_snapshot PASS — attributed audit rows keep the actor''s id and email after account deletion; audit rows are immutable except the FK nulls' as result;
