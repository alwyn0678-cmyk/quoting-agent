-- P2a final review L2 (migration 0039): get_tariff_snapshots returns only the snapshots in effect on p_as_of.
-- Proves: per tariff id, the snapshot that has started (valid_from ≤ as-of) and is not yet superseded
-- (as-of < superseded_from), the latest-activated when two are — so a renamed tariff of the next period is
-- not returned beside the current one, a tariff whose only snapshot has not started is not returned, and a
-- snapshot superseded before it started never is; one that has ended and that nothing replaced still is (the
-- engine then names rate_expired, not a missing lane). Past 500 tariffs in effect for one tenant and mode it
-- raises QA413, naming the tenant, mode, date and count, rather than cutting the list; 500 are returned
-- whole. Failures are collected and raised together. Rolls back.
begin;

create temp table eff_failures (msg text) on commit drop;
create temp table imp (k text primary key, id uuid) on commit drop;
grant insert, select on eff_failures, imp to authenticated, service_role;

insert into public.tenants (id, name) values ('0e36b000-0000-4000-8000-0000000000a1','P2a Effective Read Tenant');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000','1e36b000-0000-4000-8000-0000000000a1','authenticated','authenticated','eff39a@test.local', now(), now());
insert into public.profiles (user_id, tenant_id) values ('1e36b000-0000-4000-8000-0000000000a1','0e36b000-0000-4000-8000-0000000000a1');

create function pg_temp.tariff(p_id text, p_version text, p_from text, p_to text, p_mode text default 'AIR')
returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'id', p_id, 'tenant_id', '0e36b000-0000-4000-8000-0000000000a1', 'version', p_version, 'source', jsonb_build_object('kind', 'sheet', 'ref', 'proof'),
    'valid_from', p_from, 'valid_to', p_to, 'port_groups', '{}'::jsonb,
    'canonical_hash', encode(sha256(convert_to(p_id || p_version, 'UTF8')), 'hex'),
    'lines', jsonb_build_array(jsonb_build_object('id', p_id || ':' || p_version, 'offer_id', 'o1', 'mode', p_mode, 'carrier', 'Proof Carrier',
      'origin', jsonb_build_object('iata', 'AMS'), 'destination', jsonb_build_object('iata', 'JFK'), 'priority', 0,
      'price_kind', 'BUY', 'source_ref', 'proof!A1',
      'charges', jsonb_build_array(jsonb_build_object('id', 'AF', 'code', 'AF', 'description', 'Freight',
        'category', 'FREIGHT', 'basis', 'PER_KG_CHARGEABLE', 'rate', '2.50', 'currency', 'EUR')))))
$$;
create function pg_temp.base(p_mapping text) returns jsonb language sql as $$
  select jsonb_build_object('mapping_id', p_mapping, 'snapshots',
           coalesce(jsonb_agg(jsonb_build_object('id', s.snapshot_id, 'content_hash', s.content_hash)), '[]'::jsonb))
    from public.get_mapping_active_snapshots('0e36b000-0000-4000-8000-0000000000a1', p_mapping) s
$$;
create function pg_temp.new_import(p_mapping text, p_tariffs jsonb, p_sha text)
returns uuid language sql as $$
  select public.create_rate_import('0e36b000-0000-4000-8000-0000000000a1', p_sha, 'proof.xlsx', p_mapping, 1, jsonb_build_object('mapping', p_mapping),
    'fp-proof', '[]'::jsonb,
    '{"tables":[{"sheet":"Rates","table":1,"data_rows":1,"mapped":1,"skipped":0,"rejected":0,"lines":1,"skipped_by_reason":{},"rejected_by_code":{},"balanced":true}],"totals":{"mapped":1,"skipped":0,"rejected":0,"lines":1}}'::jsonb,
    p_tariffs, '{"added":[]}'::jsonb, 'proof', '{}'::jsonb, pg_temp.base(p_mapping))
$$;
create function pg_temp.activate(p_k text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '{"sub":"1e36b000-0000-4000-8000-0000000000a1"}', true);
  execute 'set local role authenticated';
  perform public.activate_rate_import((select id from imp where k = p_k), null);
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
end $$;
create function pg_temp.store(p_k text, p_mapping text, p_tariffs jsonb, p_sha text) returns void language plpgsql as $$
begin
  execute 'set local role service_role';
  insert into imp values (p_k, pg_temp.new_import(p_mapping, p_tariffs, p_sha));
  execute 'reset role';
  perform pg_temp.activate(p_k);
end $$;
create function pg_temp.effective(p_mode text, p_as_of date) returns text language sql as $$
  select coalesce(string_agg(s.tariff_id || '@' || s.version, ',' order by s.tariff_id), '')
    from public.get_tariff_snapshots('0e36b000-0000-4000-8000-0000000000a1', p_mode, p_as_of) s
$$;

-- the supplier's Q1 sheet (one air tariff named for its quarter), then its Q2 sheet, which renames it;
-- a second supplier's sheet that ended on 2027-02-28 and was never replaced; a third's that starts in May;
-- and tariff x-air: v2 activated (from 2027-03-01) over v1, then v3 (from 2027-02-01) over v2 before v2 started
select pg_temp.store('q1', 'sup/q', jsonb_build_array(pg_temp.tariff('q-air-2027q1', 'v1', '2027-01-01', '2027-03-31')), repeat('1', 64));
select pg_temp.store('ended', 'sup/ended', jsonb_build_array(pg_temp.tariff('ended-air', 'v1', '2026-12-01', '2027-02-28')), repeat('2', 64));
select pg_temp.store('x1', 'sup/x', jsonb_build_array(pg_temp.tariff('x-air', 'v1', '2027-01-01', '2027-06-30')), repeat('3', 64));
select pg_temp.store('q2', 'sup/q', jsonb_build_array(pg_temp.tariff('q-air-2027q2', 'v1', '2027-04-01', '2027-06-30')), repeat('4', 64));
select pg_temp.store('later', 'sup/later', jsonb_build_array(pg_temp.tariff('later-air', 'v1', '2027-05-01', '2027-07-31')), repeat('5', 64));
select pg_temp.store('x2', 'sup/x', jsonb_build_array(pg_temp.tariff('x-air', 'v2', '2027-03-01', '2027-06-30')), repeat('6', 64));
select pg_temp.store('x3', 'sup/x', jsonb_build_array(pg_temp.tariff('x-air', 'v3', '2027-02-01', '2027-06-30')), repeat('7', 64));

set local role service_role;
do $$
declare r record;
begin
  for r in select * from (values
    ('2027-01-15'::date, 'ended-air@v1,q-air-2027q1@v1,x-air@v1',          'Q1: the current tariffs only — not the renamed Q2 one, not one that starts in May'),
    ('2027-02-10'::date, 'ended-air@v1,q-air-2027q1@v1,x-air@v3',          'x-air v3 is in effect from 2027-02-01 (it superseded v2, which never started)'),
    ('2027-03-15'::date, 'ended-air@v1,q-air-2027q1@v1,x-air@v3',          'an ended tariff nothing replaced is still returned (rate_expired); x-air v2, superseded before it started, never is'),
    ('2027-04-10'::date, 'ended-air@v1,q-air-2027q2@v1,x-air@v3',          'Q2: the renamed tariff from its valid_from; the Q1 one no longer'),
    ('2027-05-10'::date, 'ended-air@v1,later-air@v1,q-air-2027q2@v1,x-air@v3', 'a tariff is returned once it has started'),
    ('2026-12-15'::date, 'ended-air@v1',                               'before a tariff starts it is not returned, even when it is the only one')) t(as_of, expected, what)
  loop
    if pg_temp.effective('AIR', r.as_of) <> r.expected then
      insert into eff_failures values (format('%s: on %s got %L, expected %L', r.what, r.as_of, pg_temp.effective('AIR', r.as_of), r.expected));
    end if;
  end loop;
end $$;
reset role;

-- ── the bound: 500 tariffs in effect for one tenant and mode are returned whole; one more is refused, loudly ──
-- (the owner writes the snapshots straight into the activation window: 500 reviewer activations would only be slow)
do $$
begin
  perform set_config('quoteagent.allow_rate_activation', 'on', true);
  insert into public.tariff_snapshots (tenant_id, import_id, tariff_id, version, modes, tariff, valid_from, valid_to, status, activated_by, activated_at)
  select '0e36b000-0000-4000-8000-0000000000a1', (select id from imp where k = 'q1'), 'cap-' || g, 'v1', array['RAIL'],
         pg_temp.tariff('cap-' || g, 'v1', '2027-01-01', '2027-03-31', 'RAIL'), '2027-01-01', '2027-03-31', 'active',
         '1e36b000-0000-4000-8000-0000000000a1', now()
    from generate_series(1, 500) g;
  perform set_config('quoteagent.allow_rate_activation', 'off', true);
end $$;
set local role service_role;
do $$
begin
  if (select count(*) from public.get_tariff_snapshots('0e36b000-0000-4000-8000-0000000000a1', 'RAIL', '2027-02-01')) <> 500 then
    insert into eff_failures values ('500 tariffs in effect were not returned whole');
  end if;
end $$;
reset role;
do $$
begin
  perform set_config('quoteagent.allow_rate_activation', 'on', true);
  insert into public.tariff_snapshots (tenant_id, import_id, tariff_id, version, modes, tariff, valid_from, valid_to, status, activated_by, activated_at)
  values ('0e36b000-0000-4000-8000-0000000000a1', (select id from imp where k = 'q1'), 'cap-501', 'v1', array['RAIL'],
          pg_temp.tariff('cap-501', 'v1', '2027-01-01', '2027-03-31', 'RAIL'), '2027-01-01', '2027-03-31', 'active',
          '1e36b000-0000-4000-8000-0000000000a1', now());
  perform set_config('quoteagent.allow_rate_activation', 'off', true);
end $$;
set local role service_role;
do $$
begin
  perform 1 from public.get_tariff_snapshots('0e36b000-0000-4000-8000-0000000000a1', 'RAIL', '2027-02-01');
  insert into eff_failures values ('501 tariffs in effect were returned (or cut) instead of refused');
exception when sqlstate 'QA413' then
  if sqlerrm not like '%0e36b000-0000-4000-8000-0000000000a1%501 RAIL tariffs in effect on 2027-02-01%more than the 500%refused rather than cut%' then
    insert into eff_failures values (format('the bounded-read refusal does not name the tenant, mode, date and count: %s', sqlerrm));
  end if;
end $$;
-- the bound counts what is in effect: before the 501 start, nothing is refused
do $$
begin
  if pg_temp.effective('RAIL', '2026-12-31') <> '' then
    insert into eff_failures values ('tariffs that have not started were counted or returned');
  end if;
end $$;
reset role;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from eff_failures;
  if v_fail is not null then
    raise exception E'P2A EFFECTIVE READ FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'PASS: get_tariff_snapshots returns only what is in effect on the as-of date (an ended one included), and refuses more than 500 per tenant and mode by name' as result;
