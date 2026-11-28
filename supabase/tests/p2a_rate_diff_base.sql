-- P2a final review (migration 0039): the diff base — an import names the active snapshots of its mapping that
-- its diff was computed against, and activation refuses it once that set has changed.
-- Proves: get_mapping_active_snapshots is service_role-only and returns exactly the tenant's ACTIVE snapshots
-- that came from an import of the mapping (any version) — not another mapping's, another tenant's or a
-- superseded one — each with its tariff, content_hash, canonical_hash and validity. create_rate_import
-- (0039's overload, p_diff_base) refuses a missing base while the mapping has active snapshots and a stale
-- one (a snapshot missing, an extra one, another hash, an empty list) with QA409, and a base naming another
-- mapping, a malformed base and one naming a snapshot twice with check_violation, writing nothing; it stores
-- the base on the import normalised (ids sorted, canonical uuid spelling, id + content_hash only). An empty
-- base is valid only while the mapping has no active snapshot, and the older signatures (no base) keep
-- working only then, storing the empty base. activate_rate_import refuses (QA409, naming the mapping) an
-- import whose base is no longer the mapping's active set — the second of two imports made against the same
-- set — and accepts one made against the current set; an import stored before 0039 (no base) counts as made
-- against an empty set. Activation holds a transaction-scoped advisory lock per (tenant, mapping id) until it
-- commits, so two activations of one mapping serialise (review L3); another mapping's and another tenant's
-- keys are not taken. Failures are collected and raised together. Rolls back.
begin;

create temp table base_failures (msg text) on commit drop;
create temp table imp (k text primary key, id uuid) on commit drop;
grant insert, select on base_failures, imp to authenticated, service_role;

insert into public.tenants (id, name) values
  ('0e369000-0000-4000-8000-0000000000a1','P2a Diff Base Tenant A'),
  ('0e369000-0000-4000-8000-0000000000b1','P2a Diff Base Tenant B');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000','1e369000-0000-4000-8000-0000000000a1','authenticated','authenticated','base39a@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000','1e369000-0000-4000-8000-0000000000b1','authenticated','authenticated','base39b@test.local', now(), now());
insert into public.profiles (user_id, tenant_id) values
  ('1e369000-0000-4000-8000-0000000000a1','0e369000-0000-4000-8000-0000000000a1'),
  ('1e369000-0000-4000-8000-0000000000b1','0e369000-0000-4000-8000-0000000000b1');

-- a candidate tariff with its canonical_hash (any 64-hex here: the database stores loadTariff's, it cannot compute it)
create function pg_temp.tariff(p_tenant uuid, p_id text, p_version text, p_from text, p_to text)
returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'id', p_id, 'tenant_id', p_tenant::text, 'version', p_version, 'source', jsonb_build_object('kind', 'sheet', 'ref', 'proof'),
    'valid_from', p_from, 'valid_to', p_to, 'port_groups', '{}'::jsonb,
    'canonical_hash', encode(sha256(convert_to(p_tenant::text || p_id || p_version, 'UTF8')), 'hex'),
    'lines', jsonb_build_array(jsonb_build_object('id', p_id || ':' || p_version, 'offer_id', 'o1', 'mode', 'AIR', 'carrier', 'Proof Carrier',
      'origin', jsonb_build_object('iata', 'AMS'), 'destination', jsonb_build_object('iata', 'JFK'), 'priority', 0,
      'price_kind', 'BUY', 'source_ref', 'proof!A1',
      'charges', jsonb_build_array(jsonb_build_object('id', 'AF', 'code', 'AF', 'description', 'Freight',
        'category', 'FREIGHT', 'basis', 'PER_KG_CHARGEABLE', 'rate', '2.50', 'currency', 'EUR')))))
$$;
create function pg_temp.recon() returns jsonb language sql immutable as $$
  select '{"tables":[{"sheet":"Rates","table":1,"data_rows":1,"mapped":1,"skipped":0,"rejected":0,"lines":1,"skipped_by_reason":{},"rejected_by_code":{},"balanced":true}],"totals":{"mapped":1,"skipped":0,"rejected":0,"lines":1}}'::jsonb
$$;
-- 0039's overload: the import with the diff base it was computed against
create function pg_temp.new_import(p_tenant uuid, p_mapping text, p_tariffs jsonb, p_sha text, p_base jsonb)
returns uuid language sql as $$
  select public.create_rate_import(p_tenant, p_sha, 'proof.xlsx', p_mapping, 1, jsonb_build_object('mapping', p_mapping), 'fp-proof',
    '[]'::jsonb, pg_temp.recon(), p_tariffs, '{"added":[]}'::jsonb, 'proof', '{}'::jsonb, p_base)
$$;
-- the base as the CLI builds it: the mapping's active snapshots, read through get_mapping_active_snapshots
create function pg_temp.base(p_tenant uuid, p_mapping text) returns jsonb language sql as $$
  select jsonb_build_object('mapping_id', p_mapping, 'snapshots',
           coalesce(jsonb_agg(jsonb_build_object('id', s.snapshot_id, 'content_hash', s.content_hash) order by s.tariff_id), '[]'::jsonb))
    from public.get_mapping_active_snapshots(p_tenant, p_mapping) s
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
-- whether this session holds the advisory lock activate_rate_import takes for (tenant, mapping id)
create function pg_temp.holds_lock(p_tenant uuid, p_mapping text) returns boolean language sql as $$
  select exists (select 1 from pg_locks l
                  where l.locktype = 'advisory' and l.pid = pg_backend_pid() and l.granted and l.mode = 'ExclusiveLock' and l.objsubid = 1
                    and l.classid = ((public.rate_activation_lock_key(p_tenant, p_mapping) >> 32) & 4294967295)::oid
                    and l.objid = (public.rate_activation_lock_key(p_tenant, p_mapping) & 4294967295)::oid)
$$;

-- ── 1. the first sheets: no active snapshot yet, so an empty base — or none, through the older signatures ──
set local role service_role;
do $$
declare a uuid := '0e369000-0000-4000-8000-0000000000a1'; b uuid := '0e369000-0000-4000-8000-0000000000b1';
begin
  insert into imp values ('a1', pg_temp.new_import(a, 'sup/a', jsonb_build_array(
    pg_temp.tariff(a, 'a-one', 'v1', '2027-01-01', '2027-03-31'), pg_temp.tariff(a, 'a-two', 'v1', '2027-01-01', '2027-03-31')), repeat('1', 64),
    '{"mapping_id":"sup/a","snapshots":[]}'));
  -- 0036's signature (no provenance, no base) and 0038's (provenance, no base) keep working while the mapping has none
  insert into imp values ('b1', public.create_rate_import(a, repeat('2', 64), 'b.xlsx', 'sup/b', 1, '{"mapping":"sup/b"}'::jsonb, 'fp-proof',
    '[]'::jsonb, pg_temp.recon(), jsonb_build_array(pg_temp.tariff(a, 'b-one', 'v1', '2027-01-01', '2027-03-31')), '{"added":[]}'::jsonb, 'proof'));
  insert into imp values ('tb', public.create_rate_import(b, repeat('3', 64), 'tb.xlsx', 'sup/a', 1, '{"mapping":"sup/a"}'::jsonb, 'fp-proof',
    '[]'::jsonb, pg_temp.recon(), jsonb_build_array(pg_temp.tariff(b, 'a-one', 'v1', '2027-01-01', '2027-03-31')), '{"added":[]}'::jsonb, 'proof', '{}'::jsonb));
  if (select diff_base from public.rate_imports where id = (select id from imp where k = 'a1')) is distinct from '{"mapping_id":"sup/a","snapshots":[]}'::jsonb
     or (select diff_base from public.rate_imports where id = (select id from imp where k = 'b1')) is distinct from '{"mapping_id":"sup/b","snapshots":[]}'::jsonb
     or (select diff_base from public.rate_imports where id = (select id from imp where k = 'tb')) is distinct from '{"mapping_id":"sup/a","snapshots":[]}'::jsonb then
    insert into base_failures values (format('a first import does not store the empty base: %s',
      (select jsonb_object_agg(i.file_name, i.diff_base) from public.rate_imports i where i.tenant_id in (a, b))));
  end if;
end $$;
reset role;
select pg_temp.activate('1e369000-0000-4000-8000-0000000000a1', 'a1');
select pg_temp.activate('1e369000-0000-4000-8000-0000000000a1', 'b1');
select pg_temp.activate('1e369000-0000-4000-8000-0000000000b1', 'tb');

-- ── 2. get_mapping_active_snapshots: the mapping's active set, service_role only ──
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e369000-0000-4000-8000-0000000000a1"}', true);
do $$
begin
  perform 1 from public.get_mapping_active_snapshots('0e369000-0000-4000-8000-0000000000a1', 'sup/a');
  insert into base_failures values ('a browser reviewer could call get_mapping_active_snapshots');
exception when insufficient_privilege then null;
end $$;
reset role;
select set_config('request.jwt.claims', '', true);
set local role anon;
do $$
begin
  perform 1 from public.get_mapping_active_snapshots('0e369000-0000-4000-8000-0000000000a1', 'sup/a');
  insert into base_failures values ('anon could call get_mapping_active_snapshots');
exception when insufficient_privilege then null;
end $$;
reset role;
set local role service_role;
do $$
declare a uuid := '0e369000-0000-4000-8000-0000000000a1'; b uuid := '0e369000-0000-4000-8000-0000000000b1'; v text;
begin
  v := (select string_agg(tariff_id || '@' || version, ',' order by tariff_id) from public.get_mapping_active_snapshots(a, 'sup/a'));
  if v is distinct from 'a-one@v1,a-two@v1' then
    insert into base_failures values (format('tenant A''s sup/a active set is %L (expected a-one@v1,a-two@v1)', v));
  end if;
  if exists (select 1 from public.get_mapping_active_snapshots(a, 'sup/a') g join public.tariff_snapshots s on s.id = g.snapshot_id
              where g.tariff is distinct from s.tariff or g.content_hash is distinct from s.content_hash or g.canonical_hash is distinct from s.canonical_hash
                 or g.canonical_hash is null or g.valid_from is distinct from s.valid_from or g.valid_to is distinct from s.valid_to
                 or g.tariff_id is distinct from s.tariff_id or g.version is distinct from s.version) then
    insert into base_failures values ('get_mapping_active_snapshots does not return each snapshot''s tariff, hashes and validity as stored');
  end if;
  if (select count(*) from public.get_mapping_active_snapshots(a, 'sup/b')) <> 1
     or (select string_agg(tariff_id, ',') from public.get_mapping_active_snapshots(b, 'sup/a')) is distinct from 'a-one'
     or (select count(*) from public.get_mapping_active_snapshots(a, 'sup/none')) <> 0 then
    insert into base_failures values ('get_mapping_active_snapshots mixes mappings or tenants');
  end if;
  begin
    perform 1 from public.get_mapping_active_snapshots(a, null);
    insert into base_failures values ('get_mapping_active_snapshots accepted no mapping id');
  exception when check_violation then null;
  end;
end $$;

-- ── 3. create_rate_import against sup/a, which now has two active snapshots ──
do $$
declare a uuid := '0e369000-0000-4000-8000-0000000000a1';
        cur jsonb := pg_temp.base(a, 'sup/a');
        s1 jsonb := cur -> 'snapshots' -> 0; s2 jsonb := cur -> 'snapshots' -> 1;
        t jsonb := jsonb_build_array(pg_temp.tariff(a, 'a-one', 'v2', '2027-04-01', '2027-06-30'));
        v_before int := (select count(*) from public.rate_imports);
        r record;
begin
  -- a missing base: through the older signatures and through 0039's with null
  for r in select * from (values
    ('0036''s signature',          'select public.create_rate_import($1, repeat(''4'', 64), ''x.xlsx'', ''sup/a'', 1, ''{"mapping":"sup/a"}''::jsonb, ''fp-proof'', ''[]''::jsonb, pg_temp.recon(), $2, ''{"added":[]}''::jsonb, ''proof'')'),
    ('0038''s signature',          'select public.create_rate_import($1, repeat(''4'', 64), ''x.xlsx'', ''sup/a'', 1, ''{"mapping":"sup/a"}''::jsonb, ''fp-proof'', ''[]''::jsonb, pg_temp.recon(), $2, ''{"added":[]}''::jsonb, ''proof'', ''{}''::jsonb)'),
    ('0039''s with a null base',   'select pg_temp.new_import($1, ''sup/a'', $2, repeat(''4'', 64), null)')) x(what, stmt)
  loop
    begin
      execute r.stmt using a, t;
      insert into base_failures values (format('an import without a diff base was stored through %s while sup/a has active snapshots', r.what));
    exception when sqlstate 'QA409' then
      if sqlerrm not like '%mapping sup/a has 2 active snapshot%diff base%get_mapping_active_snapshots%' then
        insert into base_failures values (format('a missing base (%s) was refused without saying why: %s', r.what, sqlerrm));
      end if;
    end;
  end loop;
  -- a stale base: not the mapping's active set
  for r in select * from (values
    ('an empty base',                       jsonb_build_object('mapping_id', 'sup/a', 'snapshots', '[]'::jsonb)),
    ('a base missing one snapshot',         jsonb_build_object('mapping_id', 'sup/a', 'snapshots', jsonb_build_array(s1))),
    ('a base with an extra snapshot',       jsonb_build_object('mapping_id', 'sup/a', 'snapshots', jsonb_build_array(s1, s2,
                                              jsonb_build_object('id', gen_random_uuid(), 'content_hash', repeat('0', 64))))),
    ('a base with another content hash',    jsonb_build_object('mapping_id', 'sup/a', 'snapshots', jsonb_build_array(s1,
                                              jsonb_set(s2, '{content_hash}', to_jsonb(repeat('0', 64))))))) x(what, base)
  loop
    begin
      perform pg_temp.new_import(a, 'sup/a', t, repeat('5', 64), r.base);
      insert into base_failures values (format('create_rate_import accepted %s', r.what));
    exception when sqlstate 'QA409' then
      if sqlerrm not like '%diff base is stale%mapping sup/a%get_mapping_active_snapshots%' then
        insert into base_failures values (format('%s was refused without saying why: %s', r.what, sqlerrm));
      end if;
    end;
  end loop;
  -- a malformed base, or one of another mapping
  for r in select * from (values
    ('a base that is not an object',            '[]'::jsonb),
    ('a base of another mapping',               pg_temp.base(a, 'sup/b')),
    ('a base without a mapping id',             cur - 'mapping_id'),
    ('a base whose snapshots are not a list',   jsonb_set(cur, '{snapshots}', '{}')),
    ('a snapshot id that is not a uuid',        jsonb_set(cur, '{snapshots,0,id}', '"s-1"')),
    ('a content hash in upper case',            jsonb_set(cur, '{snapshots,0,content_hash}', to_jsonb(upper(s1 ->> 'content_hash')))),
    ('a snapshot without its content hash',     jsonb_set(cur, '{snapshots,0}', s1 - 'content_hash')),
    ('a snapshot named twice',                  jsonb_build_object('mapping_id', 'sup/a', 'snapshots', jsonb_build_array(s1, s1, s2)))) x(what, base)
  loop
    begin
      perform pg_temp.new_import(a, 'sup/a', t, repeat('6', 64), r.base);
      insert into base_failures values (format('create_rate_import accepted %s', r.what));
    exception when check_violation then
      if sqlerrm not like '%diff base%' then
        insert into base_failures values (format('%s was refused without naming the diff base: %s', r.what, sqlerrm));
      end if;
    end;
  end loop;
  if (select count(*) from public.rate_imports) <> v_before then
    insert into base_failures values ('a refused diff base wrote an import');
  end if;

  -- the current base is accepted in any order and spelling, and stored normalised (sorted ids, id + content_hash)
  insert into imp values ('a2', pg_temp.new_import(a, 'sup/a', t, repeat('7', 64), jsonb_build_object('mapping_id', 'sup/a', 'snapshots',
    jsonb_build_array(s2 || jsonb_build_object('id', upper(s2 ->> 'id'), 'tariff_id', 'a-two'), s1))));
  if (select diff_base from public.rate_imports where id = (select id from imp where k = 'a2'))
     is distinct from jsonb_build_object('mapping_id', 'sup/a', 'snapshots',
       (select jsonb_agg(jsonb_build_object('id', s.id, 'content_hash', s.content_hash) order by s.id::text)
          from public.tariff_snapshots s where s.import_id = (select id from imp where k = 'a1'))) then
    insert into base_failures values (format('the stored base is not the normalised active set: %s',
      (select diff_base from public.rate_imports where id = (select id from imp where k = 'a2'))));
  end if;
  -- a second import of the same sheet against the same set (a re-run, or a second reviewer's upload)
  insert into imp values ('a3', pg_temp.new_import(a, 'sup/a', jsonb_build_array(pg_temp.tariff(a, 'a-three', 'v1', '2027-04-01', '2027-06-30')),
    repeat('8', 64), cur));
end $$;
reset role;

-- ── 4. activation: the first import against the set activates; the second finds the set changed ──
select pg_temp.activate('1e369000-0000-4000-8000-0000000000a1', 'a2');
-- the lock: held by this transaction for (tenant A, sup/a) until it commits; nothing else is taken
do $$
declare a uuid := '0e369000-0000-4000-8000-0000000000a1'; b uuid := '0e369000-0000-4000-8000-0000000000b1';
begin
  if not pg_temp.holds_lock(a, 'sup/a') then
    insert into base_failures values ('activate_rate_import does not hold the (tenant, mapping) advisory lock until the transaction ends');
  end if;
  if pg_temp.holds_lock(a, 'sup/none') or pg_temp.holds_lock(b, 'sup/b') then
    insert into base_failures values ('activate_rate_import took the advisory lock of a mapping it did not activate');
  end if;
  if public.rate_activation_lock_key(a, 'sup/a') = public.rate_activation_lock_key(b, 'sup/a')
     or public.rate_activation_lock_key(a, 'sup/a') = public.rate_activation_lock_key(a, 'sup/b') then
    insert into base_failures values ('the activation lock key is not per (tenant, mapping id)');
  end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e369000-0000-4000-8000-0000000000a1"}', true);
do $$
begin
  perform public.activate_rate_import((select id from imp where k = 'a3'), null);
  insert into base_failures values ('an import whose diff base is no longer the mapping''s active set was activated');
exception when sqlstate 'QA409' then
  if sqlerrm not like '%active snapshots of mapping sup/a changed%diff base is stale%re-run the import%' then
    insert into base_failures values (format('the stale-base refusal does not name the mapping: %s', sqlerrm));
  end if;
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

do $$
declare a uuid := '0e369000-0000-4000-8000-0000000000a1';
begin
  if exists (select 1 from public.tariff_snapshots where import_id = (select id from imp where k = 'a3'))
     or (select status from public.rate_imports where id = (select id from imp where k = 'a3')) <> 'ready' then
    insert into base_failures values ('the refused stale import wrote a snapshot or changed status');
  end if;
  if (select string_agg(tariff_id || '@' || version, ',' order by tariff_id) from public.tariff_snapshots where tenant_id = a and status = 'active')
     is distinct from 'a-one@v2,b-one@v1' then
    insert into base_failures values ('the activation of a2 did not replace sup/a''s active set alone');
  end if;
end $$;

-- ── 5. re-run against the current set → activates; an import stored before 0039 (no base) counts as empty ──
set local role service_role;
do $$
declare a uuid := '0e369000-0000-4000-8000-0000000000a1';
begin
  insert into imp values ('a4', pg_temp.new_import(a, 'sup/a', jsonb_build_array(pg_temp.tariff(a, 'a-three', 'v1', '2027-04-01', '2027-06-30')),
    repeat('9', 64), pg_temp.base(a, 'sup/a')));
end $$;
reset role;
select pg_temp.activate('1e369000-0000-4000-8000-0000000000a1', 'a4');
-- imports as 0038 stored them: no diff_base (the owner writes the rows here, as they stand on a database
-- migrated from 0038)
do $$
declare a uuid := '0e369000-0000-4000-8000-0000000000a1'; r record; v_id uuid;
begin
  insert into public.rate_mappings (tenant_id, mapping_id, version, spec, fingerprint) values (a, 'sup/legacy', 1, '{"mapping":"sup/legacy"}', 'fp-proof');
  for r in select * from (values ('old-empty', 'c', 'sup/legacy'), ('old-a', 'd', 'sup/a')) v(k, c, m) loop
    insert into public.rate_imports (tenant_id, file_sha256, file_name, mapping_id, mapping_version, status, issues, reconciliation, tariffs, diff, created_by)
    values (a, repeat(r.c, 64), r.k || '.xlsx', r.m, 1, 'ready', '[]', pg_temp.recon(),
            jsonb_build_array(pg_temp.tariff(a, 'legacy-' || r.k, 'v1', '2027-01-01', '2027-03-31')), '{"added":[]}', 'proof')
    returning id into v_id;
    insert into imp values (r.k, v_id);
  end loop;
end $$;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e369000-0000-4000-8000-0000000000a1"}', true);
do $$
begin
  begin
    perform public.activate_rate_import((select id from imp where k = 'old-empty'), null);
  exception when others then
    insert into base_failures values (format('an import stored before 0039, of a mapping with no active snapshot, was refused: %s', sqlerrm));
  end;
  begin
    perform public.activate_rate_import((select id from imp where k = 'old-a'), null);
    insert into base_failures values ('an import stored before 0039 was activated over its mapping''s active snapshots');
  exception when sqlstate 'QA409' then null;
  end;
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

do $$
begin
  if (select status from public.rate_imports where id = (select id from imp where k = 'a4')) <> 'activated' then
    insert into base_failures values ('an import made against the current set was not activated');
  end if;
end $$;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from base_failures;
  if v_fail is not null then
    raise exception E'P2A DIFF BASE FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'PASS: an import names the mapping''s active set it was diffed against; a missing, stale or malformed base is refused; activation refuses a changed set and serialises per (tenant, mapping)' as result;
