-- P1a close-out C1 (migration 0024): only a reviewer's approval can start a send. Proves:
--   1. positive (AC-6 flow) — an authenticated reviewer's approve_request moves the request to
--      'sending', the audit row for that transition is actor_type='user', and claim_for_send claims it.
--   2. service_role cannot start a send itself: UPDATE ... status='sending' is refused (also right
--      after a reviewer's approve in the same transaction — the one-shot setting does not leak), and
--      no row can be INSERTed already 'sending' or 'sent'.
--   3. claim_for_send only claims a 'sending' row whose LATEST transition is a user's move into
--      'sending'. Simulated gate bypasses (a direct-SQL caller setting the one-shot setting itself)
--      leave a system-attributed transition, and those rows are never claimed — including a row whose
--      earlier human approval was undone by finalize_send(false) (an old approval is not reusable).
--   4. the approved draft is frozen once the request is 'sending' or 'sent': no UPDATE of subject,
--      body or edited_body, no DELETE (+ re-insert); the recipient (quote_requests.from_email) is
--      frozen too. finalize_send still stamps sent_at/status.
-- Failures are collected and raised together. Runs in a transaction that ROLLS BACK.
begin;

insert into public.tenants (id, name) values ('0e240000-0000-4000-8000-000000000001','Send Gate Tenant');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000','1e240000-0000-4000-8000-000000000001','authenticated','authenticated','sendgate24@test.local', now(), now());
insert into public.profiles (user_id, tenant_id) values
  ('1e240000-0000-4000-8000-000000000001','0e240000-0000-4000-8000-000000000001');

-- a1: approved by the reviewer (the legitimate send)        a2: never approved
-- a3: forced into 'sending' by a bypass, never approved      a4: approved, returned by finalize_send(false), then forced
insert into public.quote_requests (id, tenant_id, source, from_email, status) values
  ('0e240000-0000-4000-8000-0000000000a1','0e240000-0000-4000-8000-000000000001','sample','customer@example.com','awaiting_review'),
  ('0e240000-0000-4000-8000-0000000000a2','0e240000-0000-4000-8000-000000000001','sample','customer@example.com','awaiting_review'),
  ('0e240000-0000-4000-8000-0000000000a3','0e240000-0000-4000-8000-000000000001','sample','customer@example.com','awaiting_review'),
  ('0e240000-0000-4000-8000-0000000000a4','0e240000-0000-4000-8000-000000000001','sample','customer@example.com','awaiting_review');
insert into public.drafts (request_id, tenant_id, subject, body) values
  ('0e240000-0000-4000-8000-0000000000a1','0e240000-0000-4000-8000-000000000001','Re','approved draft a1'),
  ('0e240000-0000-4000-8000-0000000000a2','0e240000-0000-4000-8000-000000000001','Re','draft a2'),
  ('0e240000-0000-4000-8000-0000000000a3','0e240000-0000-4000-8000-000000000001','Re','draft a3'),
  ('0e240000-0000-4000-8000-0000000000a4','0e240000-0000-4000-8000-000000000001','Re','draft a4');
insert into public.quotes (request_id, tenant_id, rate_card_version, container_type, container_qty, all_in_total, breakdown_snapshot, validity_through)
  select id, tenant_id, 't', '40HC', 1, 100, '{}'::jsonb, '2026-12-31'
    from public.quote_requests where tenant_id = '0e240000-0000-4000-8000-000000000001';

create temp table gate_failures (msg text) on commit drop;
grant insert, select on gate_failures to authenticated, service_role;

-- ── 1. the reviewer approves a1 and a4 ──
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e240000-0000-4000-8000-000000000001"}', true);
do $$
begin
  perform public.approve_request('0e240000-0000-4000-8000-0000000000a1', (select q.approval_fingerprint from public.quote_requests q where q.id = '0e240000-0000-4000-8000-0000000000a1'));
  perform public.approve_request('0e240000-0000-4000-8000-0000000000a4', (select q.approval_fingerprint from public.quote_requests q where q.id = '0e240000-0000-4000-8000-0000000000a4'));
end $$;
reset role;
select set_config('request.jwt.claims', '', true);  -- everything below is a system (non-user) caller

do $$
declare n int;
begin
  select count(*) into n from public.quote_requests where id = '0e240000-0000-4000-8000-0000000000a1' and status = 'sending';
  if n <> 1 then insert into gate_failures values ('reviewer approve did not move a1 to sending'); end if;
  select count(*) into n from public.audit_log
   where request_id = '0e240000-0000-4000-8000-0000000000a1' and event = 'transition'
     and detail->>'to' = 'sending' and actor_type = 'user'
     and actor_id = '1e240000-0000-4000-8000-000000000001';
  if n <> 1 then insert into gate_failures values ('approve transition into sending is not attributed to the reviewer (actor_type=user)'); end if;

  -- simulated bypass: a caller with direct SQL sets the one-shot setting itself (system actor)
  perform public.finalize_send('0e240000-0000-4000-8000-0000000000a4','0e240000-0000-4000-8000-000000000001', false);
  perform set_config('quoteagent.allow_sending', 'on', true);
  update public.quote_requests set status = 'sending'
   where id in ('0e240000-0000-4000-8000-0000000000a3','0e240000-0000-4000-8000-0000000000a4');
  perform set_config('quoteagent.allow_sending', 'off', true);
end $$;

-- ── 2–4. the worker role ──
-- 0027 revoked DELETE on drafts from service_role; grant it back for this transaction only so the
-- freeze trigger's DELETE branch stays proven on its own (defense in depth behind the revoke).
grant delete on public.drafts to service_role;
set local role service_role;
do $$
declare v_ids uuid[]; v_body text; n int;
begin
  -- 2. service_role cannot move a request into 'sending' (a reviewer approved in this same transaction)
  begin
    update public.quote_requests set status = 'sending' where id = '0e240000-0000-4000-8000-0000000000a2';
    insert into gate_failures values ('service_role UPDATEd a request to sending without a reviewer');
  exception when check_violation then null;
  end;
  begin
    insert into public.quote_requests (tenant_id, source, from_email, status) values
      ('0e240000-0000-4000-8000-000000000001','sample','attacker@example.com','sending');
    insert into gate_failures values ('service_role INSERTed a row born sending');
  exception when check_violation then null;
  end;
  begin
    insert into public.quote_requests (tenant_id, source, from_email, status) values
      ('0e240000-0000-4000-8000-000000000001','sample','attacker@example.com','sent');
    insert into gate_failures values ('service_role INSERTed a row born sent');
  exception when check_violation then null;
  end;

  -- 3. only the reviewer-approved a1 is claimable
  select array_agg(c.request_id order by c.request_id), max(c.body) into v_ids, v_body
    from public.claim_for_send('0e240000-0000-4000-8000-000000000001') c;
  if v_ids is distinct from array['0e240000-0000-4000-8000-0000000000a1']::uuid[] then
    insert into gate_failures values (format('claim_for_send claimed %s (expected only the reviewer-approved a1)', v_ids));
  end if;
  if v_body is distinct from 'approved draft a1' then
    insert into gate_failures values (format('claim_for_send returned body %L (expected the approved draft)', v_body));
  end if;

  -- 4. the approved draft and recipient are frozen while 'sending' ...
  begin
    update public.drafts set body = 'tampered' where request_id = '0e240000-0000-4000-8000-0000000000a1';
    insert into gate_failures values ('drafts.body of a sending request was UPDATEd');
  exception when check_violation then null;
  end;
  begin
    update public.drafts set edited_body = 'tampered' where request_id = '0e240000-0000-4000-8000-0000000000a1';
    insert into gate_failures values ('drafts.edited_body of a sending request was UPDATEd');
  exception when check_violation then null;
  end;
  begin
    update public.drafts set subject = 'tampered' where request_id = '0e240000-0000-4000-8000-0000000000a1';
    insert into gate_failures values ('drafts.subject of a sending request was UPDATEd');
  exception when check_violation then null;
  end;
  begin
    delete from public.drafts where request_id = '0e240000-0000-4000-8000-0000000000a1';
    insert into gate_failures values ('the draft of a sending request was DELETEd (delete + re-insert would replace it)');
  exception when check_violation then null;
  end;
  begin
    update public.quote_requests set from_email = 'attacker@example.com' where id = '0e240000-0000-4000-8000-0000000000a1';
    insert into gate_failures values ('the recipient (from_email) of a sending request was UPDATEd');
  exception when check_violation then null;
  end;

  -- ... finalize_send still completes the send (stamps drafts.sent_at/status) ...
  perform public.finalize_send('0e240000-0000-4000-8000-0000000000a1','0e240000-0000-4000-8000-000000000001', true);
  select count(*) into n from public.quote_requests q join public.drafts d on d.request_id = q.id
   where q.id = '0e240000-0000-4000-8000-0000000000a1' and q.status = 'sent' and d.sent_at is not null;
  if n <> 1 then insert into gate_failures values ('finalize_send did not reach sent + drafts.sent_at'); end if;

  -- ... and stay frozen once 'sent'
  begin
    update public.drafts set body = 'tampered' where request_id = '0e240000-0000-4000-8000-0000000000a1';
    insert into gate_failures values ('drafts.body of a sent request was UPDATEd');
  exception when check_violation then null;
  end;
  begin
    update public.drafts set edited_body = 'tampered' where request_id = '0e240000-0000-4000-8000-0000000000a1';
    insert into gate_failures values ('drafts.edited_body of a sent request was UPDATEd');
  exception when check_violation then null;
  end;
end $$;
reset role;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from gate_failures;
  if v_fail is not null then
    raise exception E'SEND-GATE FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'closeout_send_gate PASS — only a reviewer approval reaches sending; service_role cannot update/insert into sending or sent; claim_for_send requires a user-attributed latest transition into sending; approved drafts and recipient are frozen' as result;
