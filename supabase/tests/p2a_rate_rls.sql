-- P2a B1 (migration 0036): the browser reads its own tenant's rate data, and nothing else.
-- Proves: a reviewer sees exactly their tenant's mappings, imports and snapshots (RLS through
-- auth_tenant_id()), never another tenant's; a signed-in user with no tenant sees none; anon has no
-- access at all; service_role (the worker) reads every tenant's snapshots (it scopes by tenant in
-- code / get_tariff_snapshots). Failures are collected and raised together. Rolls back.
begin;

create temp table rls_failures (msg text) on commit drop;
create temp table imp (k text primary key, id uuid) on commit drop;
grant insert, select on rls_failures, imp to anon, authenticated, service_role;

insert into public.tenants (id, name) values
  ('0e366000-0000-4000-8000-0000000000a1','P2a RLS Tenant A'),
  ('0e366000-0000-4000-8000-0000000000b1','P2a RLS Tenant B');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000','1e366000-0000-4000-8000-0000000000a1','authenticated','authenticated','rls36a@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000','1e366000-0000-4000-8000-0000000000b1','authenticated','authenticated','rls36b@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000','1e366000-0000-4000-8000-0000000000c1','authenticated','authenticated','rls36none@test.local', now(), now());
insert into public.profiles (user_id, tenant_id) values
  ('1e366000-0000-4000-8000-0000000000a1','0e366000-0000-4000-8000-0000000000a1'),
  ('1e366000-0000-4000-8000-0000000000b1','0e366000-0000-4000-8000-0000000000b1');

create function pg_temp.tariff(p_tenant uuid)
returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'id', 'T', 'tenant_id', p_tenant::text, 'version', 'v1', 'source', jsonb_build_object('kind', 'sheet', 'ref', 'proof'),
    'valid_from', '2026-12-01', 'valid_to', '2027-02-28', 'port_groups', '{}'::jsonb,
    'canonical_hash', encode(sha256(convert_to(p_tenant::text || 'T', 'UTF8')), 'hex'),
    'lines', jsonb_build_array(jsonb_build_object('id', 'T:v1', 'offer_id', 'o1', 'mode', 'AIR', 'carrier', 'Proof Air',
      'origin', jsonb_build_object('iata', 'AMS'), 'destination', jsonb_build_object('iata', 'JFK'), 'priority', 0,
      'price_kind', 'BUY', 'source_ref', 'proof!A1',
      'charges', jsonb_build_array(jsonb_build_object('id', 'AF', 'code', 'AF', 'description', 'Air freight',
        'category', 'FREIGHT', 'basis', 'PER_KG_CHARGEABLE', 'rate', '2.50', 'currency', 'EUR')))))
$$;

set local role service_role;
do $$
declare t uuid;
begin
  foreach t in array array['0e366000-0000-4000-8000-0000000000a1','0e366000-0000-4000-8000-0000000000b1']::uuid[] loop
    insert into imp values (t::text, public.create_rate_import(t, repeat('a', 64), 'q.xlsx', 'proof/air', 1, '{"mapping":"proof/air"}'::jsonb,
      'fp', '[]'::jsonb, '{"tables":[{"sheet":"Rates","table":1,"data_rows":1,"mapped":1,"skipped":0,"rejected":0,"lines":1,"skipped_by_reason":{},"rejected_by_code":{},"balanced":true}],"totals":{"mapped":1,"skipped":0,"rejected":0,"lines":1}}'::jsonb, jsonb_build_array(pg_temp.tariff(t)), '{}'::jsonb, 'proof'));
  end loop;
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e366000-0000-4000-8000-0000000000a1"}', true);
do $$ begin perform public.activate_rate_import((select id from imp where k = '0e366000-0000-4000-8000-0000000000a1'), null); end $$;
select set_config('request.jwt.claims', '{"sub":"1e366000-0000-4000-8000-0000000000b1"}', true);
do $$ begin perform public.activate_rate_import((select id from imp where k = '0e366000-0000-4000-8000-0000000000b1'), null); end $$;

-- ── 1. each reviewer sees exactly their own tenant's rows ──
create function pg_temp.visible() returns text language sql as $$
  select format('mappings %s, imports %s, snapshots %s',
    (select coalesce(string_agg(distinct tenant_id::text, ','), '-') from public.rate_mappings),
    (select coalesce(string_agg(distinct tenant_id::text, ','), '-') from public.rate_imports),
    (select coalesce(string_agg(distinct tenant_id::text, ','), '-') from public.tariff_snapshots))
$$;
do $$
declare v text := pg_temp.visible();
begin
  if v <> 'mappings 0e366000-0000-4000-8000-0000000000b1, imports 0e366000-0000-4000-8000-0000000000b1, snapshots 0e366000-0000-4000-8000-0000000000b1' then
    insert into rls_failures values (format('tenant B''s reviewer sees %s', v));
  end if;
end $$;
select set_config('request.jwt.claims', '{"sub":"1e366000-0000-4000-8000-0000000000a1"}', true);
do $$
declare v text := pg_temp.visible();
begin
  if v <> 'mappings 0e366000-0000-4000-8000-0000000000a1, imports 0e366000-0000-4000-8000-0000000000a1, snapshots 0e366000-0000-4000-8000-0000000000a1' then
    insert into rls_failures values (format('tenant A''s reviewer sees %s', v));
  end if;
end $$;
-- ── 2. a signed-in user with no tenant sees nothing ──
select set_config('request.jwt.claims', '{"sub":"1e366000-0000-4000-8000-0000000000c1"}', true);
do $$
declare v text := pg_temp.visible();
begin
  if v <> 'mappings -, imports -, snapshots -' then
    insert into rls_failures values (format('a user without a tenant sees %s', v));
  end if;
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

-- ── 3. anon has no access ──
set local role anon;
do $$
declare r text;
begin
  foreach r in array array['rate_mappings', 'rate_imports', 'tariff_snapshots'] loop
    begin
      execute format('select count(*) from public.%I', r);
      insert into rls_failures values (format('anon can read %s', r));
    exception when insufficient_privilege then null;
    end;
  end loop;
end $$;
reset role;

-- ── 4. the worker role reads both tenants' snapshots (scoped in code) ──
set local role service_role;
do $$
begin
  if (select count(distinct tenant_id) from public.tariff_snapshots
       where tenant_id in ('0e366000-0000-4000-8000-0000000000a1', '0e366000-0000-4000-8000-0000000000b1')) <> 2 then
    insert into rls_failures values ('service_role cannot read the snapshots it prices from');
  end if;
end $$;
reset role;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from rls_failures;
  if v_fail is not null then
    raise exception E'P2A RLS FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'PASS: rate mappings, imports and snapshots are readable by their own tenant''s reviewers only; anon has no access' as result;
