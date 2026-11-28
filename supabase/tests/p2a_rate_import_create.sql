-- P2a B1 (migrations 0036, 0038, 0039): create_rate_import — the worker/CLI path that stores a rate import.
-- Proves: only service_role may call it (a browser reviewer and anon may not); the status is decided by
-- the database from the issues (any issue that is not severity 'warn' blocks — fail closed); malformed
-- issues, a ready import without tariffs, and a tariff of another tenant (or none, or not a uuid) are
-- refused, while an upper-case spelling of the tenant's uuid is accepted and stored canonical; a tariff or
-- line that ends before it starts, or a line date that is not a calendar date, is refused, naming it; a reconciliation
-- that is not { tables: [...], totals: { mapped, skipped, rejected, lines } } is refused, saying so; the mapping is
-- stored once per (tenant, id, version) and a different spec under the same version is refused
-- (invariant 8: a changed mapping is a new version); an identical call is idempotent (same id, one row);
-- diff_hash is the database's own sha256 of the stored diff (not caller-supplied); an import is never
-- born activated. Failures are collected and raised together. Rolls back.
begin;

create temp table create_failures (msg text) on commit drop;
create temp table created (k text primary key, id uuid) on commit drop;
grant insert, select, update on create_failures, created to authenticated, service_role;

insert into public.tenants (id, name) values
  ('0e361000-0000-4000-8000-0000000000a1','P2a Create Tenant A'),
  ('0e361000-0000-4000-8000-0000000000b1','P2a Create Tenant B');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000','1e361000-0000-4000-8000-0000000000a1','authenticated','authenticated','create36a@test.local', now(), now());
insert into public.profiles (user_id, tenant_id) values
  ('1e361000-0000-4000-8000-0000000000a1','0e361000-0000-4000-8000-0000000000a1');

-- a minimal candidate TariffWire (the database checks the envelope only; loadTariff checks the rest), with a
-- canonical_hash when it states its end (any 64-hex here: the producer stores loadTariff's — 0039,
-- p2a_rate_canonical_hash.sql; the diff base: p2a_rate_diff_base.sql)
create function pg_temp.tariff(p_tenant uuid, p_id text, p_version text, p_from text, p_to text, p_mode text default 'AIR')
returns jsonb language sql immutable as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', p_id, 'tenant_id', p_tenant::text, 'version', p_version, 'source', jsonb_build_object('kind', 'sheet', 'ref', 'proof'),
    'valid_from', p_from, 'valid_to', p_to, 'port_groups', '{}'::jsonb,
    'canonical_hash', case when p_to is not null then encode(sha256(convert_to(p_tenant::text || p_id || p_version, 'UTF8')), 'hex') end,
    'lines', jsonb_build_array(jsonb_build_object('id', p_id || ':l1', 'offer_id', 'o1', 'mode', p_mode, 'carrier', 'Proof Air',
      'origin', jsonb_build_object('iata', 'AMS'), 'destination', jsonb_build_object('iata', 'JFK'), 'priority', 0,
      'price_kind', 'BUY', 'source_ref', 'proof!A1',
      'charges', jsonb_build_array(jsonb_build_object('id', 'AF', 'code', 'AF', 'description', 'Air freight',
        'category', 'FREIGHT', 'basis', 'PER_KG_CHARGEABLE', 'rate', '2.50', 'currency', 'EUR'))))))
$$;
-- the reconciliation contract (packages/rates): { tables: TableReconciliation[], totals: { mapped, skipped, rejected, lines } }
create function pg_temp.recon() returns jsonb language sql immutable as $$
  select '{"tables":[{"sheet":"Rates","table":1,"data_rows":1,"mapped":1,"skipped":0,"rejected":0,"lines":1,"skipped_by_reason":{},"rejected_by_code":{},"balanced":true}],"totals":{"mapped":1,"skipped":0,"rejected":0,"lines":1}}'::jsonb
$$;
create function pg_temp.new_import(p_tenant uuid, p_tariffs jsonb, p_issues jsonb default '[]', p_sha text default repeat('a', 64),
                                   p_spec jsonb default '{"mapping":"proof/air","version":1}', p_diff jsonb default '{"added":[]}',
                                   p_recon jsonb default pg_temp.recon())
returns uuid language sql as $$
  select public.create_rate_import(p_tenant, p_sha, 'proof.xlsx', 'proof/air', 1, p_spec, 'fp-proof', p_issues,
    p_recon, p_tariffs, p_diff, 'proof')
$$;
-- 0038's overload: the same import with its provenance (per-line source cells, included charge codes)
create function pg_temp.new_import_p(p_tenant uuid, p_tariffs jsonb, p_provenance jsonb, p_sha text)
returns uuid language sql as $$
  select public.create_rate_import(p_tenant, p_sha, 'proof.xlsx', 'proof/air', 1, '{"mapping":"proof/air","version":1}'::jsonb, 'fp-proof',
    '[]'::jsonb, pg_temp.recon(), p_tariffs, '{"added":[]}'::jsonb, 'proof', p_provenance)
$$;

-- ── 1. a browser reviewer and anon cannot create imports ──
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e361000-0000-4000-8000-0000000000a1"}', true);
do $$
begin
  perform pg_temp.new_import('0e361000-0000-4000-8000-0000000000a1',
    jsonb_build_array(pg_temp.tariff('0e361000-0000-4000-8000-0000000000a1', 'air', 'v1', '2026-12-01', '2027-02-28')));
  insert into create_failures values ('an authenticated reviewer could call create_rate_import');
exception when insufficient_privilege then null;
end $$;
reset role;
select set_config('request.jwt.claims', '', true);
set local role anon;
do $$
begin
  perform pg_temp.new_import('0e361000-0000-4000-8000-0000000000a1', '[]'::jsonb, '[{"code":"INGEST_FILE_TYPE","severity":"block"}]');
  insert into create_failures values ('anon could call create_rate_import');
exception when insufficient_privilege then null;
end $$;
reset role;
-- nor the 0038 overload with provenance
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e361000-0000-4000-8000-0000000000a1"}', true);
do $$
begin
  perform pg_temp.new_import_p('0e361000-0000-4000-8000-0000000000a1',
    jsonb_build_array(pg_temp.tariff('0e361000-0000-4000-8000-0000000000a1', 'air', 'v1', '2026-12-01', '2027-02-28')), '{}'::jsonb, repeat('a', 64));
  insert into create_failures values ('an authenticated reviewer could call create_rate_import with provenance');
exception when insufficient_privilege then null;
end $$;
reset role;
select set_config('request.jwt.claims', '', true);
set local role anon;
do $$
begin
  perform pg_temp.new_import_p('0e361000-0000-4000-8000-0000000000a1', '[]'::jsonb, '{}'::jsonb, repeat('a', 64));
  insert into create_failures values ('anon could call create_rate_import with provenance');
exception when insufficient_privilege then null;
end $$;
reset role;

-- ── 2. service_role: the status follows the issues ──
set local role service_role;
do $$
declare v_t jsonb := jsonb_build_array(pg_temp.tariff('0e361000-0000-4000-8000-0000000000a1', 'air', 'v1', '2026-12-01', '2027-02-28'));
begin
  insert into created values ('clean', pg_temp.new_import('0e361000-0000-4000-8000-0000000000a1', v_t));
  insert into created values ('warn', pg_temp.new_import('0e361000-0000-4000-8000-0000000000a1', v_t,
    '[{"code":"INGEST_HIDDEN_COLUMN_IGNORED","severity":"warn","cell":"Rates!K1"}]', repeat('b', 64)));
  insert into created values ('block', pg_temp.new_import('0e361000-0000-4000-8000-0000000000a1', v_t,
    '[{"code":"INGEST_HIDDEN_COLUMN_IGNORED","severity":"warn"},{"code":"INGEST_UNKNOWN_PLACE","severity":"block","cell":"Rates!B7"}]', repeat('c', 64)));
  -- a blocked import may carry no tariffs (e.g. the file was refused before parsing)
  insert into created values ('refused', pg_temp.new_import('0e361000-0000-4000-8000-0000000000a1', '[]'::jsonb,
    '[{"code":"INGEST_FILE_TYPE","severity":"block"}]', repeat('d', 64)));

  if (select i.status from public.rate_imports i join created c on c.id = i.id where c.k = 'clean') is distinct from 'ready' then
    insert into create_failures values ('an import without issues is not ready');
  end if;
  if (select i.status from public.rate_imports i join created c on c.id = i.id where c.k = 'warn') is distinct from 'ready' then
    insert into create_failures values ('an import with warnings only is not ready');
  end if;
  if (select i.status from public.rate_imports i join created c on c.id = i.id where c.k = 'block') is distinct from 'blocked' then
    insert into create_failures values ('an import with a blocking issue is not blocked');
  end if;
  if (select i.status from public.rate_imports i join created c on c.id = i.id where c.k = 'refused') is distinct from 'blocked' then
    insert into create_failures values ('a refused file is not a blocked import');
  end if;

  -- the tariff's tenant is compared as a uuid, not as text: an upper-case spelling is the same tenant,
  -- and the stored tariff carries the canonical spelling (the worker's loader compares strings). Since 0039 a
  -- tariff carrying canonical_hash must name it canonically (the hash covers it: p2a_rate_canonical_hash.sql),
  -- so the spelling is rewritten only on a tariff without one — of an import blocked by something else
  begin
    insert into created values ('upper', pg_temp.new_import('0e361000-0000-4000-8000-0000000000a1',
      jsonb_build_array(jsonb_set(pg_temp.tariff('0e361000-0000-4000-8000-0000000000a1', 'air', 'v1', '2026-12-01', '2027-02-28') - 'canonical_hash',
                                  '{tenant_id}', to_jsonb(upper('0e361000-0000-4000-8000-0000000000a1')))),
      '[{"code":"INGEST_UNKNOWN_PLACE","severity":"block","cell":"Rates!B7"}]', repeat('7', 64)));
    if (select i.tariffs -> 0 ->> 'tenant_id' from public.rate_imports i join created c on c.id = i.id where c.k = 'upper')
       is distinct from '0e361000-0000-4000-8000-0000000000a1' then
      insert into create_failures values ('an upper-case tenant uuid is not stored in its canonical spelling');
    end if;
  exception when check_violation then
    insert into create_failures values (format('an upper-case spelling of the tenant''s uuid was refused: %s', sqlerrm));
  end;
end $$;

-- ── 3. refused inputs (each named, nothing written) ──
do $$
declare v_t jsonb := jsonb_build_array(pg_temp.tariff('0e361000-0000-4000-8000-0000000000a1', 'air', 'v1', '2026-12-01', '2027-02-28'));
        r record; v_before int := (select count(*) from public.rate_imports);
begin
  for r in select * from (values
    ('an issue without a severity',          '[{"code":"INGEST_UNKNOWN_PLACE"}]'::jsonb, v_t),
    ('an issue with an unknown severity',     '[{"code":"INGEST_UNKNOWN_PLACE","severity":"info"}]'::jsonb, v_t),
    ('an issue with a malformed code',        '[{"code":"drop table","severity":"warn"}]'::jsonb, v_t),
    ('issues that are not an array',          '{"code":"INGEST_UNKNOWN_PLACE","severity":"block"}'::jsonb, v_t),
    ('a ready import with no tariffs',        '[]'::jsonb, '[]'::jsonb),
    ('a tariff of another tenant',            '[]'::jsonb, jsonb_build_array(pg_temp.tariff('0e361000-0000-4000-8000-0000000000b1', 'air', 'v1', '2026-12-01', '2027-02-28'))),
    ('a tariff whose tenant is not a uuid',   '[]'::jsonb, jsonb_build_array(jsonb_set(pg_temp.tariff('0e361000-0000-4000-8000-0000000000a1', 'air', 'v1', '2026-12-01', '2027-02-28'), '{tenant_id}', '"tenant-a"'))),
    ('a tariff without a tenant',             '[]'::jsonb, jsonb_build_array(pg_temp.tariff('0e361000-0000-4000-8000-0000000000a1', 'air', 'v1', '2026-12-01', '2027-02-28') - 'tenant_id')),
    ('a tariff with an unknown mode',         '[]'::jsonb, jsonb_build_array(pg_temp.tariff('0e361000-0000-4000-8000-0000000000a1', 'air', 'v1', '2026-12-01', '2027-02-28', 'SPACE'))),
    ('a tariff with a non-date valid_from',   '[]'::jsonb, jsonb_build_array(pg_temp.tariff('0e361000-0000-4000-8000-0000000000a1', 'air', 'v1', '2026-02-30', '2027-02-28'))),
    ('two tariffs with one id',               '[]'::jsonb, v_t || v_t)) t(what, issues, tariffs)
  loop
    begin
      perform pg_temp.new_import('0e361000-0000-4000-8000-0000000000a1', r.tariffs, r.issues, repeat('e', 64));
      insert into create_failures values (format('create_rate_import accepted %s', r.what));
    exception when check_violation then null;
    end;
  end loop;
  -- validity order: the database is the backstop for the interpreter — nothing that ends before it starts
  for r in select * from (values
    ('a tariff that ends before it starts', 'ends (valid_to 2026-12-01) before it starts (valid_from 2027-02-28)',
       pg_temp.tariff('0e361000-0000-4000-8000-0000000000a1', 'air', 'v1', '2027-02-28', '2026-12-01')),
    ('a line that ends before it starts',   'ends (valid_to 2027-01-05) before it starts (valid_from 2027-01-10)',
       jsonb_set(jsonb_set(v_t -> 0, '{lines,0,valid_from}', '"2027-01-10"'), '{lines,0,valid_to}', '"2027-01-05"')),
    ('a line that ends before its tariff starts', 'ends (valid_to 2026-11-30) before it starts (valid_from 2026-12-01)',
       jsonb_set(v_t -> 0, '{lines,0,valid_to}', '"2026-11-30"')),
    ('an open-ended tariff''s line that ends before it starts', 'ends (valid_to 2026-12-05) before it starts (valid_from 2026-12-10)',
       jsonb_set(jsonb_set(pg_temp.tariff('0e361000-0000-4000-8000-0000000000a1', 'air', 'v1', '2026-12-01', null), '{lines,0,valid_from}', '"2026-12-10"'),
                 '{lines,0,valid_to}', '"2026-12-05"')),
    ('a line with a non-date valid_to',     'not a YYYY-MM-DD calendar date',
       jsonb_set(v_t -> 0, '{lines,0,valid_to}', '"2027-02-30"')),
    ('a line with a valid_from that is not text', 'not a YYYY-MM-DD calendar date',
       jsonb_set(v_t -> 0, '{lines,0,valid_from}', '20261201'))) t(what, says, tariff)
  loop
    begin
      perform pg_temp.new_import('0e361000-0000-4000-8000-0000000000a1', jsonb_build_array(r.tariff), '[]', repeat('e', 64));
      insert into create_failures values (format('create_rate_import accepted %s', r.what));
    exception when check_violation then
      if strpos(sqlerrm, r.says) = 0 then
        insert into create_failures values (format('%s was refused without saying %L: %s', r.what, r.says, sqlerrm));
      end if;
    end;
  end loop;
  -- the reconciliation is the contract's object, or the import is refused with an error that says so (P2a review)
  for r in select * from (values
    ('the 0036 flat totals',                   '{"source_rows":1,"mapped":1,"skipped":0,"rejected":0,"lines":1}'::jsonb),
    ('an empty object',                        '{}'::jsonb),
    ('an array of tables',                     (pg_temp.recon() -> 'tables')),
    ('tables without totals',                  pg_temp.recon() - 'totals'),
    ('totals without tables',                  pg_temp.recon() - 'tables'),
    ('tables that are not an array',           jsonb_set(pg_temp.recon(), '{tables}', '{"Rates":1}')),
    ('a table that is not an object',          jsonb_set(pg_temp.recon(), '{tables}', '[1]')),
    ('totals without lines',                   pg_temp.recon() #- '{totals,lines}'),
    ('a count given as text',                  jsonb_set(pg_temp.recon(), '{totals,mapped}', '"1"')),
    ('a negative count',                       jsonb_set(pg_temp.recon(), '{totals,skipped}', '-1')),
    ('a fractional count',                     jsonb_set(pg_temp.recon(), '{totals,rejected}', '0.5'))) t(what, recon)
  loop
    begin
      perform pg_temp.new_import('0e361000-0000-4000-8000-0000000000a1', v_t, '[]', repeat('e', 64), p_recon => r.recon);
      insert into create_failures values (format('create_rate_import accepted a reconciliation of %s', r.what));
    exception when check_violation then
      if sqlerrm not like '%reconciliation must be%tables%totals%' then
        insert into create_failures values (format('a reconciliation of %s was refused without saying why: %s', r.what, sqlerrm));
      end if;
    end;
  end loop;
  if (select count(*) from public.rate_imports) <> v_before then
    insert into create_failures values ('a refused create_rate_import wrote an import');
  end if;

  -- the mapping is stored once; the same id + version with another spec is refused
  begin
    perform pg_temp.new_import('0e361000-0000-4000-8000-0000000000a1', v_t, '[]', repeat('f', 64), '{"mapping":"proof/air","version":1,"changed":true}');
    insert into create_failures values ('a different spec under an existing mapping version was accepted');
  exception when check_violation then null;
  end;
  if (select count(*) from public.rate_mappings where tenant_id = '0e361000-0000-4000-8000-0000000000a1') <> 1 then
    insert into create_failures values ('the mapping was not stored exactly once');
  end if;

  -- idempotent: an identical call returns the same import
  if pg_temp.new_import('0e361000-0000-4000-8000-0000000000a1', v_t) is distinct from (select id from created where k = 'clean') then
    insert into create_failures values ('an identical create_rate_import call created a second import');
  end if;
end $$;

-- ── 3b. provenance (0038): stored with the import through the new overload; the 0036 signature stores {} ──
do $$
declare a uuid := '0e361000-0000-4000-8000-0000000000a1';
        v_t jsonb := jsonb_build_array(pg_temp.tariff(a, 'air', 'v1', '2026-12-01', '2027-02-28'));
        v_prov jsonb := '{"file":"proof.xlsx","lines":[{"line_id":"air:l1","tariff_id":"air","cell":"Rates!B2","charges":{"AF":"Rates!F2"},"included":["THC"]}]}';
        r record; v_before int;
begin
  insert into created values ('prov', pg_temp.new_import_p(a, v_t, v_prov, repeat('8', 64)));
  if (select provenance from public.rate_imports where id = (select id from created where k = 'prov')) is distinct from v_prov then
    insert into create_failures values ('the import does not hold the provenance it was created with');
  end if;
  if (select provenance from public.rate_imports where id = (select id from created where k = 'clean')) is distinct from '{}'::jsonb then
    insert into create_failures values ('an import created through the 0036 signature does not hold an empty provenance');
  end if;
  if pg_temp.new_import_p(a, v_t, v_prov, repeat('8', 64)) is distinct from (select id from created where k = 'prov') then
    insert into create_failures values ('an identical call with provenance created a second import');
  end if;

  v_before := (select count(*) from public.rate_imports);
  for r in select * from (values
    ('a provenance that is not an object',       '[]'::jsonb),
    ('no provenance (null)',                      null::jsonb),
    ('a provenance that already names a reviewer', v_prov || '{"reviewer":{"valid_to":"2027-12-31"}}'),
    ('provenance lines that are not an array',    '{"lines":{"air:l1":"Rates!B2"}}'::jsonb),
    ('a provenance line without a line id',       '{"lines":[{"tariff_id":"air","cell":"Rates!B2"}]}'::jsonb),
    ('a provenance line of a tariff not in the import', '{"lines":[{"line_id":"air:l1","tariff_id":"sea","cell":"Rates!B2"}]}'::jsonb),
    ('a provenance line naming no line of its tariff',  '{"lines":[{"line_id":"air:l9","tariff_id":"air","cell":"Rates!B9"}]}'::jsonb),
    ('two provenance entries for one line',       '{"lines":[{"line_id":"air:l1","tariff_id":"air"},{"line_id":"air:l1","tariff_id":"air"}]}'::jsonb)) t(what, prov)
  loop
    begin
      perform pg_temp.new_import_p(a, v_t, r.prov, repeat('9', 64));
      insert into create_failures values (format('create_rate_import accepted %s', r.what));
    exception when check_violation then
      if sqlerrm not like '%provenance%' then
        insert into create_failures values (format('%s was refused without naming the provenance: %s', r.what, sqlerrm));
      end if;
    end;
  end loop;
  if (select count(*) from public.rate_imports) <> v_before then
    insert into create_failures values ('a refused provenance wrote an import');
  end if;
end $$;
reset role;

-- ── 4. diff_hash is the database's own hash of the stored diff; nothing is born activated ──
do $$
begin
  if exists (select 1 from public.rate_imports
              where tenant_id = '0e361000-0000-4000-8000-0000000000a1'
                and diff_hash is distinct from encode(sha256(jsonb_send(diff)), 'hex')) then
    insert into create_failures values ('diff_hash is not sha256 of the stored diff');
  end if;
  begin
    insert into public.rate_imports (tenant_id, file_sha256, file_name, mapping_id, mapping_version, status, issues, reconciliation, tariffs, diff, created_by)
    values ('0e361000-0000-4000-8000-0000000000a1', repeat('9', 64), 'x.xlsx', 'proof/air', 1, 'activated', '[]', '{}', '[]', '{}', 'owner');
    insert into create_failures values ('an import was born activated');
  exception when check_violation then null;
  end;
  begin
    insert into public.rate_imports (tenant_id, file_sha256, file_name, mapping_id, mapping_version, status, issues, reconciliation, tariffs, diff, created_by)
    values ('0e361000-0000-4000-8000-0000000000a1', repeat('9', 64), 'x.xlsx', 'proof/air', 1, 'ready', '[{"code":"INGEST_UNKNOWN_PLACE","severity":"block"}]', '{}', '[]', '{}', 'owner');
    insert into create_failures values ('an import with a blocking issue was born ready');
  exception when check_violation then null;
  end;
end $$;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from create_failures;
  if v_fail is not null then
    raise exception E'P2A CREATE FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'PASS: create_rate_import is service_role-only, decides blocked/ready from the issues, refuses malformed input, keeps mappings versioned, is idempotent; diff_hash is the DB''s own' as result;
