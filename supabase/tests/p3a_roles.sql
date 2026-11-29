-- P3a-1 (migration 0040): roles — owner | reviewer | viewer on profiles, and the reviewer's acts gated by them.
-- Proves: a profile created without a role is a reviewer (every existing profile became one); a role outside the
-- enum is refused; auth_role() is the caller's own role (null without a session); a viewer cannot approve a reply,
-- activate or reject an import, re-run, archive or restore a request — each refused with the named QA403, nothing
-- written — yet still reads its tenant's requests and imports; a member of another tenant (a reviewer there) is
-- refused all six on this tenant's rows; a reviewer of the tenant does all six; an owner does too (owner ⊇ reviewer);
-- every role change is one audit row (the session's user or the system, the profile, from → to), and only a change is.
-- Failures are collected and raised together. Rolls back.
begin;

create temp table role_failures (msg text) on commit drop;
create temp table imp (k text primary key, id uuid) on commit drop;
grant insert, select on role_failures, imp to authenticated, service_role;

insert into public.tenants (id, name) values
  ('0e401000-0000-4000-8000-0000000000a1','P3a Roles Tenant'),
  ('0e401000-0000-4000-8000-0000000000b1','P3a Roles Other Tenant');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000','1e401000-0000-4000-8000-0000000000a1','authenticated','authenticated','role-owner@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000','1e401000-0000-4000-8000-0000000000a2','authenticated','authenticated','role-reviewer@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000','1e401000-0000-4000-8000-0000000000a3','authenticated','authenticated','role-viewer@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000','1e401000-0000-4000-8000-0000000000a4','authenticated','authenticated','role-default@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000','1e401000-0000-4000-8000-0000000000b1','authenticated','authenticated','role-other@test.local', now(), now());
insert into public.profiles (user_id, tenant_id, role) values
  ('1e401000-0000-4000-8000-0000000000a1','0e401000-0000-4000-8000-0000000000a1','owner'),
  ('1e401000-0000-4000-8000-0000000000a2','0e401000-0000-4000-8000-0000000000a1','reviewer'),
  ('1e401000-0000-4000-8000-0000000000a3','0e401000-0000-4000-8000-0000000000a1','viewer'),
  ('1e401000-0000-4000-8000-0000000000b1','0e401000-0000-4000-8000-0000000000b1','reviewer');
-- the way every profile was created before 0040: no role named
insert into public.profiles (user_id, tenant_id) values ('1e401000-0000-4000-8000-0000000000a4','0e401000-0000-4000-8000-0000000000a1');

-- ── 1. the column ──
do $$
begin
  if (select role from public.profiles where user_id = '1e401000-0000-4000-8000-0000000000a4') is distinct from 'reviewer' then
    insert into role_failures values ('a profile created without a role is not a reviewer');
  end if;
  begin
    update public.profiles set role = 'admin' where user_id = '1e401000-0000-4000-8000-0000000000a4';
    insert into role_failures values ('a role outside owner | reviewer | viewer was stored');
  exception when invalid_text_representation then null;
  end;
  if (select array_agg(e.enumlabel::text order by e.enumsortorder) from pg_enum e where e.enumtypid = 'public.tenant_role'::regtype)
     is distinct from array['owner', 'reviewer', 'viewer'] then
    insert into role_failures values ('tenant_role is not exactly owner, reviewer, viewer');
  end if;
  if public.auth_role() is not null then
    insert into role_failures values ('auth_role() names a role without a session');
  end if;
end $$;

-- two approvable requests (a valid recipient, a draft, a readable quote: 0022, 0031)
insert into public.quote_requests (id, tenant_id, source, from_email, status) values
  ('0c401000-0000-4000-8000-0000000000a1','0e401000-0000-4000-8000-0000000000a1','sample','buyer-1@example.com','awaiting_review'),
  ('0c401000-0000-4000-8000-0000000000a2','0e401000-0000-4000-8000-0000000000a1','sample','buyer-2@example.com','awaiting_review');
insert into public.drafts (request_id, tenant_id, subject, body) values
  ('0c401000-0000-4000-8000-0000000000a1','0e401000-0000-4000-8000-0000000000a1','Re','draft 1'),
  ('0c401000-0000-4000-8000-0000000000a2','0e401000-0000-4000-8000-0000000000a1','Re','draft 2');
insert into public.quotes (request_id, tenant_id, rate_card_version, container_type, container_qty, all_in_total, breakdown_snapshot, validity_through) values
  ('0c401000-0000-4000-8000-0000000000a1','0e401000-0000-4000-8000-0000000000a1','t','40HC',1,100,'{}'::jsonb,'2026-12-31'),
  ('0c401000-0000-4000-8000-0000000000a2','0e401000-0000-4000-8000-0000000000a1','t','40HC',1,100,'{}'::jsonb,'2026-12-31');
-- a3, a6: escalated / error (re-runnable); a4: escalated, not archived (archivable); a5: archived (restorable)
insert into public.quote_requests (id, tenant_id, source, from_email, status, archived_at) values
  ('0c401000-0000-4000-8000-0000000000a3','0e401000-0000-4000-8000-0000000000a1','sample','buyer-3@example.com','escalated', null),
  ('0c401000-0000-4000-8000-0000000000a4','0e401000-0000-4000-8000-0000000000a1','sample','buyer-4@example.com','escalated', null),
  ('0c401000-0000-4000-8000-0000000000a5','0e401000-0000-4000-8000-0000000000a1','sample','buyer-5@example.com','escalated', now()),
  ('0c401000-0000-4000-8000-0000000000a6','0e401000-0000-4000-8000-0000000000a1','sample','buyer-6@example.com','error', null);

-- three ready imports, each its own supplier sheet (a mapping id), so no activation supersedes another
create function pg_temp.new_import(p_id text, p_sha text)
returns uuid language sql as $$
  select public.create_rate_import('0e401000-0000-4000-8000-0000000000a1', p_sha, 'proof.xlsx', 'proof/' || p_id, 1,
    jsonb_build_object('mapping', 'proof/' || p_id, 'version', 1), 'fp-proof', '[]'::jsonb,
    '{"tables":[{"sheet":"Rates","table":1,"data_rows":1,"mapped":1,"skipped":0,"rejected":0,"lines":1,"skipped_by_reason":{},"rejected_by_code":{},"balanced":true}],"totals":{"mapped":1,"skipped":0,"rejected":0,"lines":1}}'::jsonb,
    jsonb_build_array(jsonb_build_object(
      'id', p_id, 'tenant_id', '0e401000-0000-4000-8000-0000000000a1', 'version', 'v1', 'source', jsonb_build_object('kind', 'sheet', 'ref', 'proof'),
      'valid_from', '2026-12-01', 'valid_to', '2027-02-28', 'port_groups', '{}'::jsonb,
      'canonical_hash', encode(sha256(convert_to(p_id, 'UTF8')), 'hex'),
      'lines', jsonb_build_array(jsonb_build_object('id', p_id || ':l1', 'offer_id', 'o1', 'mode', 'AIR', 'carrier', 'Proof Air',
        'origin', jsonb_build_object('iata', 'AMS'), 'destination', jsonb_build_object('iata', 'JFK'), 'priority', 0,
        'price_kind', 'BUY', 'source_ref', 'proof!A1',
        'charges', jsonb_build_array(jsonb_build_object('id', 'AF', 'code', 'AF', 'description', 'Air freight',
          'category', 'FREIGHT', 'basis', 'PER_KG_CHARGEABLE', 'rate', '2.50', 'currency', 'EUR')))))),
    '{"added":[]}'::jsonb, 'proof')
$$;
set local role service_role;
do $$
begin
  insert into imp values ('a', pg_temp.new_import('role-a', repeat('a', 64)));
  insert into imp values ('b', pg_temp.new_import('role-b', repeat('b', 64)));
  insert into imp values ('c', pg_temp.new_import('role-c', repeat('c', 64)));
  insert into imp values ('d', pg_temp.new_import('role-d', repeat('d', 64)));
end $$;
reset role;

-- ── 2. the viewer reads but cannot act: QA403, nothing written ──
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e401000-0000-4000-8000-0000000000a3"}', true);
do $$
declare v_fp text := (select q.approval_fingerprint from public.quote_requests q where q.id = '0c401000-0000-4000-8000-0000000000a1');
begin
  if public.auth_role() is distinct from 'viewer' then
    insert into role_failures values (format('auth_role() for the viewer is %s', public.auth_role()));
  end if;
  if v_fp is null or (select count(*) from public.quote_requests) <> 6 or jsonb_array_length(public.rate_import_list()) <> 4 then  -- imports through the read RPC (0042)
    insert into role_failures values ('the viewer does not read its tenant''s requests and imports');
  end if;
  begin
    perform public.approve_request('0c401000-0000-4000-8000-0000000000a1', v_fp);
    insert into role_failures values ('a viewer approved a reply');
  exception when sqlstate 'QA403' then
    if sqlerrm <> 'approve_request: the viewer role cannot approve a reply — approving needs the reviewer or owner role' then
      insert into role_failures values (format('the approve refusal reads %L', sqlerrm));
    end if;
  end;
  begin
    perform public.activate_rate_import((select id from imp where k = 'a'), null);
    insert into role_failures values ('a viewer activated an import');
  exception when sqlstate 'QA403' then
    if sqlerrm <> 'activate_rate_import: the viewer role cannot activate an import — activating needs the reviewer or owner role' then
      insert into role_failures values (format('the activate refusal reads %L', sqlerrm));
    end if;
  end;
  begin
    perform public.reject_rate_import((select id from imp where k = 'b'), 'not for us');
    insert into role_failures values ('a viewer rejected an import');
  exception when sqlstate 'QA403' then
    if sqlerrm <> 'reject_rate_import: the viewer role cannot reject an import — rejecting needs the reviewer or owner role' then
      insert into role_failures values (format('the reject refusal reads %L', sqlerrm));
    end if;
  end;
  begin
    perform public.requeue_request('0c401000-0000-4000-8000-0000000000a3');
    insert into role_failures values ('a viewer re-ran a request');
  exception when sqlstate 'QA403' then
    if sqlerrm <> 'requeue_request: the viewer role cannot re-run a request — re-running needs the reviewer or owner role' then
      insert into role_failures values (format('the requeue refusal reads %L', sqlerrm));
    end if;
  end;
  begin
    perform public.archive_request('0c401000-0000-4000-8000-0000000000a4');
    insert into role_failures values ('a viewer archived a request');
  exception when sqlstate 'QA403' then
    if sqlerrm <> 'archive_request: the viewer role cannot archive a request — archiving needs the reviewer or owner role' then
      insert into role_failures values (format('the archive refusal reads %L', sqlerrm));
    end if;
  end;
  begin
    perform public.unarchive_request('0c401000-0000-4000-8000-0000000000a5');
    insert into role_failures values ('a viewer restored an archived request');
  exception when sqlstate 'QA403' then
    if sqlerrm <> 'unarchive_request: the viewer role cannot restore a request — restoring needs the reviewer or owner role' then
      insert into role_failures values (format('the unarchive refusal reads %L', sqlerrm));
    end if;
  end;
end $$;

-- ── 2b. a member of another tenant (a reviewer there) is refused all six on this tenant's rows ──
select set_config('request.jwt.claims', '{"sub":"1e401000-0000-4000-8000-0000000000b1"}', true);
do $$
declare c record;
begin
  if (select count(*) from public.quote_requests) <> 0 or jsonb_array_length(public.rate_import_list()) <> 0 then
    insert into role_failures values ('the other tenant''s reviewer reads this tenant''s requests or imports');
  end if;
  for c in select * from (values
    ('approve',   $q$select public.approve_request('0c401000-0000-4000-8000-0000000000a1', 'any-fingerprint')$q$),
    ('activate',  format('select public.activate_rate_import(%L, null)', (select id from imp where k = 'a'))),
    ('reject',    format('select public.reject_rate_import(%L, %L)', (select id from imp where k = 'b'), 'not ours')),
    ('requeue',   $q$select public.requeue_request('0c401000-0000-4000-8000-0000000000a3')$q$),
    ('archive',   $q$select public.archive_request('0c401000-0000-4000-8000-0000000000a4')$q$),
    ('unarchive', $q$select public.unarchive_request('0c401000-0000-4000-8000-0000000000a5')$q$)
  ) as t(act, stmt) loop
    begin
      execute c.stmt;
      insert into role_failures values (format('another tenant''s reviewer could %s on this tenant''s row', c.act));
    exception when check_violation then null;
    end;
  end loop;
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

do $$
begin
  if (select status from public.quote_requests where id = '0c401000-0000-4000-8000-0000000000a1') <> 'awaiting_review' then
    insert into role_failures values ('the viewer''s refused approval moved the request');
  end if;
  if (select array_agg((status, archived_at is not null)::text order by id) from public.quote_requests
       where id in ('0c401000-0000-4000-8000-0000000000a3', '0c401000-0000-4000-8000-0000000000a4', '0c401000-0000-4000-8000-0000000000a5', '0c401000-0000-4000-8000-0000000000a6'))
     <> array['(escalated,f)', '(escalated,f)', '(escalated,t)', '(error,f)'] then
    insert into role_failures values ('a refused re-run, archive or restore changed a request');
  end if;
  if (select array_agg(status order by k) from public.rate_imports i join imp on imp.id = i.id) <> array['ready', 'ready', 'ready', 'ready'] then
    insert into role_failures values ('the viewer''s refused activation or rejection changed an import');
  end if;
  if exists (select 1 from public.tariff_snapshots where tenant_id = '0e401000-0000-4000-8000-0000000000a1') then
    insert into role_failures values ('the viewer''s refused activation wrote a snapshot');
  end if;
  if exists (select 1 from public.audit_log where tenant_id = '0e401000-0000-4000-8000-0000000000a1'
              and (event in ('rate_import_activated', 'rate_import_rejected') or (event = 'transition' and actor_type = 'user'))) then
    insert into role_failures values ('the viewer''s refused acts wrote audit rows');
  end if;
end $$;

-- ── 3. the reviewer acts; so does the owner ──
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e401000-0000-4000-8000-0000000000a2"}', true);
do $$
begin
  if public.auth_role() is distinct from 'reviewer' then
    insert into role_failures values (format('auth_role() for the reviewer is %s', public.auth_role()));
  end if;
  perform public.approve_request('0c401000-0000-4000-8000-0000000000a1',
    (select q.approval_fingerprint from public.quote_requests q where q.id = '0c401000-0000-4000-8000-0000000000a1'));
  perform public.activate_rate_import((select id from imp where k = 'a'), null);
  perform public.reject_rate_import((select id from imp where k = 'b'), 'wrong carrier sheet');
  perform public.requeue_request('0c401000-0000-4000-8000-0000000000a3');
  perform public.archive_request('0c401000-0000-4000-8000-0000000000a4');
end $$;
select set_config('request.jwt.claims', '{"sub":"1e401000-0000-4000-8000-0000000000a1"}', true);
do $$
begin
  if public.auth_role() is distinct from 'owner' then
    insert into role_failures values (format('auth_role() for the owner is %s', public.auth_role()));
  end if;
  perform public.approve_request('0c401000-0000-4000-8000-0000000000a2',
    (select q.approval_fingerprint from public.quote_requests q where q.id = '0c401000-0000-4000-8000-0000000000a2'));
  perform public.activate_rate_import((select id from imp where k = 'c'), null);
  perform public.reject_rate_import((select id from imp where k = 'd'), 'superseded by the supplier');
  perform public.unarchive_request('0c401000-0000-4000-8000-0000000000a5');
  perform public.requeue_request('0c401000-0000-4000-8000-0000000000a6');
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

do $$
begin
  if (select array_agg((status, archived_at is not null)::text order by id) from public.quote_requests
       where id in ('0c401000-0000-4000-8000-0000000000a3', '0c401000-0000-4000-8000-0000000000a4', '0c401000-0000-4000-8000-0000000000a5', '0c401000-0000-4000-8000-0000000000a6'))
     <> array['(received,f)', '(escalated,t)', '(escalated,f)', '(received,f)'] then
    insert into role_failures values ('the reviewer''s and the owner''s re-runs, archive and restore did not land');
  end if;
  if (select array_agg(status order by id) from public.quote_requests
       where id in ('0c401000-0000-4000-8000-0000000000a1', '0c401000-0000-4000-8000-0000000000a2'))
     <> array['sending', 'sending'] then
    insert into role_failures values ('the reviewer''s and the owner''s approvals did not claim both requests for send');
  end if;
  if (select array_agg(i.status order by imp.k) from public.rate_imports i join imp on imp.id = i.id) <> array['activated', 'rejected', 'activated', 'rejected'] then
    insert into role_failures values (format('the reviewer''s and the owner''s acts on the imports did not land: %s',
      (select array_agg(i.status order by imp.k) from public.rate_imports i join imp on imp.id = i.id)));
  end if;
  if (select array_agg(i.activated_by order by imp.k) filter (where i.status = 'activated') from public.rate_imports i join imp on imp.id = i.id)
     <> array['1e401000-0000-4000-8000-0000000000a2', '1e401000-0000-4000-8000-0000000000a1']::uuid[] then
    insert into role_failures values ('the activations do not name the reviewer and the owner');
  end if;
end $$;

-- ── 4. a role change is audited: who (the session's user, else the system), whose, from what to what ──
update public.profiles set role = 'viewer' where user_id = '1e401000-0000-4000-8000-0000000000a4';   -- owner-run SQL, no session
select set_config('request.jwt.claims', '{"sub":"1e401000-0000-4000-8000-0000000000a1"}', true);
update public.profiles set role = 'owner' where user_id = '1e401000-0000-4000-8000-0000000000a4';    -- with the owner's session
update public.profiles set role = 'owner' where user_id = '1e401000-0000-4000-8000-0000000000a4';    -- no change: no row
update public.profiles set tenant_id = tenant_id where user_id = '1e401000-0000-4000-8000-0000000000a4'; -- not the role: no row
select set_config('request.jwt.claims', '', true);
do $$
declare v jsonb;
begin
  select jsonb_agg(jsonb_build_object('type', a.actor_type, 'uid', a.actor_uid, 'email', a.actor_email, 'detail', a.detail) order by a.seq) into v
    from public.audit_log a where a.tenant_id = '0e401000-0000-4000-8000-0000000000a1' and a.event = 'profile_role_changed';
  if v is distinct from jsonb_build_array(
       jsonb_build_object('type', 'system', 'uid', null, 'email', null,
         'detail', jsonb_build_object('user_id', '1e401000-0000-4000-8000-0000000000a4', 'from', 'reviewer', 'to', 'viewer')),
       jsonb_build_object('type', 'user', 'uid', '1e401000-0000-4000-8000-0000000000a1', 'email', 'role-owner@test.local',
         'detail', jsonb_build_object('user_id', '1e401000-0000-4000-8000-0000000000a4', 'from', 'viewer', 'to', 'owner'))) then
    insert into role_failures values (format('the role changes are not audited as expected: %s', v));
  end if;
end $$;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from role_failures;
  if v_fail is not null then
    raise exception E'P3A ROLES FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'PASS: profiles carry owner | reviewer | viewer (default reviewer); a viewer reads but cannot approve, activate, reject, re-run, archive or restore (QA403); another tenant cannot either; a reviewer and an owner can' as result;
