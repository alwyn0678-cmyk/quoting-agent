-- P2a B1 (migrations 0036, 0038): a new snapshot supersedes the previous active one from its valid_from.
-- Proves: activating a newer tariff version — here from another supplier sheet (mapping) — marks the
-- previous active snapshot of the same tariff id
-- 'superseded' (superseded_from = the new valid_from, superseded_by_import, superseded_at) and keeps it
-- (receipts need it); the earlier import becomes 'superseded' only once none of its snapshots is active;
-- get_tariff_snapshots (service_role only) returns, per tariff id, the snapshot in effect on the as-of
-- date — the superseded one until the new valid_from, then the new one; the active one when none is in
-- effect (0039: p2a_rate_effective_read.sql) — filtered by tenant and mode; an import whose tariff
-- gained a newer active snapshot after the import was created is refused (QA409: its diff is stale); a
-- tariff version already activated cannot be activated again; at most one active snapshot per tariff id
-- (unique backstop for concurrent activations). Within one mapping an activation supersedes the mapping's
-- whole active set (0038): p2a_rate_supersede_mapping.sql; each import names the set it was diffed
-- against (0039): p2a_rate_diff_base.sql. Failures are collected and raised together. Rolls back.
begin;

create temp table sup_failures (msg text) on commit drop;
create temp table imp (k text primary key, id uuid) on commit drop;
grant insert, select on sup_failures, imp to authenticated, service_role;

insert into public.tenants (id, name) values
  ('0e364000-0000-4000-8000-0000000000a1','P2a Supersede Tenant A'),
  ('0e364000-0000-4000-8000-0000000000b1','P2a Supersede Tenant B');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000','1e364000-0000-4000-8000-0000000000a1','authenticated','authenticated','sup36a@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000','1e364000-0000-4000-8000-0000000000b1','authenticated','authenticated','sup36b@test.local', now(), now());
insert into public.profiles (user_id, tenant_id) values
  ('1e364000-0000-4000-8000-0000000000a1','0e364000-0000-4000-8000-0000000000a1'),
  ('1e364000-0000-4000-8000-0000000000b1','0e364000-0000-4000-8000-0000000000b1');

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
create function pg_temp.new_import(p_tenant uuid, p_tariffs jsonb, p_sha text, p_mapping text default 'proof/air')
returns uuid language sql as $$
  select public.create_rate_import(p_tenant, p_sha, 'proof.xlsx', p_mapping, 1, jsonb_build_object('mapping', p_mapping, 'version', 1),
    'fp-proof', '[]'::jsonb, '{"tables":[{"sheet":"Rates","table":1,"data_rows":1,"mapped":1,"skipped":0,"rejected":0,"lines":1,"skipped_by_reason":{},"rejected_by_code":{},"balanced":true}],"totals":{"mapped":1,"skipped":0,"rejected":0,"lines":1}}'::jsonb, p_tariffs, '{"added":[]}'::jsonb, 'proof',
    '{}'::jsonb, (select jsonb_build_object('mapping_id', p_mapping, 'snapshots',
                    coalesce(jsonb_agg(jsonb_build_object('id', s.snapshot_id, 'content_hash', s.content_hash)), '[]'::jsonb))
                    from public.get_mapping_active_snapshots(p_tenant, p_mapping) s))
$$;
-- which (tariff id, version) get_tariff_snapshots returns, as "id@version" sorted
create function pg_temp.effective(p_tenant uuid, p_mode text, p_as_of date) returns text language sql as $$
  select coalesce(string_agg(s.tariff_id || '@' || s.version, ',' order by s.tariff_id), '')
    from public.get_tariff_snapshots(p_tenant, p_mode, p_as_of) s
$$;
-- SECURITY DEFINER: the proof reads the snapshots as their owner (the browser has no direct read since 0042)
create function pg_temp.snap(p_tariff text, p_version text) returns public.tariff_snapshots language sql security definer as $$
  select * from public.tariff_snapshots
   where tenant_id = '0e364000-0000-4000-8000-0000000000a1' and tariff_id = p_tariff and version = p_version
$$;

-- ── import 1: tariffs T (AIR) and U (LTL), v1, 2026-12-01..2027-02-28 → activated ──
set local role service_role;
do $$
declare a uuid := '0e364000-0000-4000-8000-0000000000a1';
begin
  insert into imp values ('i1', pg_temp.new_import(a, jsonb_build_array(
    pg_temp.tariff(a, 'T', 'v1', '2026-12-01', '2027-02-28'), pg_temp.tariff(a, 'U', 'v1', '2026-12-01', '2027-02-28', 'LTL')), repeat('1', 64)));
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e364000-0000-4000-8000-0000000000a1"}', true);
do $$ begin perform public.activate_rate_import((select id from imp where k = 'i1'), null); end $$;
reset role;
select set_config('request.jwt.claims', '', true);

-- ── import 2 (T v2 from 2027-01-15, another sheet: mapping proof/other) is created after import 1's
--    activation; import X (T vX) too — but import 2 is activated first, so X's diff is stale. Import 4
--    (proof/other again) re-uses the activated version T v1. ──
set local role service_role;
do $$
declare a uuid := '0e364000-0000-4000-8000-0000000000a1'; b uuid := '0e364000-0000-4000-8000-0000000000b1';
begin
  if pg_temp.effective(a, 'AIR', '2026-12-20') <> 'T@v1' or pg_temp.effective(a, 'LTL', '2026-12-20') <> 'U@v1'
     or pg_temp.effective(a, 'FCL', '2026-12-20') <> '' then
    insert into sup_failures values (format('before superseding: AIR %s, LTL %s, FCL %s',
      pg_temp.effective(a, 'AIR', '2026-12-20'), pg_temp.effective(a, 'LTL', '2026-12-20'), pg_temp.effective(a, 'FCL', '2026-12-20')));
  end if;
  insert into imp values ('i2', pg_temp.new_import(a, jsonb_build_array(pg_temp.tariff(a, 'T', 'v2', '2027-01-15', '2027-04-30')), repeat('2', 64), 'proof/other'));
  insert into imp values ('iX', pg_temp.new_import(a, jsonb_build_array(pg_temp.tariff(a, 'T', 'vX', '2027-01-01', '2027-03-31')), repeat('5', 64)));
  -- tenant B's own T v1 is another tenant's tariff: never returned to A
  insert into imp values ('b1', pg_temp.new_import(b, jsonb_build_array(pg_temp.tariff(b, 'T', 'v1', '2026-12-01', '2027-02-28')), repeat('1', 64)));
end $$;
reset role;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e364000-0000-4000-8000-0000000000b1"}', true);
do $$ begin perform public.activate_rate_import((select id from imp where k = 'b1'), null); end $$;
select set_config('request.jwt.claims', '{"sub":"1e364000-0000-4000-8000-0000000000a1"}', true);
do $$
declare r jsonb;
begin
  r := public.activate_rate_import((select id from imp where k = 'i2'), null);
  if jsonb_array_length(r -> 'superseded') <> 1
     or (r -> 'superseded' -> 0 ->> 'id')::uuid is distinct from (pg_temp.snap('T', 'v1')).id then
    insert into sup_failures values (format('import 2''s result does not name the superseded T v1: %s', r -> 'superseded'));
  end if;
  begin
    perform public.activate_rate_import((select id from imp where k = 'iX'), null);
    insert into sup_failures values ('an import with a stale diff (T changed after it was created) was activated');
  exception when sqlstate 'QA409' then null;
  end;
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

do $$
declare v1 public.tariff_snapshots := pg_temp.snap('T', 'v1'); v2 public.tariff_snapshots := pg_temp.snap('T', 'v2');
begin
  if v1.status <> 'superseded' or v1.superseded_from <> '2027-01-15' or v1.superseded_at is null
     or v1.superseded_by_import is distinct from (select id from imp where k = 'i2') then
    insert into sup_failures values (format('T v1 is %s from %s by %s', v1.status, v1.superseded_from, v1.superseded_by_import));
  end if;
  if v1.tariff ->> 'version' <> 'v1' or v1.content_hash is distinct from encode(sha256(jsonb_send(v1.tariff)), 'hex') then
    insert into sup_failures values ('the superseded snapshot was altered');
  end if;
  if v2.status <> 'active' then insert into sup_failures values ('T v2 is not active'); end if;
  if (pg_temp.snap('U', 'v1')).status <> 'active' then insert into sup_failures values ('U v1 was superseded by an import of another mapping without U'); end if;
  if (select status from public.rate_imports where id = (select id from imp where k = 'i1')) <> 'activated' then
    insert into sup_failures values ('import 1 was superseded while U v1 is still active');
  end if;
  if exists (select 1 from public.tariff_snapshots where import_id = (select id from imp where k = 'iX')) then
    insert into sup_failures values ('the refused stale import wrote a snapshot');
  end if;
end $$;

-- ── effective-date selection (service_role) ──
set local role service_role;
do $$
declare a uuid := '0e364000-0000-4000-8000-0000000000a1'; r record;
begin
  for r in select * from (values
    ('2026-12-20'::date, 'T@v1', 'T v1 is still in effect before T v2''s valid_from'),
    ('2027-01-14'::date, 'T@v1', 'T v1 is in effect on the day before T v2 starts'),
    ('2027-01-15'::date, 'T@v2', 'T v2 is in effect from its valid_from'),
    ('2027-03-10'::date, 'T@v2', 'T v2 after T v1 would have expired'),
    ('2026-11-01'::date, 'T@v2', 'before any snapshot is in effect, the active one (the engine checks its validity against the as-of and ready dates)')) t(as_of, expected, what)
  loop
    if pg_temp.effective(a, 'AIR', r.as_of) <> r.expected then
      insert into sup_failures values (format('%s: got %L on %s', r.what, pg_temp.effective(a, 'AIR', r.as_of), r.as_of));
    end if;
  end loop;
  if pg_temp.effective('0e364000-0000-4000-8000-0000000000b1', 'AIR', '2026-12-20') <> 'T@v1'
     or (select count(*) from public.get_tariff_snapshots(a, 'AIR', '2026-12-20')) <> 1 then
    insert into sup_failures values ('get_tariff_snapshots mixed tenants');
  end if;
  begin
    perform 1 from public.get_tariff_snapshots(a, 'AIR', null);
    insert into sup_failures values ('get_tariff_snapshots accepted no as-of date');
  exception when check_violation then null;
  end;
  insert into imp values ('i3', pg_temp.new_import(a, jsonb_build_array(pg_temp.tariff(a, 'U', 'v2', '2027-03-01', '2027-05-31', 'LTL')), repeat('3', 64)));
  insert into imp values ('i4', pg_temp.new_import(a, jsonb_build_array(pg_temp.tariff(a, 'T', 'v1', '2027-05-01', '2027-06-30')), repeat('4', 64), 'proof/other'));
end $$;
reset role;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e364000-0000-4000-8000-0000000000a1"}', true);
do $$
begin
  begin
    perform 1 from public.get_tariff_snapshots('0e364000-0000-4000-8000-0000000000a1', 'AIR', '2026-12-20');
    insert into sup_failures values ('a browser role could call get_tariff_snapshots');
  exception when insufficient_privilege then null;
  end;
  perform public.activate_rate_import((select id from imp where k = 'i3'), null);
  begin
    perform public.activate_rate_import((select id from imp where k = 'i4'), null);
    insert into sup_failures values ('an already activated tariff version (T v1) was activated again');
  exception when check_violation then null;
  end;
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

do $$
declare v_i1 public.rate_imports;
begin
  select * into v_i1 from public.rate_imports where id = (select id from imp where k = 'i1');
  if v_i1.status <> 'superseded' or v_i1.superseded_at is null then
    insert into sup_failures values (format('import 1 is %s once none of its snapshots is active (expected superseded)', v_i1.status));
  end if;
  if (select status from public.rate_imports where id = (select id from imp where k = 'i2')) <> 'activated' then
    insert into sup_failures values ('import 2 changed status');
  end if;
  if (select count(*) from public.tariff_snapshots where tenant_id = '0e364000-0000-4000-8000-0000000000a1') <> 4 then
    insert into sup_failures values ('superseded snapshots were not kept (expected T v1, T v2, U v1, U v2)');
  end if;
  -- the backstop: even the owner inside the activation window cannot hold two active snapshots of one tariff
  perform set_config('quoteagent.allow_rate_activation', 'on', true);
  begin
    insert into public.tariff_snapshots (tenant_id, import_id, tariff_id, version, modes, tariff, valid_from, valid_to, status, activated_by, activated_at)
    values ('0e364000-0000-4000-8000-0000000000a1', (select id from imp where k = 'i2'), 'T', 'v9', array['AIR'],
            pg_temp.tariff('0e364000-0000-4000-8000-0000000000a1', 'T', 'v9', '2027-01-15', '2027-04-30'), '2027-01-15', '2027-04-30',
            'active', '1e364000-0000-4000-8000-0000000000a1', now());
    insert into sup_failures values ('a second active snapshot of one tariff id was stored');
  exception when unique_violation then null;
  end;
  perform set_config('quoteagent.allow_rate_activation', 'off', true);
end $$;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from sup_failures;
  if v_fail is not null then
    raise exception E'P2A SUPERSEDE FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'PASS: a new version supersedes the previous snapshot from its valid_from, keeps it, retires empty imports; reads are effective-dated, tenant- and mode-scoped; stale diffs and reused versions are refused' as result;
