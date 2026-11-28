-- P2a B1 (migration 0036): activate_rate_import — a human reviewer's act, and the only path to snapshots.
-- Proves: service_role cannot activate; a caller without auth.uid() cannot; a reviewer of another tenant
-- cannot; a blocked import cannot; a missing or partial warning acknowledgement is refused; a
-- reviewer_valid_to is refused unless the import's blocker is INGEST_UFN; a refused call writes nothing.
-- The accepted activation writes one active snapshot per tariff (content_hash = the DB's sha256 of the
-- stored tariff), records the reviewer on the import and confirms its mapping, and writes ONE audit row
-- (actor snapshot, import id, diff_hash, the acknowledged codes). A second call returns the same result
-- and writes nothing. INGEST_UFN: the reviewer's end date (valid_from ≤ it ≤ valid_from + 400 days) is
-- stored as theirs on the snapshot and the import. Failures are collected and raised together. Rolls back.
begin;

create temp table act_failures (msg text) on commit drop;
create temp table imp (k text primary key, id uuid) on commit drop;
create temp table res (k text primary key, r jsonb) on commit drop;
grant insert, select on act_failures, imp, res to authenticated, service_role;

insert into public.tenants (id, name) values
  ('0e362000-0000-4000-8000-0000000000a1','P2a Activate Tenant A'),
  ('0e362000-0000-4000-8000-0000000000b1','P2a Activate Tenant B');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000','1e362000-0000-4000-8000-0000000000a1','authenticated','authenticated','act36a@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000','1e362000-0000-4000-8000-0000000000b1','authenticated','authenticated','act36b@test.local', now(), now());
insert into public.profiles (user_id, tenant_id) values
  ('1e362000-0000-4000-8000-0000000000a1','0e362000-0000-4000-8000-0000000000a1'),
  ('1e362000-0000-4000-8000-0000000000b1','0e362000-0000-4000-8000-0000000000b1');

create function pg_temp.tariff(p_tenant uuid, p_id text, p_version text, p_from text, p_to text, p_mode text default 'AIR')
returns jsonb language sql immutable as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', p_id, 'tenant_id', p_tenant::text, 'version', p_version, 'source', jsonb_build_object('kind', 'sheet', 'ref', 'proof'),
    'valid_from', p_from, 'valid_to', p_to, 'port_groups', '{}'::jsonb,
    'lines', jsonb_build_array(jsonb_build_object('id', p_id || ':l1', 'offer_id', 'o1', 'mode', p_mode, 'carrier', 'Proof Carrier',
      'origin', jsonb_build_object('iata', 'AMS'), 'destination', jsonb_build_object('iata', 'JFK'), 'priority', 0,
      'price_kind', 'BUY', 'source_ref', 'proof!A1',
      'charges', jsonb_build_array(jsonb_build_object('id', 'AF', 'code', 'AF', 'description', 'Freight',
        'category', 'FREIGHT', 'basis', 'PER_KG_CHARGEABLE', 'rate', '2.50', 'currency', 'EUR'))))))
$$;
-- 0038: an import with its provenance (per-line source cells, included charge codes)
create function pg_temp.new_import_p(p_tenant uuid, p_tariffs jsonb, p_issues jsonb, p_sha text, p_provenance jsonb)
returns uuid language sql as $$
  select public.create_rate_import(p_tenant, p_sha, 'proof.xlsx', 'proof/air', 1, '{"mapping":"proof/air","version":1}'::jsonb,
    'fp-proof', p_issues, '{"tables":[{"sheet":"Rates","table":1,"data_rows":2,"mapped":2,"skipped":0,"rejected":0,"lines":2,"skipped_by_reason":{},"rejected_by_code":{},"balanced":true}],"totals":{"mapped":2,"skipped":0,"rejected":0,"lines":2}}'::jsonb,
    p_tariffs, '{"added":[{"key":"AIR AMS JFK AF"}],"removed":[],"changed":[]}'::jsonb, 'proof', p_provenance)
$$;
create function pg_temp.new_import(p_tenant uuid, p_tariffs jsonb, p_issues jsonb, p_sha text)
returns uuid language sql as $$
  select public.create_rate_import(p_tenant, p_sha, 'proof.xlsx', 'proof/air', 1, '{"mapping":"proof/air","version":1}'::jsonb,
    'fp-proof', p_issues, '{"tables":[{"sheet":"Rates","table":1,"data_rows":2,"mapped":2,"skipped":0,"rejected":0,"lines":2,"skipped_by_reason":{},"rejected_by_code":{},"balanced":true}],"totals":{"mapped":2,"skipped":0,"rejected":0,"lines":2}}'::jsonb, p_tariffs,
    '{"added":[{"key":"AIR AMS JFK AF"}],"removed":[],"changed":[]}'::jsonb, 'proof')
$$;

set local role service_role;
do $$
declare a uuid := '0e362000-0000-4000-8000-0000000000a1';
begin
  insert into imp values ('ready', pg_temp.new_import_p(a,
    jsonb_build_array(pg_temp.tariff(a, 'air', 'v1', '2026-12-01', '2027-02-28'), pg_temp.tariff(a, 'ltl', 'v1', '2026-12-01', '2027-02-28', 'LTL')),
    '[{"code":"INGEST_HIDDEN_COLUMN_IGNORED","severity":"warn","cell":"Rates!K1"},{"code":"INGEST_NOTE_WITH_AMOUNT","severity":"warn","cell":"Rates!A14"}]',
    repeat('a', 64),
    '{"file":"proof.xlsx","lines":[{"line_id":"air:l1","tariff_id":"air","cell":"Rates!B2","charges":{"AF":"Rates!F2"},"included":["THC"]},
                                   {"line_id":"ltl:l1","tariff_id":"ltl","cell":"Rates!B3","charges":{"AF":"Rates!F3"},"included":[]}]}'));
  insert into imp values ('blocked', pg_temp.new_import(a, jsonb_build_array(pg_temp.tariff(a, 'blk', 'v1', '2026-12-01', '2027-02-28')),
    '[{"code":"INGEST_UNKNOWN_PLACE","severity":"block","cell":"Rates!B7"}]', repeat('b', 64)));
  insert into imp values ('ufn', pg_temp.new_import(a, jsonb_build_array(pg_temp.tariff(a, 'ufn', 'v1', '2026-12-01', null)),
    '[{"code":"INGEST_UFN","severity":"block","cell":"Rates!A2"}]', repeat('c', 64)));
end $$;

-- ── 1. service_role cannot activate ──
do $$
begin
  perform public.activate_rate_import((select id from imp where k = 'ready'), array['INGEST_HIDDEN_COLUMN_IGNORED','INGEST_NOTE_WITH_AMOUNT']);
  insert into act_failures values ('service_role activated an import');
exception when insufficient_privilege then null;
end $$;
reset role;

-- ── 2. no auth.uid() → refused ──
set local role authenticated;
do $$
begin
  perform public.activate_rate_import((select id from imp where k = 'ready'), array['INGEST_HIDDEN_COLUMN_IGNORED','INGEST_NOTE_WITH_AMOUNT']);
  insert into act_failures values ('an activation without an authenticated user was accepted');
exception when check_violation then null;
end $$;

-- ── 3. a reviewer of another tenant cannot ──
select set_config('request.jwt.claims', '{"sub":"1e362000-0000-4000-8000-0000000000b1"}', true);
do $$
begin
  perform public.activate_rate_import((select id from imp where k = 'ready'), array['INGEST_HIDDEN_COLUMN_IGNORED','INGEST_NOTE_WITH_AMOUNT']);
  insert into act_failures values ('a reviewer of another tenant activated the import');
exception when check_violation then null;
end $$;

-- ── 4. tenant A's reviewer: blocked, unacknowledged, partly acknowledged, misplaced end date → refused ──
select set_config('request.jwt.claims', '{"sub":"1e362000-0000-4000-8000-0000000000a1"}', true);
do $$
declare r record;
begin
  for r in select * from (values
    ('a blocked import',                         'blocked', null::text[],                                                     null::date),
    ('no acknowledgement of two warnings',       'ready',   null::text[],                                                     null::date),
    ('an empty acknowledgement',                 'ready',   array[]::text[],                                                  null::date),
    ('one of two warnings acknowledged',         'ready',   array['INGEST_HIDDEN_COLUMN_IGNORED'],                            null::date),
    ('a reviewer end date on a stated validity', 'ready',   array['INGEST_HIDDEN_COLUMN_IGNORED','INGEST_NOTE_WITH_AMOUNT'], '2027-01-31'::date),
    ('INGEST_UFN without a reviewer end date',   'ufn',     null::text[],                                                     null::date),
    ('a reviewer end date over 400 days',        'ufn',     null::text[],                                                     '2028-01-06'::date),
    ('a reviewer end date before valid_from',    'ufn',     null::text[],                                                     '2026-11-30'::date)) t(what, k, codes, valid_to)
  loop
    begin
      perform public.activate_rate_import((select id from imp where imp.k = r.k), r.codes, r.valid_to);
      insert into act_failures values (format('activation accepted %s', r.what));
    exception when check_violation then null;
    end;
  end loop;
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

do $$
begin
  if exists (select 1 from public.tariff_snapshots where tenant_id = '0e362000-0000-4000-8000-0000000000a1')
     or exists (select 1 from public.rate_imports where tenant_id = '0e362000-0000-4000-8000-0000000000a1' and status not in ('ready', 'blocked'))
     or exists (select 1 from public.audit_log where tenant_id = '0e362000-0000-4000-8000-0000000000a1') then
    insert into act_failures values ('a refused activation wrote a snapshot, a status or an audit row');
  end if;
end $$;

-- ── 5. the accepted activation (an extra, unrelated code is not recorded) ──
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e362000-0000-4000-8000-0000000000a1"}', true);
do $$
begin
  insert into res values ('first', public.activate_rate_import((select id from imp where k = 'ready'),
    array['INGEST_NOTE_WITH_AMOUNT','INGEST_HIDDEN_COLUMN_IGNORED','INGEST_RATE_JUMP']));
  -- ── 6. a second call (other acknowledgements even) returns the same result and writes nothing ──
  insert into res values ('second', public.activate_rate_import((select id from imp where k = 'ready'), array[]::text[]));
  insert into res values ('ufn', public.activate_rate_import((select id from imp where k = 'ufn'), null, '2027-02-28'));
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

do $$
declare v_imp public.rate_imports; v_first jsonb := (select r from res where k = 'first'); a uuid := '0e362000-0000-4000-8000-0000000000a1';
        v_audit public.audit_log; v_n int;
begin
  select * into v_imp from public.rate_imports where id = (select id from imp where k = 'ready');
  if v_imp.status <> 'activated' or v_imp.activated_by is distinct from '1e362000-0000-4000-8000-0000000000a1'
     or v_imp.activated_by_email is distinct from 'act36a@test.local' or v_imp.activated_at is null then
    insert into act_failures values (format('the import does not record its reviewer (status %s, by %s)', v_imp.status, v_imp.activated_by));
  end if;
  if v_imp.acknowledged_warning_codes is distinct from array['INGEST_HIDDEN_COLUMN_IGNORED','INGEST_NOTE_WITH_AMOUNT'] then
    insert into act_failures values (format('acknowledged codes recorded as %s (expected the two warnings, sorted)', v_imp.acknowledged_warning_codes));
  end if;
  if v_imp.activation is distinct from v_first then
    insert into act_failures values ('the import does not hold the activation result it returned');
  end if;
  if (select r from res where k = 'second') is distinct from v_first then
    insert into act_failures values ('a second activation returned a different result');
  end if;
  if jsonb_array_length(v_first -> 'snapshots') <> 2 or v_first ->> 'diff_hash' is distinct from v_imp.diff_hash
     or (v_first ->> 'import_id')::uuid is distinct from v_imp.id then
    insert into act_failures values (format('activation result %s', v_first));
  end if;

  select count(*) into v_n from public.tariff_snapshots where import_id = v_imp.id and status = 'active';
  if v_n <> 2 then insert into act_failures values (format('%s active snapshots (expected 2)', v_n)); end if;
  if exists (select 1 from public.tariff_snapshots
              where import_id = v_imp.id
                and (content_hash is distinct from encode(sha256(jsonb_send(tariff)), 'hex')
                     or activated_by is distinct from '1e362000-0000-4000-8000-0000000000a1'
                     or valid_from <> '2026-12-01' or valid_to <> '2027-02-28'
                     or modes is distinct from case tariff_id when 'air' then array['AIR'] else array['LTL'] end
                     or tariff is distinct from (select t from jsonb_array_elements(v_imp.tariffs) t where t ->> 'id' = tariff_id))) then
    insert into act_failures values ('a snapshot does not hold the import''s tariff, its hash, dates, modes or reviewer');
  end if;
  -- 0038: each snapshot carries the import's provenance for its own lines (so a receipt links a priced line to its cell)
  if (select provenance from public.tariff_snapshots where import_id = v_imp.id and tariff_id = 'air')
       is distinct from '{"file":"proof.xlsx","lines":[{"line_id":"air:l1","tariff_id":"air","cell":"Rates!B2","charges":{"AF":"Rates!F2"},"included":["THC"]}]}'::jsonb
     or (select provenance from public.tariff_snapshots where import_id = v_imp.id and tariff_id = 'ltl')
       is distinct from '{"file":"proof.xlsx","lines":[{"line_id":"ltl:l1","tariff_id":"ltl","cell":"Rates!B3","charges":{"AF":"Rates!F3"},"included":[]}]}'::jsonb then
    insert into act_failures values (format('the snapshots do not carry their own lines'' provenance: %s',
      (select jsonb_object_agg(tariff_id, provenance) from public.tariff_snapshots where import_id = v_imp.id)));
  end if;
  if (select confirmed_by from public.rate_mappings where tenant_id = a and mapping_id = 'proof/air' and version = 1)
     is distinct from '1e362000-0000-4000-8000-0000000000a1' then
    insert into act_failures values ('the activating reviewer did not confirm the mapping');
  end if;

  select count(*) into v_n from public.audit_log where tenant_id = a and event = 'rate_import_activated' and detail ->> 'import_id' = v_imp.id::text;
  if v_n <> 1 then insert into act_failures values (format('%s audit rows for the activation (expected exactly 1)', v_n)); end if;
  select * into v_audit from public.audit_log where tenant_id = a and event = 'rate_import_activated' and detail ->> 'import_id' = v_imp.id::text;
  if v_audit.actor_type <> 'user' or v_audit.actor_uid is distinct from '1e362000-0000-4000-8000-0000000000a1'
     or v_audit.actor_email is distinct from 'act36a@test.local'
     or v_audit.detail ->> 'diff_hash' is distinct from v_imp.diff_hash
     or v_audit.detail -> 'acknowledged_warning_codes' is distinct from '["INGEST_HIDDEN_COLUMN_IGNORED","INGEST_NOTE_WITH_AMOUNT"]'::jsonb
     or v_audit.detail ->> 'file_sha256' is distinct from v_imp.file_sha256
     or jsonb_array_length(v_audit.detail -> 'snapshots') <> 2 then
    insert into act_failures values (format('audit row %s / %s', v_audit.actor_uid, v_audit.detail));
  end if;

  -- INGEST_UFN: the reviewer's end date is the snapshot's and is recorded as theirs
  select * into v_imp from public.rate_imports where id = (select id from imp where k = 'ufn');
  if v_imp.status <> 'activated' or v_imp.reviewer_valid_to is distinct from '2027-02-28' then
    insert into act_failures values (format('the UFN import is %s with reviewer_valid_to %s', v_imp.status, v_imp.reviewer_valid_to));
  end if;
  if not exists (select 1 from public.tariff_snapshots
                  where import_id = v_imp.id and status = 'active' and valid_to = '2027-02-28' and tariff ->> 'valid_to' = '2027-02-28') then
    insert into act_failures values ('the UFN snapshot does not end on the reviewer''s date');
  end if;
  if (select detail ->> 'reviewer_valid_to' from public.audit_log where event = 'rate_import_activated' and detail ->> 'import_id' = v_imp.id::text)
     is distinct from '2027-02-28' then
    insert into act_failures values ('the audit row does not record the reviewer''s end date');
  end if;
end $$;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from act_failures;
  if v_fail is not null then
    raise exception E'P2A ACTIVATE FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'PASS: only an authenticated same-tenant reviewer activates a non-blocked, fully acknowledged import; idempotent; snapshots, reviewer, mapping confirmation and one audit row recorded; UFN end date is the reviewer''s' as result;
