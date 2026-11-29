-- P2a final review (migration 0039): canonical_hash — loadTariff's content hash, the one quote receipts name,
-- computed by the producer and stored on the snapshot so the worker can check on read that its loader still
-- sees the tariff the reviewer activated (packages/agents/src/sources/canonical.ts).
-- Proves: create_rate_import refuses an import that could be activated (no blocking issue but INGEST_UFN)
-- with a tariff that states its end but carries no canonical_hash; a canonical_hash that is not 64 lower-case
-- hex characters; one on an open-ended (INGEST_UFN) tariff, whose end — and so its hash — is the reviewer's;
-- and one on a tariff naming its tenant in another spelling (the hash covers the spelling) — each naming the
-- tariff, writing nothing. An import blocked by anything else may carry tariffs without one (its tariffs may
-- not load). activate_rate_import stores each tariff's canonical_hash on its snapshot, outside the tariff:
-- the snapshot's tariff is the import's without the key, and content_hash stays the database's own hash of
-- that jsonb (the storage hash); the result names both. A tariff the reviewer's end date filled stores none
-- (its loadTariff hash changes with the end the reviewer chose). A closed tariff without one (an import stored
-- before 0039) is refused at activation, naming it. get_tariff_snapshots returns canonical_hash and the
-- reviewer's end date (the reader accepts a missing hash only beside it). Failures are collected and raised
-- together. Rolls back.
begin;

create temp table ch_failures (msg text) on commit drop;
create temp table imp (k text primary key, id uuid) on commit drop;
create temp table res (k text primary key, r jsonb) on commit drop;
grant insert, select on ch_failures, imp, res to authenticated, service_role;

insert into public.tenants (id, name) values ('0e36a000-0000-4000-8000-0000000000a1','P2a Canonical Hash Tenant');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000','1e36a000-0000-4000-8000-0000000000a1','authenticated','authenticated','hash39a@test.local', now(), now());
insert into public.profiles (user_id, tenant_id) values ('1e36a000-0000-4000-8000-0000000000a1','0e36a000-0000-4000-8000-0000000000a1');

-- a candidate tariff; p_hash null leaves canonical_hash out (as for an open-ended tariff)
create function pg_temp.tariff(p_id text, p_to text, p_hash text, p_mode text default 'LTL')
returns jsonb language sql immutable as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', p_id, 'tenant_id', '0e36a000-0000-4000-8000-0000000000a1', 'version', 'v1', 'source', jsonb_build_object('kind', 'sheet', 'ref', 'proof'),
    'valid_from', '2027-01-01', 'valid_to', p_to, 'port_groups', '{}'::jsonb, 'canonical_hash', p_hash,
    'lines', jsonb_build_array(jsonb_build_object('id', p_id || ':l1', 'offer_id', 'o1', 'mode', p_mode, 'carrier', 'Proof Carrier',
      'origin', jsonb_build_object('iata', 'AMS'), 'destination', jsonb_build_object('iata', 'JFK'), 'priority', 0,
      'price_kind', 'BUY', 'source_ref', 'proof!A1',
      'charges', jsonb_build_array(jsonb_build_object('id', 'AF', 'code', 'AF', 'description', 'Freight',
        'category', 'FREIGHT', 'basis', 'PER_KG_CHARGEABLE', 'rate', '2.50', 'currency', 'EUR'))))))
$$;
create function pg_temp.h(p text) returns text language sql immutable as $$ select encode(sha256(convert_to(p, 'UTF8')), 'hex') $$;
create function pg_temp.new_import(p_mapping text, p_tariffs jsonb, p_issues jsonb, p_sha text)
returns uuid language sql as $$
  select public.create_rate_import('0e36a000-0000-4000-8000-0000000000a1', p_sha, 'proof.xlsx', p_mapping, 1, jsonb_build_object('mapping', p_mapping),
    'fp-proof', p_issues,
    '{"tables":[{"sheet":"Rates","table":1,"data_rows":1,"mapped":1,"skipped":0,"rejected":0,"lines":1,"skipped_by_reason":{},"rejected_by_code":{},"balanced":true}],"totals":{"mapped":1,"skipped":0,"rejected":0,"lines":1}}'::jsonb,
    p_tariffs, '{"added":[]}'::jsonb, 'proof', '{}'::jsonb, null)
$$;

-- ── 1. create_rate_import: what a canonical_hash may be, and where it is required ──
set local role service_role;
do $$
declare ufn jsonb := '[{"code":"INGEST_UFN","severity":"block","cell":"Rates!A2"}]';
        other jsonb := '[{"code":"INGEST_UNKNOWN_PLACE","severity":"block","cell":"Rates!B7"}]';
        r record; v_before int := (select count(*) from public.rate_imports);
begin
  for r in select * from (values
    ('a ready import''s tariff without one',          '[]'::jsonb, pg_temp.tariff('t-none', '2027-03-31', null),                'carries no canonical_hash'),
    ('a UFN import''s closed tariff without one',      ufn,         pg_temp.tariff('t-none', '2027-03-31', null),                'carries no canonical_hash'),
    ('a hash in upper case',                           '[]'::jsonb, pg_temp.tariff('t-upper', '2027-03-31', upper(pg_temp.h('x'))), 'not loadTariff''s content hash'),
    ('a hash of 63 characters',                        '[]'::jsonb, pg_temp.tariff('t-short', '2027-03-31', left(pg_temp.h('x'), 63)), 'not loadTariff''s content hash'),
    ('a hash that is a number',                        '[]'::jsonb, jsonb_set(pg_temp.tariff('t-num', '2027-03-31', null), '{canonical_hash}', '7'), 'not loadTariff''s content hash'),
    ('a hash on an open-ended tariff',                 ufn,         pg_temp.tariff('t-open', null, pg_temp.h('x')),               'open-ended'),
    ('a hash beside another spelling of the tenant',   '[]'::jsonb, jsonb_set(pg_temp.tariff('t-spell', '2027-03-31', pg_temp.h('x')), '{tenant_id}',
                                                                      to_jsonb(upper('0e36a000-0000-4000-8000-0000000000a1'))), 'canonical lower-case spelling')) t(what, issues, tariff, says)
  loop
    begin
      perform pg_temp.new_import('proof/refused', jsonb_build_array(r.tariff), r.issues, repeat('e', 64));
      insert into ch_failures values (format('create_rate_import accepted %s', r.what));
    exception when check_violation then
      if strpos(sqlerrm, r.says) = 0 or strpos(sqlerrm, r.tariff ->> 'id') = 0 then
        insert into ch_failures values (format('%s was refused without naming the tariff and saying %L: %s', r.what, r.says, sqlerrm));
      end if;
    end;
  end loop;
  if (select count(*) from public.rate_imports) <> v_before then
    insert into ch_failures values ('a refused canonical_hash wrote an import');
  end if;
  -- blocked by something else: its tariffs may not load, so they need no hash; a JSON null counts as none
  insert into imp values ('blocked', pg_temp.new_import('proof/blocked', jsonb_build_array(pg_temp.tariff('t-blocked', '2027-03-31', null)), other, repeat('1', 64)));
  insert into imp values ('nullhash', pg_temp.new_import('proof/null', jsonb_build_array(
    jsonb_set(pg_temp.tariff('t-nullhash', null, null), '{canonical_hash}', 'null')), ufn, repeat('2', 64)));
  -- what activates below: a closed tariff with its hash; a UFN sheet with a closed and an open-ended tariff
  insert into imp values ('ready', pg_temp.new_import('proof/ready', jsonb_build_array(pg_temp.tariff('t-ready', '2027-03-31', pg_temp.h('t-ready'))), '[]', repeat('3', 64)));
  insert into imp values ('ufn', pg_temp.new_import('proof/ufn', jsonb_build_array(
    pg_temp.tariff('t-closed', '2027-02-28', pg_temp.h('t-closed')), pg_temp.tariff('t-open', null, null)), ufn, repeat('4', 64)));
end $$;
reset role;

-- an import stored before 0039: its tariffs carry no canonical_hash (written by the owner, as on a migrated database)
do $$
declare v_id uuid;
begin
  insert into public.rate_mappings (tenant_id, mapping_id, version, spec, fingerprint)
  values ('0e36a000-0000-4000-8000-0000000000a1', 'proof/legacy', 1, '{"mapping":"proof/legacy"}', 'fp-proof');
  insert into public.rate_imports (tenant_id, file_sha256, file_name, mapping_id, mapping_version, status, issues, reconciliation, tariffs, diff, created_by)
  values ('0e36a000-0000-4000-8000-0000000000a1', repeat('5', 64), 'legacy.xlsx', 'proof/legacy', 1, 'ready', '[]', '{"tables":[],"totals":{"mapped":0,"skipped":0,"rejected":0,"lines":0}}',
          jsonb_build_array(pg_temp.tariff('t-legacy', '2027-03-31', null)), '{"added":[]}', 'proof')
  returning id into v_id;
  insert into imp values ('legacy', v_id);
end $$;

-- ── 2. activation stores it on the snapshot, outside the tariff ──
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e36a000-0000-4000-8000-0000000000a1"}', true);
do $$
begin
  insert into res values ('ready', public.activate_rate_import((select id from imp where k = 'ready'), null));
  insert into res values ('ufn', public.activate_rate_import((select id from imp where k = 'ufn'), null, '2027-03-31'));
  begin
    perform public.activate_rate_import((select id from imp where k = 'legacy'), null);
    insert into ch_failures values ('an import whose closed tariff carries no canonical_hash was activated');
  exception when check_violation then
    if sqlerrm not like '%tariff t-legacy%carries no canonical_hash%re-run the import%' then
      insert into ch_failures values (format('a tariff without a canonical_hash was refused without naming it: %s', sqlerrm));
    end if;
  end;
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

do $$
declare s public.tariff_snapshots; v_t jsonb; v_res jsonb;
begin
  select * into s from public.tariff_snapshots where tariff_id = 't-ready';
  v_t := (select t from public.rate_imports i, jsonb_array_elements(i.tariffs) t where i.id = (select id from imp where k = 'ready'));
  if s.canonical_hash is distinct from pg_temp.h('t-ready') then
    insert into ch_failures values (format('the snapshot does not store the tariff''s canonical_hash: %s', s.canonical_hash));
  end if;
  if s.tariff ? 'canonical_hash' or s.tariff is distinct from v_t - 'canonical_hash' then
    insert into ch_failures values ('the snapshot''s tariff is not the import''s tariff without its canonical_hash (loadTariff refuses unknown keys)');
  end if;
  if s.content_hash is distinct from encode(sha256(jsonb_send(s.tariff)), 'hex') or s.content_hash = s.canonical_hash then
    insert into ch_failures values ('content_hash is not the database''s own storage hash of the snapshot''s tariff');
  end if;
  -- 0042: the import row's full activation record names both hashes; the result returned to the caller names neither
  v_res := (select i.activation -> 'snapshots' -> 0 from public.rate_imports i where i.id = s.import_id);
  if v_res ->> 'canonical_hash' is distinct from pg_temp.h('t-ready') or v_res ->> 'content_hash' is distinct from s.content_hash
     or (select r -> 'snapshots' -> 0 from res where k = 'ready') ?| array['content_hash', 'canonical_hash'] then
    insert into ch_failures values (format('the activation record does not name both hashes (or its returned copy does): %s', v_res));
  end if;
  -- the UFN sheet: the closed tariff keeps its hash; the filled one has none (its end, and so its hash, is the reviewer's)
  if (select canonical_hash from public.tariff_snapshots where tariff_id = 't-closed') is distinct from pg_temp.h('t-closed') then
    insert into ch_failures values ('a closed tariff of a UFN sheet did not keep its canonical_hash');
  end if;
  select * into s from public.tariff_snapshots where tariff_id = 't-open';
  if s.canonical_hash is not null or s.reviewer_valid_to is distinct from '2027-03-31' or s.tariff ? 'canonical_hash' then
    insert into ch_failures values (format('the filled tariff stores a canonical_hash (%s) or no reviewer end date (%s)', s.canonical_hash, s.reviewer_valid_to));
  end if;
  if exists (select 1 from public.tariff_snapshots where import_id = (select id from imp where k = 'legacy')) then
    insert into ch_failures values ('the refused import wrote a snapshot');
  end if;
end $$;

-- ── 3. the worker's read carries it, and the reviewer's end date beside it ──
set local role service_role;
do $$
declare r record;
begin
  for r in select * from public.get_tariff_snapshots('0e36a000-0000-4000-8000-0000000000a1', 'LTL', '2027-01-15') loop
    if r.canonical_hash is distinct from (select canonical_hash from public.tariff_snapshots where id = r.snapshot_id)
       or r.reviewer_valid_to is distinct from (select reviewer_valid_to from public.tariff_snapshots where id = r.snapshot_id) then
      insert into ch_failures values (format('get_tariff_snapshots returns snapshot %s without its canonical_hash or reviewer end date', r.tariff_id));
    end if;
  end loop;
  if (select string_agg(tariff_id || ':' || coalesce(canonical_hash, 'none') || ':' || coalesce(reviewer_valid_to::text, '-'), ',' order by tariff_id)
        from public.get_tariff_snapshots('0e36a000-0000-4000-8000-0000000000a1', 'LTL', '2027-01-15'))
     is distinct from format('t-closed:%s:-,t-open:none:2027-03-31,t-ready:%s:-', pg_temp.h('t-closed'), pg_temp.h('t-ready')) then
    insert into ch_failures values ('get_tariff_snapshots does not return each snapshot''s canonical_hash and reviewer end date');
  end if;
end $$;
reset role;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from ch_failures;
  if v_fail is not null then
    raise exception E'P2A CANONICAL HASH FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'PASS: canonical_hash is required where the producer can compute it, refused where it cannot be loadTariff''s, stored on the snapshot outside its tariff and read by the worker' as result;
