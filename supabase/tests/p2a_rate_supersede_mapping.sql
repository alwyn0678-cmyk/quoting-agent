-- P2a review (migration 0038): activating an import supersedes every active snapshot that came from an
-- import with the same mapping id (the supplier's sheet, any mapping version) — not only the same tariff
-- ids — from the new import's valid_from. Proves: a tariff dropped from the new sheet is superseded; a
-- renamed tariff id (a quarter in the id) supersedes the old one; snapshots from a different mapping, and
-- another tenant's snapshots of the same mapping id, are untouched; the activation result names each
-- superseded snapshot with its cause; the old import is retired; get_tariff_snapshots keeps the retired
-- snapshots in effect until the new valid_from and returns none of them after (the renamed tariff beside
-- them before its own valid_from); an import of the same mapping created before that activation
-- is refused as stale (QA409: its diff base is the retired set, 0039), while one of another mapping is not.
-- Failures are collected and raised together. Rolls back.
begin;

create temp table map_failures (msg text) on commit drop;
create temp table imp (k text primary key, id uuid) on commit drop;
create temp table res (k text primary key, r jsonb) on commit drop;
grant insert, select on map_failures, imp, res to authenticated, service_role;

insert into public.tenants (id, name) values
  ('0e368000-0000-4000-8000-0000000000a1','P2a Mapping Supersede Tenant A'),
  ('0e368000-0000-4000-8000-0000000000b1','P2a Mapping Supersede Tenant B');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000','1e368000-0000-4000-8000-0000000000a1','authenticated','authenticated','map38a@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000','1e368000-0000-4000-8000-0000000000b1','authenticated','authenticated','map38b@test.local', now(), now());
insert into public.profiles (user_id, tenant_id) values
  ('1e368000-0000-4000-8000-0000000000a1','0e368000-0000-4000-8000-0000000000a1'),
  ('1e368000-0000-4000-8000-0000000000b1','0e368000-0000-4000-8000-0000000000b1');

create function pg_temp.tariff(p_tenant uuid, p_id text, p_version text, p_from text, p_to text, p_mode text default 'AIR')
returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'id', p_id, 'tenant_id', p_tenant::text, 'version', p_version, 'source', jsonb_build_object('kind', 'sheet', 'ref', 'proof'),
    'valid_from', p_from, 'valid_to', p_to, 'port_groups', '{}'::jsonb,
    'canonical_hash', encode(sha256(convert_to(p_tenant::text || p_id || p_version, 'UTF8')), 'hex'),
    'lines', jsonb_build_array(jsonb_build_object('id', p_id || ':' || p_version, 'offer_id', 'o1', 'mode', p_mode, 'carrier', 'Proof Carrier',
      'origin', jsonb_build_object('iata', 'AMS'), 'destination', jsonb_build_object('iata', 'JFK'), 'priority', 0,
      'price_kind', 'BUY', 'source_ref', 'proof!A1',
      'charges', jsonb_build_array(jsonb_build_object('id', 'AF', 'code', 'AF', 'description', 'Freight',
        'category', 'FREIGHT', 'basis', 'PER_KG_CHARGEABLE', 'rate', '2.50', 'currency', 'EUR')))))
$$;
-- each import names the mapping's active set it was diffed against, read as the CLI reads it (0039)
create function pg_temp.new_import(p_tenant uuid, p_mapping text, p_mapping_version int, p_tariffs jsonb, p_sha text)
returns uuid language sql as $$
  select public.create_rate_import(p_tenant, p_sha, 'proof.xlsx', p_mapping, p_mapping_version,
    jsonb_build_object('mapping', p_mapping, 'version', p_mapping_version), 'fp-proof', '[]'::jsonb,
    '{"tables":[{"sheet":"Rates","table":1,"data_rows":1,"mapped":1,"skipped":0,"rejected":0,"lines":1,"skipped_by_reason":{},"rejected_by_code":{},"balanced":true}],"totals":{"mapped":1,"skipped":0,"rejected":0,"lines":1}}'::jsonb,
    p_tariffs, '{"added":[]}'::jsonb, 'proof',
    '{}'::jsonb, (select jsonb_build_object('mapping_id', p_mapping, 'snapshots',
                    coalesce(jsonb_agg(jsonb_build_object('id', s.snapshot_id, 'content_hash', s.content_hash)), '[]'::jsonb))
                    from public.get_mapping_active_snapshots(p_tenant, p_mapping) s))
$$;
create function pg_temp.effective(p_tenant uuid, p_mode text, p_as_of date) returns text language sql as $$
  select coalesce(string_agg(s.tariff_id || '@' || s.version, ',' order by s.tariff_id), '')
    from public.get_tariff_snapshots(p_tenant, p_mode, p_as_of) s
$$;
create function pg_temp.snap(p_tenant uuid, p_tariff text) returns public.tariff_snapshots language sql as $$
  select * from public.tariff_snapshots where tenant_id = p_tenant and tariff_id = p_tariff order by activated_at desc limit 1
$$;
create function pg_temp.activate(p_user text, p_k text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user)::text, true);
  execute 'set local role authenticated';
  r := public.activate_rate_import((select id from imp where k = p_k), null);
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return r;
end $$;

-- ── the supplier's Q1 sheet (mapping sup/linkport v1): an air tariff named for its quarter, and an LTL one;
--    another supplier's sheet (sup/other); tenant B's own sheet under the same mapping id ──
set local role service_role;
do $$
declare a uuid := '0e368000-0000-4000-8000-0000000000a1'; b uuid := '0e368000-0000-4000-8000-0000000000b1';
begin
  insert into imp values ('q1', pg_temp.new_import(a, 'sup/linkport', 1, jsonb_build_array(
    pg_temp.tariff(a, 'lp-air-2027q1', 'v1', '2027-01-01', '2027-03-31'), pg_temp.tariff(a, 'lp-ltl', 'v1', '2027-01-01', '2027-03-31', 'LTL')), repeat('1', 64)));
  insert into imp values ('other', pg_temp.new_import(a, 'sup/other', 1, jsonb_build_array(
    pg_temp.tariff(a, 'other-air', 'v1', '2027-01-01', '2027-06-30')), repeat('2', 64)));
  insert into imp values ('b', pg_temp.new_import(b, 'sup/linkport', 1, jsonb_build_array(
    pg_temp.tariff(b, 'lp-air-2027q1', 'v1', '2027-01-01', '2027-03-31')), repeat('1', 64)));
end $$;
reset role;
select pg_temp.activate('1e368000-0000-4000-8000-0000000000a1', 'q1');
select pg_temp.activate('1e368000-0000-4000-8000-0000000000a1', 'other');
select pg_temp.activate('1e368000-0000-4000-8000-0000000000b1', 'b');

-- ── the Q2 sheet (same mapping id, a new mapping version): the air tariff renamed for Q2, the LTL one
--    dropped; created alongside it, a stale import of the same mapping and a current one of the other ──
set local role service_role;
do $$
declare a uuid := '0e368000-0000-4000-8000-0000000000a1';
begin
  insert into imp values ('q2', pg_temp.new_import(a, 'sup/linkport', 2, jsonb_build_array(
    pg_temp.tariff(a, 'lp-air-2027q2', 'v1', '2027-04-01', '2027-06-30')), repeat('3', 64)));
  insert into imp values ('stale', pg_temp.new_import(a, 'sup/linkport', 2, jsonb_build_array(
    pg_temp.tariff(a, 'lp-air-extra', 'v1', '2027-04-01', '2027-06-30')), repeat('4', 64)));
  insert into imp values ('other2', pg_temp.new_import(a, 'sup/other', 1, jsonb_build_array(
    pg_temp.tariff(a, 'other-sea', 'v1', '2027-02-01', '2027-06-30')), repeat('5', 64)));
end $$;
reset role;
insert into res select 'q2', pg_temp.activate('1e368000-0000-4000-8000-0000000000a1', 'q2');

do $$
declare a uuid := '0e368000-0000-4000-8000-0000000000a1'; b uuid := '0e368000-0000-4000-8000-0000000000b1';
        s public.tariff_snapshots; q2 uuid := (select id from imp where k = 'q2'); v_sup jsonb := (select r -> 'superseded' from res where k = 'q2');
begin
  -- ── 1. a tariff dropped from the new sheet is superseded (from the new sheet's valid_from) ──
  s := pg_temp.snap(a, 'lp-ltl');
  if s.status <> 'superseded' or s.superseded_from is distinct from '2027-04-01' or s.superseded_by_import is distinct from q2 then
    insert into map_failures values (format('the dropped tariff lp-ltl is %s from %s by %s (expected superseded from 2027-04-01 by q2)', s.status, s.superseded_from, s.superseded_by_import));
  end if;
  -- ── 2. a renamed tariff id supersedes the old one ──
  s := pg_temp.snap(a, 'lp-air-2027q1');
  if s.status <> 'superseded' or s.superseded_from is distinct from '2027-04-01' or s.superseded_by_import is distinct from q2 then
    insert into map_failures values (format('the renamed tariff lp-air-2027q1 is %s from %s (expected superseded from 2027-04-01)', s.status, s.superseded_from));
  end if;
  if (pg_temp.snap(a, 'lp-air-2027q2')).status is distinct from 'active' then
    insert into map_failures values ('the Q2 tariff is not active');
  end if;
  -- ── 3. snapshots from a different mapping, and another tenant's of the same mapping id, are untouched ──
  if (pg_temp.snap(a, 'other-air')).status is distinct from 'active' then
    insert into map_failures values ('a snapshot of another mapping (other-air) was superseded');
  end if;
  if (pg_temp.snap(b, 'lp-air-2027q1')).status is distinct from 'active' then
    insert into map_failures values ('another tenant''s snapshot of the same mapping id was superseded');
  end if;
  -- the result names what it retired and why; the Q1 import is retired with its snapshots
  if jsonb_array_length(v_sup) <> 2
     or (select string_agg(e ->> 'tariff_id' || ':' || (e ->> 'superseded_from') || ':' || (e ->> 'cause'), ',' order by e ->> 'tariff_id')
           from jsonb_array_elements(v_sup) e)
        is distinct from 'lp-air-2027q1:2027-04-01:not in the new sheet of mapping sup/linkport,lp-ltl:2027-04-01:not in the new sheet of mapping sup/linkport' then
    insert into map_failures values (format('the activation result names %s', v_sup));
  end if;
  if (select status from public.rate_imports where id = (select id from imp where k = 'q1')) <> 'superseded' then
    insert into map_failures values ('the Q1 import is not superseded once none of its snapshots is active');
  end if;
  if (select status from public.rate_imports where id = (select id from imp where k = 'other')) <> 'activated' then
    insert into map_failures values ('the other mapping''s import changed status');
  end if;
end $$;

-- ── 4. effective dates: the retired snapshots price until the new valid_from, none of them after ──
set local role service_role;
do $$
declare a uuid := '0e368000-0000-4000-8000-0000000000a1'; r record;
begin
  for r in select * from (values
    -- the renamed Q2 tariff comes back beside the Q1 one before its own valid_from: the engine checks it
    -- against the request's ready date (0039: p2a_rate_effective_read.sql)
    ('AIR', '2027-03-15'::date, 'lp-air-2027q1@v1,lp-air-2027q2@v1,other-air@v1'),
    ('AIR', '2027-04-10'::date, 'lp-air-2027q2@v1,other-air@v1'),
    ('LTL', '2027-03-15'::date, 'lp-ltl@v1'),
    ('LTL', '2027-04-10'::date, '')) t(mode, as_of, expected)
  loop
    if pg_temp.effective(a, r.mode, r.as_of) <> r.expected then
      insert into map_failures values (format('%s on %s: got %L, expected %L', r.mode, r.as_of, pg_temp.effective(a, r.mode, r.as_of), r.expected));
    end if;
  end loop;
end $$;
reset role;

-- ── 5. staleness follows the mapping: an import of sup/linkport created before Q2's activation is refused;
--    one of sup/other is not ──
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e368000-0000-4000-8000-0000000000a1"}', true);
do $$
begin
  begin
    perform public.activate_rate_import((select id from imp where k = 'stale'), null);
    insert into map_failures values ('an import of the same mapping, created before another of it was activated, was activated (stale diff)');
  exception when sqlstate 'QA409' then null;
  end;
  begin
    perform public.activate_rate_import((select id from imp where k = 'other2'), null);
  exception when others then
    insert into map_failures values (format('an import of another mapping was refused as stale: %s', sqlerrm));
  end;
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

do $$
begin
  if (pg_temp.snap('0e368000-0000-4000-8000-0000000000a1', 'other-air')).status is distinct from 'superseded' then
    insert into map_failures values ('a new sheet of sup/other did not retire its earlier tariff other-air');
  end if;
  if (pg_temp.snap('0e368000-0000-4000-8000-0000000000a1', 'lp-air-2027q2')).status is distinct from 'active' then
    insert into map_failures values ('a sheet of sup/other superseded a snapshot of sup/linkport');
  end if;
end $$;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from map_failures;
  if v_fail is not null then
    raise exception E'P2A SUPERSEDE-BY-MAPPING FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'PASS: an activation supersedes its mapping''s whole active set (dropped and renamed tariffs) from its valid_from; other mappings and tenants untouched; staleness follows the mapping' as result;
