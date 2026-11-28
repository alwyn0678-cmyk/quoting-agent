-- P2a B1 (migrations 0036, 0038, 0039): activated imports and their snapshots are frozen evidence (0038's
-- provenance, 0039's diff base and canonical hash included).
-- Proves, for rate_mappings, rate_imports and tariff_snapshots:
--   1. the browser role and service_role hold no INSERT/UPDATE/DELETE (the grant layer);
--   2. even with those privileges granted back to service_role (simulating a future grant), the freeze
--      triggers refuse every non-owner write: a snapshot (active or superseded) cannot be edited,
--      re-activated, superseded outside activate_rate_import, deleted or inserted; an import cannot be
--      inserted directly, and an activated or superseded one cannot be edited or deleted; a mapping's
--      spec and confirmation cannot change and it cannot be deleted;
--   3. no role — the owner included — writes a snapshot, or supersedes one, outside the one-shot
--      activation window that only activate_rate_import opens.
-- Failures are collected and raised together. Rolls back.
begin;

create temp table frz_failures (msg text) on commit drop;
create temp table imp (k text primary key, id uuid) on commit drop;
grant insert, select on frz_failures, imp to authenticated, service_role;

insert into public.tenants (id, name) values ('0e365000-0000-4000-8000-0000000000a1','P2a Freeze Tenant');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000','1e365000-0000-4000-8000-0000000000a1','authenticated','authenticated','frz36a@test.local', now(), now());
insert into public.profiles (user_id, tenant_id) values
  ('1e365000-0000-4000-8000-0000000000a1','0e365000-0000-4000-8000-0000000000a1');

create function pg_temp.tariff(p_version text, p_from text, p_to text)
returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'id', 'T', 'tenant_id', '0e365000-0000-4000-8000-0000000000a1', 'version', p_version, 'source', jsonb_build_object('kind', 'sheet', 'ref', 'proof'),
    'valid_from', p_from, 'valid_to', p_to, 'port_groups', '{}'::jsonb,
    'canonical_hash', encode(sha256(convert_to('T' || p_version, 'UTF8')), 'hex'),
    'lines', jsonb_build_array(jsonb_build_object('id', 'T:' || p_version, 'offer_id', 'o1', 'mode', 'AIR', 'carrier', 'Proof Air',
      'origin', jsonb_build_object('iata', 'AMS'), 'destination', jsonb_build_object('iata', 'JFK'), 'priority', 0,
      'price_kind', 'BUY', 'source_ref', 'proof!A1',
      'charges', jsonb_build_array(jsonb_build_object('id', 'AF', 'code', 'AF', 'description', 'Air freight',
        'category', 'FREIGHT', 'basis', 'PER_KG_CHARGEABLE', 'rate', '2.50', 'currency', 'EUR')))))
$$;

set local role service_role;
do $$
begin
  insert into imp values ('i1', public.create_rate_import('0e365000-0000-4000-8000-0000000000a1', repeat('1', 64), 'q1.xlsx', 'proof/air', 1,
    '{"mapping":"proof/air"}'::jsonb, 'fp', '[]'::jsonb, '{"tables":[{"sheet":"Rates","table":1,"data_rows":1,"mapped":1,"skipped":0,"rejected":0,"lines":1,"skipped_by_reason":{},"rejected_by_code":{},"balanced":true}],"totals":{"mapped":1,"skipped":0,"rejected":0,"lines":1}}'::jsonb, jsonb_build_array(pg_temp.tariff('v1', '2026-12-01', '2027-02-28')), '{}'::jsonb, 'proof'));
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e365000-0000-4000-8000-0000000000a1"}', true);
do $$ begin perform public.activate_rate_import((select id from imp where k = 'i1'), null); end $$;
reset role;
select set_config('request.jwt.claims', '', true);
set local role service_role;
do $$
begin
  -- (diffed against proof/air's active set, which it names: 0039)
  insert into imp values ('i2', public.create_rate_import('0e365000-0000-4000-8000-0000000000a1', repeat('2', 64), 'q2.xlsx', 'proof/air', 1,
    '{"mapping":"proof/air"}'::jsonb, 'fp', '[]'::jsonb, '{"tables":[{"sheet":"Rates","table":1,"data_rows":1,"mapped":1,"skipped":0,"rejected":0,"lines":1,"skipped_by_reason":{},"rejected_by_code":{},"balanced":true}],"totals":{"mapped":1,"skipped":0,"rejected":0,"lines":1}}'::jsonb, jsonb_build_array(pg_temp.tariff('v2', '2027-01-01', '2027-03-31')), '{}'::jsonb, 'proof',
    '{}'::jsonb, (select jsonb_build_object('mapping_id', 'proof/air', 'snapshots', jsonb_agg(jsonb_build_object('id', s.snapshot_id, 'content_hash', s.content_hash)))
                    from public.get_mapping_active_snapshots('0e365000-0000-4000-8000-0000000000a1', 'proof/air') s)));
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e365000-0000-4000-8000-0000000000a1"}', true);
do $$ begin perform public.activate_rate_import((select id from imp where k = 'i2'), null); end $$;
reset role;
select set_config('request.jwt.claims', '', true);
-- and one import left ready (another mapping: no active snapshot, so no base)
set local role service_role;
do $$
begin
  insert into imp values ('i3', public.create_rate_import('0e365000-0000-4000-8000-0000000000a1', repeat('3', 64), 'q3.xlsx', 'proof/ready', 1,
    '{"mapping":"proof/ready"}'::jsonb, 'fp', '[]'::jsonb, '{"tables":[{"sheet":"Rates","table":1,"data_rows":1,"mapped":1,"skipped":0,"rejected":0,"lines":1,"skipped_by_reason":{},"rejected_by_code":{},"balanced":true}],"totals":{"mapped":1,"skipped":0,"rejected":0,"lines":1}}'::jsonb, jsonb_build_array(pg_temp.tariff('v3', '2027-04-01', '2027-06-30')), '{}'::jsonb, 'proof',
    '{}'::jsonb, null));
end $$;
reset role;
-- now: T v1 superseded (import i1 superseded), T v2 active (import i2 activated), import i3 ready

-- every write a non-owner might attempt, each of which must be refused
create function pg_temp.attempts() returns table (what text, stmt text) language sql as $$
  select * from (values
    ('edit an active snapshot''s tariff',         $q$update public.tariff_snapshots set tariff = tariff || '{"valid_to":"2099-12-31"}' where version = 'v2'$q$),
    ('edit an active snapshot''s validity',       $q$update public.tariff_snapshots set valid_to = '2099-12-31' where version = 'v2'$q$),
    ('edit a superseded snapshot''s tariff',      $q$update public.tariff_snapshots set tariff = '{}'::jsonb where version = 'v1'$q$),
    ('edit an active snapshot''s provenance',     $q$update public.tariff_snapshots set provenance = '{"lines":[]}'::jsonb where version = 'v2'$q$),
    ('edit an activated import''s provenance',    $q$update public.rate_imports set provenance = '{"lines":[]}'::jsonb where file_name = 'q2.xlsx'$q$),
    ('edit an active snapshot''s canonical hash', $q$update public.tariff_snapshots set canonical_hash = repeat('0', 64) where version = 'v2'$q$),
    ('edit an activated import''s diff base',     $q$update public.rate_imports set diff_base = '{"mapping_id":"proof/air","snapshots":[]}'::jsonb where file_name = 'q2.xlsx'$q$),
    ('edit a ready import''s diff base',          $q$update public.rate_imports set diff_base = null where file_name = 'q3.xlsx'$q$),
    ('re-activate a superseded snapshot',         $q$update public.tariff_snapshots set status = 'active', superseded_at = null, superseded_from = null, superseded_by_import = null where version = 'v1'$q$),
    ('supersede outside activate_rate_import',    $q$update public.tariff_snapshots set status = 'superseded', superseded_at = now(), superseded_from = '2027-02-01', superseded_by_import = import_id where version = 'v2'$q$),
    ('delete an active snapshot',                 $q$delete from public.tariff_snapshots where version = 'v2'$q$),
    ('delete a superseded snapshot',              $q$delete from public.tariff_snapshots where version = 'v1'$q$),
    ('insert a snapshot',                         $q$insert into public.tariff_snapshots (tenant_id, import_id, tariff_id, version, modes, tariff, valid_from, valid_to, status, activated_by, activated_at)
                                                     select tenant_id, import_id, 'Z', 'v1', modes, tariff, valid_from, valid_to, 'active', activated_by, now() from public.tariff_snapshots where version = 'v2'$q$),
    ('edit an activated import''s tariffs',       $q$update public.rate_imports set tariffs = '[]'::jsonb where file_name = 'q2.xlsx'$q$),
    ('edit an activated import''s issues',        $q$update public.rate_imports set issues = '[]'::jsonb, file_name = 'x' where file_name = 'q2.xlsx'$q$),
    ('move an activated import back to ready',    $q$update public.rate_imports set status = 'ready' where file_name = 'q2.xlsx'$q$),
    ('edit a superseded import',                  $q$update public.rate_imports set diff = '{"x":1}'::jsonb where file_name = 'q1.xlsx'$q$),
    ('delete an activated import',                $q$delete from public.rate_imports where file_name = 'q2.xlsx'$q$),
    ('insert an import directly',                 $q$insert into public.rate_imports (tenant_id, file_sha256, file_name, mapping_id, mapping_version, status, issues, reconciliation, tariffs, diff, created_by)
                                                     values ('0e365000-0000-4000-8000-0000000000a1', repeat('7', 64), 'direct.xlsx', 'proof/air', 1, 'ready', '[]', '{}', '[]', '{}', 'direct')$q$),
    ('edit a mapping''s spec',                    $q$update public.rate_mappings set spec = '{"changed":true}'::jsonb where mapping_id = 'proof/air'$q$),
    ('clear a mapping''s confirmation',           $q$update public.rate_mappings set confirmed_by = null, confirmed_at = null where mapping_id = 'proof/air'$q$),
    ('delete a mapping',                          $q$delete from public.rate_mappings where mapping_id = 'proof/air'$q$)) t(what, stmt)
$$;

create function pg_temp.expect_refused(p_role text, p_layer text, p_codes text[]) returns void language plpgsql as $$
declare r record;
begin
  for r in select * from pg_temp.attempts() loop
    begin
      execute r.stmt;
      insert into frz_failures values (format('%s (%s): could %s', p_role, p_layer, r.what));
    exception when others then
      if not (sqlstate = any (p_codes)) then
        insert into frz_failures values (format('%s (%s): %s was refused by %s (%s), not by the layer under test', p_role, p_layer, r.what, sqlstate, sqlerrm));
      end if;
    end;
  end loop;
end $$;

-- ── 1. the grant layer: authenticated and service_role cannot write any of the three tables ──
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e365000-0000-4000-8000-0000000000a1"}', true);
select pg_temp.expect_refused('authenticated', 'grants', array['42501']);
reset role;
select set_config('request.jwt.claims', '', true);
set local role service_role;
select pg_temp.expect_refused('service_role', 'grants', array['42501']);
reset role;

-- ── 2. the trigger layer: with every write privilege granted back, a non-owner is still refused ──
-- (service_role bypasses RLS, so only the freeze triggers stand in its way; the browser role would also
-- meet RLS, which has SELECT policies only.)
grant insert, update, delete on public.tariff_snapshots, public.rate_imports, public.rate_mappings to service_role;
set local role service_role;
select pg_temp.expect_refused('service_role', 'freeze triggers', array['23514']);
reset role;

-- ── 3. outside the activation window, not even the owner writes or supersedes a snapshot ──
do $$
begin
  begin
    insert into public.tariff_snapshots (tenant_id, import_id, tariff_id, version, modes, tariff, valid_from, valid_to, status, activated_by, activated_at)
    select tenant_id, import_id, 'Z', 'v1', modes, tariff, valid_from, valid_to, 'active', activated_by, now() from public.tariff_snapshots where version = 'v2';
    insert into frz_failures values ('the owner inserted a snapshot outside activate_rate_import');
  exception when check_violation then null;
  end;
  begin
    update public.tariff_snapshots set status = 'superseded', superseded_at = now(), superseded_from = '2027-02-01',
           superseded_by_import = (select id from imp where k = 'i1')
     where version = 'v2';
    insert into frz_failures values ('the owner superseded a snapshot outside activate_rate_import');
  exception when check_violation then null;
  end;
  if (select status from public.tariff_snapshots where version = 'v2' and tenant_id = '0e365000-0000-4000-8000-0000000000a1') <> 'active'
     or (select tariff from public.tariff_snapshots where version = 'v2' and tenant_id = '0e365000-0000-4000-8000-0000000000a1')
        is distinct from pg_temp.tariff('v2', '2027-01-01', '2027-03-31') - 'canonical_hash' then
    insert into frz_failures values ('the active snapshot changed');
  end if;
end $$;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from frz_failures;
  if v_fail is not null then
    raise exception E'P2A FREEZE FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'PASS: snapshots, activated imports and mappings are immutable for every non-owner role (grants and triggers); no role writes or supersedes a snapshot outside activate_rate_import' as result;
