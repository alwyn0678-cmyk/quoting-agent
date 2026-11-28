-- P2a C3 (migration 0037): the dashboard's read path over rate_imports.
-- Proves: import_blocking_count counts every issue whose severity is not exactly 'warn' and
-- import_warning_count the 'warn' ones; import_tariff_heads returns, per candidate tariff in import order,
-- its id, version, valid_from, valid_to (null under INGEST_UFN), distinct line modes (sorted) and line
-- count — without the rate lines; a reviewer reads them only on their own tenant's imports (RLS on
-- rate_imports — another tenant's import yields no row); anon cannot execute them. Failures are
-- collected and raised together. Rolls back.
begin;

create temp table read_failures (msg text) on commit drop;
create temp table imp (k text primary key, id uuid) on commit drop;
grant insert, select on read_failures, imp to anon, authenticated, service_role;

insert into public.tenants (id, name) values
  ('0e367000-0000-4000-8000-0000000000a1','P2a Read Tenant A'),
  ('0e367000-0000-4000-8000-0000000000b1','P2a Read Tenant B');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000','1e367000-0000-4000-8000-0000000000a1','authenticated','authenticated','read37a@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000','1e367000-0000-4000-8000-0000000000b1','authenticated','authenticated','read37b@test.local', now(), now());
insert into public.profiles (user_id, tenant_id) values
  ('1e367000-0000-4000-8000-0000000000a1','0e367000-0000-4000-8000-0000000000a1'),
  ('1e367000-0000-4000-8000-0000000000b1','0e367000-0000-4000-8000-0000000000b1');

create function pg_temp.line(p_id text, p_mode text) returns jsonb language sql immutable as $$
  select jsonb_build_object('id', p_id, 'offer_id', 'o1', 'mode', p_mode, 'carrier', 'Proof Carrier',
    'origin', jsonb_build_object('iata', 'AMS'), 'destination', jsonb_build_object('iata', 'JFK'), 'priority', 0,
    'price_kind', 'BUY', 'source_ref', 'proof!A1',
    'charges', jsonb_build_array(jsonb_build_object('id', 'AF', 'code', 'AF', 'description', 'Freight',
      'category', 'FREIGHT', 'basis', 'PER_KG_CHARGEABLE', 'rate', '2.50', 'currency', 'EUR')))
$$;
create function pg_temp.tariff(p_tenant uuid, p_id text, p_from text, p_to text, p_lines jsonb) returns jsonb language sql immutable as $$
  select jsonb_strip_nulls(jsonb_build_object('id', p_id, 'tenant_id', p_tenant::text, 'version', 'v1',
    'source', jsonb_build_object('kind', 'sheet', 'ref', 'proof'), 'valid_from', p_from, 'valid_to', p_to,
    'canonical_hash', case when p_to is not null then encode(sha256(convert_to(p_tenant::text || p_id, 'UTF8')), 'hex') end,
    'port_groups', '{}'::jsonb, 'lines', p_lines))
$$;

set local role service_role;
do $$
declare a uuid := '0e367000-0000-4000-8000-0000000000a1'; b uuid := '0e367000-0000-4000-8000-0000000000b1';
begin
  -- two candidate tariffs (one open-ended, one with LTL and FTL lines); one blocking issue, two warnings
  insert into imp values ('a', public.create_rate_import(a, repeat('a', 64), 'read.xlsx', 'proof/read', 1, '{"mapping":"proof/read"}'::jsonb,
    'fp-read',
    '[{"code":"INGEST_UFN","severity":"block","cell":"Rates!A2"},
      {"code":"INGEST_NOTE_WITH_AMOUNT","severity":"warn","cell":"Rates!A14"},
      {"code":"INGEST_HIDDEN_COLUMN_IGNORED","severity":"warn","cell":"Rates!K1"}]'::jsonb,
    '{"tables":[{"sheet":"Rates","table":1,"data_rows":3,"mapped":3,"skipped":0,"rejected":0,"lines":4,"skipped_by_reason":{},"rejected_by_code":{},"balanced":true}],"totals":{"mapped":3,"skipped":0,"rejected":0,"lines":4}}'::jsonb,
    jsonb_build_array(
      pg_temp.tariff(a, 'air', '2026-12-01', null, jsonb_build_array(pg_temp.line('air:1', 'AIR'))),
      pg_temp.tariff(a, 'road', '2026-12-01', '2027-02-28',
        jsonb_build_array(pg_temp.line('road:1', 'LTL'), pg_temp.line('road:2', 'FTL'), pg_temp.line('road:3', 'LTL')))),
    '{"rows":[],"counts":{"ADDED":4,"REMOVED":0,"CHANGED":0,"VALIDITY_ONLY":0,"UNCHANGED":0},"coverage":[]}'::jsonb, 'proof'));
  insert into imp values ('b', public.create_rate_import(b, repeat('b', 64), 'other.xlsx', 'proof/read', 1, '{"mapping":"proof/read"}'::jsonb,
    'fp-read', '[]'::jsonb, '{"tables":[{"sheet":"Rates","table":1,"data_rows":1,"mapped":1,"skipped":0,"rejected":0,"lines":1,"skipped_by_reason":{},"rejected_by_code":{},"balanced":true}],"totals":{"mapped":1,"skipped":0,"rejected":0,"lines":1}}'::jsonb,
    jsonb_build_array(pg_temp.tariff(b, 'b-air', '2026-12-01', '2027-02-28', jsonb_build_array(pg_temp.line('b:1', 'AIR')))),
    '{}'::jsonb, 'proof'));
end $$;
reset role;

-- ── 1. tenant A's reviewer reads the counts and heads of its own import ──
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e367000-0000-4000-8000-0000000000a1"}', true);
do $$
declare r record;
        expected jsonb := '[{"id":"air","version":"v1","valid_from":"2026-12-01","valid_to":null,"modes":["AIR"],"lines":1},
                            {"id":"road","version":"v1","valid_from":"2026-12-01","valid_to":"2027-02-28","modes":["FTL","LTL"],"lines":3}]';
begin
  select public.import_blocking_count(i) as blocking, public.import_warning_count(i) as warnings, public.import_tariff_heads(i) as heads
    into r from public.rate_imports i where i.id = (select id from imp where k = 'a');
  if not found then
    insert into read_failures values ('the reviewer cannot read their own import');
  else
    if r.blocking <> 1 or r.warnings <> 2 then
      insert into read_failures values (format('counts blocking %s / warnings %s (expected 1 / 2)', r.blocking, r.warnings));
    end if;
    if r.heads is distinct from expected then
      insert into read_failures values (format('tariff heads %s', r.heads));
    end if;
  end if;
  -- ── 2. another tenant's import is invisible, so nothing of it can be computed ──
  if exists (select 1 from public.rate_imports i where i.id = (select id from imp where k = 'b')) then
    insert into read_failures values ('a reviewer reads another tenant''s import');
  end if;
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

-- ── 3. execute rights: authenticated only ──
do $$
declare f text;
begin
  foreach f in array array['import_blocking_count(public.rate_imports)', 'import_warning_count(public.rate_imports)', 'import_tariff_heads(public.rate_imports)'] loop
    if has_function_privilege('anon', 'public.' || f, 'EXECUTE') or has_function_privilege('service_role', 'public.' || f, 'EXECUTE')
       or not has_function_privilege('authenticated', 'public.' || f, 'EXECUTE') then
      insert into read_failures values (format('%s: EXECUTE is not authenticated-only', f));
    end if;
  end loop;
end $$;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from read_failures;
  if v_fail is not null then
    raise exception E'P2A READ FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'PASS: issue counts follow the database''s blocking rule; tariff heads carry id, version, validity, modes and line count; RLS scopes them; authenticated-only' as result;
