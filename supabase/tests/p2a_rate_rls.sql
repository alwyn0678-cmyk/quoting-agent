-- P2a B1 (migration 0036), narrowed by 0042: the browser has no direct read of the rate tables any more — their
-- jsonb holds buy amounts (a tariff's charges, a diff's sides, a mapping constant's rate). It reads rate data only
-- through the read RPCs (rate_import_list / rate_import_report / rate_snapshot_list, proof dash_rate_reads.sql).
-- Proves: a signed-in reviewer (of either tenant) and a user with no tenant cannot SELECT rate_mappings,
-- rate_imports or tariff_snapshots; anon has no access at all; the RLS read policies stay in place (inert without
-- the grant — they scope a reviewer to their tenant if a grant is ever re-added); service_role (the worker) reads
-- every tenant's snapshots (it scopes by tenant in code / get_tariff_snapshots). Failures are collected and raised
-- together. Rolls back.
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

-- ── 1–2. no signed-in user reads the tables directly: tenant B's and A's reviewers, and a user with no tenant ──
create function pg_temp.direct_reads(p_who text) returns void language plpgsql as $f$
declare r text;
begin
  foreach r in array array['rate_mappings', 'rate_imports', 'tariff_snapshots'] loop
    begin
      execute format('select count(*) from public.%I', r);
      insert into rls_failures values (format('%s can SELECT %s directly', p_who, r));
    exception when insufficient_privilege then null;
    end;
  end loop;
end $f$;
select pg_temp.direct_reads('tenant B''s reviewer');
select set_config('request.jwt.claims', '{"sub":"1e366000-0000-4000-8000-0000000000a1"}', true);
select pg_temp.direct_reads('tenant A''s reviewer');
select set_config('request.jwt.claims', '{"sub":"1e366000-0000-4000-8000-0000000000c1"}', true);
select pg_temp.direct_reads('a user without a tenant');
reset role;
select set_config('request.jwt.claims', '', true);
-- the tenant read policies are still in place (a defence if a grant is ever re-added)
do $$
begin
  if (select count(*) from pg_policies where schemaname = 'public'
        and policyname in ('rate_mappings_read', 'rate_imports_read', 'tariff_snapshots_read')
        and qual like '%auth_tenant_id()%') <> 3 then
    insert into rls_failures values ('a tenant read policy on the rate tables is missing');
  end if;
end $$;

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

select 'PASS: no browser role reads rate mappings, imports or snapshots directly (0042); the worker reads every snapshot' as result;
