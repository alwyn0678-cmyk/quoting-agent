-- P2a B1 (migration 0036): reject_rate_import — a reviewer's refusal of an import, recorded.
-- Proves: service_role cannot reject; a reviewer of another tenant cannot; a rejection needs a reason;
-- a ready or blocked import is rejected with the reviewer and the reason recorded and ONE audit row; a
-- second rejection is idempotent; a rejected import cannot be activated; an activated import cannot be
-- rejected. Failures are collected and raised together. Rolls back.
begin;

create temp table rej_failures (msg text) on commit drop;
create temp table imp (k text primary key, id uuid) on commit drop;
grant insert, select on rej_failures, imp to authenticated, service_role;

insert into public.tenants (id, name) values
  ('0e363000-0000-4000-8000-0000000000a1','P2a Reject Tenant A'),
  ('0e363000-0000-4000-8000-0000000000b1','P2a Reject Tenant B');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000','1e363000-0000-4000-8000-0000000000a1','authenticated','authenticated','rej36a@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000','1e363000-0000-4000-8000-0000000000b1','authenticated','authenticated','rej36b@test.local', now(), now());
insert into public.profiles (user_id, tenant_id) values
  ('1e363000-0000-4000-8000-0000000000a1','0e363000-0000-4000-8000-0000000000a1'),
  ('1e363000-0000-4000-8000-0000000000b1','0e363000-0000-4000-8000-0000000000b1');

create function pg_temp.tariff(p_tenant uuid, p_id text)
returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'id', p_id, 'tenant_id', p_tenant::text, 'version', 'v1', 'source', jsonb_build_object('kind', 'sheet', 'ref', 'proof'),
    'valid_from', '2026-12-01', 'valid_to', '2027-02-28', 'port_groups', '{}'::jsonb,
    'canonical_hash', encode(sha256(convert_to(p_tenant::text || p_id, 'UTF8')), 'hex'),
    'lines', jsonb_build_array(jsonb_build_object('id', p_id || ':l1', 'offer_id', 'o1', 'mode', 'AIR', 'carrier', 'Proof Air',
      'origin', jsonb_build_object('iata', 'AMS'), 'destination', jsonb_build_object('iata', 'JFK'), 'priority', 0,
      'price_kind', 'BUY', 'source_ref', 'proof!A1',
      'charges', jsonb_build_array(jsonb_build_object('id', 'AF', 'code', 'AF', 'description', 'Air freight',
        'category', 'FREIGHT', 'basis', 'PER_KG_CHARGEABLE', 'rate', '2.50', 'currency', 'EUR')))))
$$;
create function pg_temp.new_import(p_tenant uuid, p_id text, p_issues jsonb, p_sha text)
returns uuid language sql as $$
  select public.create_rate_import(p_tenant, p_sha, 'proof.xlsx', 'proof/air', 1, '{"mapping":"proof/air","version":1}'::jsonb,
    'fp-proof', p_issues, '{"tables":[{"sheet":"Rates","table":1,"data_rows":1,"mapped":1,"skipped":0,"rejected":0,"lines":1,"skipped_by_reason":{},"rejected_by_code":{},"balanced":true}],"totals":{"mapped":1,"skipped":0,"rejected":0,"lines":1}}'::jsonb,
    jsonb_build_array(pg_temp.tariff(p_tenant, p_id)), '{"added":[]}'::jsonb, 'proof')
$$;

set local role service_role;
do $$
declare a uuid := '0e363000-0000-4000-8000-0000000000a1';
begin
  insert into imp values ('ready', pg_temp.new_import(a, 'r1', '[]', repeat('a', 64)));
  insert into imp values ('blocked', pg_temp.new_import(a, 'r2', '[{"code":"INGEST_UNKNOWN_PLACE","severity":"block"}]', repeat('b', 64)));
  insert into imp values ('to_activate', pg_temp.new_import(a, 'r3', '[]', repeat('c', 64)));
  begin
    perform public.reject_rate_import((select id from imp where k = 'ready'), 'wrong carrier');
    insert into rej_failures values ('service_role rejected an import');
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e363000-0000-4000-8000-0000000000b1"}', true);
do $$
begin
  perform public.reject_rate_import((select id from imp where k = 'ready'), 'not mine');
  insert into rej_failures values ('a reviewer of another tenant rejected the import');
exception when check_violation then null;
end $$;

select set_config('request.jwt.claims', '{"sub":"1e363000-0000-4000-8000-0000000000a1"}', true);
do $$
declare v uuid;
begin
  begin
    perform public.reject_rate_import((select id from imp where k = 'ready'), '   ');
    insert into rej_failures values ('a rejection without a reason was accepted');
  exception when check_violation then null;
  end;
  v := public.reject_rate_import((select id from imp where k = 'ready'), 'wrong carrier on row 7');
  if v is distinct from (select id from imp where k = 'ready') then
    insert into rej_failures values ('reject_rate_import did not return the import id');
  end if;
  -- idempotent
  if public.reject_rate_import((select id from imp where k = 'ready'), 'again') is distinct from v then
    insert into rej_failures values ('a second rejection did not return the same import');
  end if;
  perform public.reject_rate_import((select id from imp where k = 'blocked'), 'unknown port in B7');
  begin
    perform public.activate_rate_import((select id from imp where k = 'ready'), null);
    insert into rej_failures values ('a rejected import was activated');
  exception when check_violation then null;
  end;
  perform public.activate_rate_import((select id from imp where k = 'to_activate'), null);
  begin
    perform public.reject_rate_import((select id from imp where k = 'to_activate'), 'too late');
    insert into rej_failures values ('an activated import was rejected');
  exception when check_violation then null;
  end;
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

do $$
declare v_imp public.rate_imports; v_n int;
begin
  select * into v_imp from public.rate_imports where id = (select id from imp where k = 'ready');
  if v_imp.status <> 'rejected' or v_imp.rejected_by is distinct from '1e363000-0000-4000-8000-0000000000a1'
     or v_imp.rejected_by_email is distinct from 'rej36a@test.local' or v_imp.rejected_at is null
     or v_imp.rejection_reason is distinct from 'wrong carrier on row 7' then
    insert into rej_failures values (format('the rejection is not recorded (status %s, by %s, reason %L)', v_imp.status, v_imp.rejected_by, v_imp.rejection_reason));
  end if;
  if (select status from public.rate_imports where id = (select id from imp where k = 'blocked')) <> 'rejected' then
    insert into rej_failures values ('a blocked import could not be rejected');
  end if;
  if (select status from public.rate_imports where id = (select id from imp where k = 'to_activate')) <> 'activated' then
    insert into rej_failures values ('the activated import changed status');
  end if;
  select count(*) into v_n from public.audit_log
   where event = 'rate_import_rejected' and detail ->> 'import_id' = v_imp.id::text
     and actor_type = 'user' and actor_uid = '1e363000-0000-4000-8000-0000000000a1' and detail ->> 'reason' = 'wrong carrier on row 7';
  if v_n <> 1 then insert into rej_failures values (format('%s audit rows for the rejection (expected exactly 1)', v_n)); end if;
  if exists (select 1 from public.tariff_snapshots where import_id = v_imp.id) then
    insert into rej_failures values ('a rejected import has snapshots');
  end if;
end $$;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from rej_failures;
  if v_fail is not null then
    raise exception E'P2A REJECT FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'PASS: only an authenticated same-tenant reviewer rejects a not-yet-activated import, with a reason, idempotently and audited' as result;
