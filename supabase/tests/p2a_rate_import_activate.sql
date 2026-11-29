-- P2a B1 (migrations 0036, 0038): activate_rate_import — a human reviewer's act, and the only path to snapshots.
-- Proves: service_role cannot activate; a caller without auth.uid() cannot; a reviewer of another tenant
-- cannot; a blocked import cannot; a missing or partial warning acknowledgement is refused; a
-- reviewer_valid_to is refused unless the import's blocker is INGEST_UFN; a refused call writes nothing.
-- The accepted activation writes one active snapshot per tariff (content_hash = the DB's sha256 of the
-- stored tariff), records the reviewer on the import and confirms its mapping, and writes ONE audit row
-- (actor snapshot, import id, the acknowledged codes). A second call returns the same result and writes
-- nothing. 0042: the import row keeps the full record (its diff_hash and each snapshot's hashes); the return
-- value and the audit row are its hash-free copy (rate_activation_public) — no hash over an amount-bearing
-- document reaches a member. INGEST_UFN: the reviewer's end date (valid_from ≤ it ≤ valid_from + 400 days) is
-- stored as theirs on the snapshot and the import. 0038: it fills valid_to on each open-ended tariff and
-- on each of its lines that has none — a tariff that states its end keeps it — so every snapshot keeps
-- loadTariff's validity rules (a date a line would outlast, or that ends a line before it starts, is
-- refused); it is refused when it would fill nothing; INGEST_NO_VALIDITY is never resolved by it; it is
-- attributed to the reviewer on the snapshot (reviewer_valid_to, provenance.reviewer) and in the audit
-- row; each snapshot carries its own lines' provenance. 0039: the snapshot's tariff is the import's without
-- its canonical_hash (stored beside it: p2a_rate_canonical_hash.sql). Failures are collected and raised
-- together. Rolls back.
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

-- (with a canonical_hash when it states its end — any 64-hex here; the producer stores loadTariff's: 0039)
create function pg_temp.tariff(p_tenant uuid, p_id text, p_version text, p_from text, p_to text, p_mode text default 'AIR')
returns jsonb language sql immutable as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', p_id, 'tenant_id', p_tenant::text, 'version', p_version, 'source', jsonb_build_object('kind', 'sheet', 'ref', 'proof'),
    'valid_from', p_from, 'valid_to', p_to, 'port_groups', '{}'::jsonb,
    'canonical_hash', case when p_to is not null then encode(sha256(convert_to(p_tenant::text || p_id || p_version, 'UTF8')), 'hex') end,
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
-- each import below is its own supplier sheet (mapping id), so no activation here supersedes another's (0038)
create function pg_temp.new_import(p_tenant uuid, p_tariffs jsonb, p_issues jsonb, p_sha text, p_mapping text default 'proof/air')
returns uuid language sql as $$
  select public.create_rate_import(p_tenant, p_sha, 'proof.xlsx', p_mapping, 1, jsonb_build_object('mapping', p_mapping, 'version', 1),
    'fp-proof', p_issues, '{"tables":[{"sheet":"Rates","table":1,"data_rows":2,"mapped":2,"skipped":0,"rejected":0,"lines":2,"skipped_by_reason":{},"rejected_by_code":{},"balanced":true}],"totals":{"mapped":2,"skipped":0,"rejected":0,"lines":2}}'::jsonb, p_tariffs,
    '{"added":[{"key":"AIR AMS JFK AF"}],"removed":[],"changed":[]}'::jsonb, 'proof')
$$;
-- a tariff with its first line's validity set (null leaves it absent)
create function pg_temp.with_line(p_tariff jsonb, p_from text, p_to text) returns jsonb language sql immutable as $$
  select jsonb_set(p_tariff, '{lines,0}', jsonb_strip_nulls((p_tariff -> 'lines' -> 0) || jsonb_build_object('valid_from', p_from, 'valid_to', p_to)))
$$;

set local role service_role;
do $$
declare a uuid := '0e362000-0000-4000-8000-0000000000a1';
        ufn jsonb := '[{"code":"INGEST_UFN","severity":"block","cell":"Rates!A2","message":"valid until further notice"}]';
        nov jsonb := '[{"code":"INGEST_NO_VALIDITY","severity":"block","cell":"Rates!A3","message":"no validity start"}]';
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
    ufn, repeat('c', 64), 'proof/ufn'));
  -- INGEST_UFN (0038): the reviewer's date fills only what is open-ended, and the snapshot must load
  insert into imp values ('mixed', pg_temp.new_import(a, jsonb_build_array(pg_temp.tariff(a, 'mix-open', 'v1', '2026-12-01', null),
    pg_temp.with_line(pg_temp.tariff(a, 'mix-closed', 'v1', '2026-12-01', '2027-01-31'), null, '2027-01-15')), ufn, repeat('d', 64), 'proof/mixed'));
  insert into imp values ('ufn400', pg_temp.new_import(a, jsonb_build_array(pg_temp.tariff(a, 'ufn400', 'v1', '2026-12-01', null)),
    ufn, repeat('e', 64), 'proof/ufn400'));
  -- an open-ended tariff with a closed line (its own end, before the reviewer's date) and an open one
  insert into imp values ('two', pg_temp.new_import(a, jsonb_build_array(jsonb_set(pg_temp.tariff(a, 'two', 'v1', '2026-12-01', null), '{lines}',
    (pg_temp.tariff(a, 'two', 'v1', '2026-12-01', null) -> 'lines')
      || jsonb_build_array(jsonb_set(pg_temp.tariff(a, 'two', 'v1', '2026-12-01', null) -> 'lines' -> 0, '{id}', '"two:l2"') || '{"valid_to":"2027-01-15"}'))),
    ufn, repeat('5', 64), 'proof/two'));
  insert into imp values ('line_late', pg_temp.new_import(a,
    jsonb_build_array(pg_temp.with_line(pg_temp.tariff(a, 'late', 'v1', '2026-12-01', null), null, '2027-06-30')), ufn, repeat('f', 64), 'proof/late'));
  insert into imp values ('line_start', pg_temp.new_import(a,
    jsonb_build_array(pg_temp.with_line(pg_temp.tariff(a, 'start', 'v1', '2026-12-01', null), '2027-03-01', null)), ufn, repeat('1', 64), 'proof/start'));
  insert into imp values ('ufn_none', pg_temp.new_import(a, jsonb_build_array(pg_temp.tariff(a, 'none', 'v1', '2026-12-01', '2027-02-28')),
    ufn, repeat('2', 64), 'proof/none'));
  insert into imp values ('ufn_nov', pg_temp.new_import(a, jsonb_build_array(pg_temp.tariff(a, 'nov', 'v1', '2026-12-01', null)),
    ufn || nov, repeat('3', 64), 'proof/nov'));
  insert into imp values ('nov', pg_temp.new_import(a, jsonb_build_array(pg_temp.tariff(a, 'nov2', 'v1', '2026-12-01', '2027-02-28')),
    nov, repeat('4', 64), 'proof/nov2'));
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
  -- INGEST_UFN (0038): the date must make a loadable snapshot, and resolves nothing but INGEST_UFN
  for r in select * from (values
    ('a line that would outlast its tariff',      'line_late',  '2027-02-28'::date, 'ends (2027-06-30) after the reviewer end date 2027-02-28'),
    ('a line that would end before it starts',    'line_start', '2027-02-28'::date, 'starts (2027-03-01) after the reviewer end date 2027-02-28'),
    ('an end date that fills nothing',            'ufn_none',   '2027-02-28'::date, 'no tariff of'),
    ('INGEST_NO_VALIDITY beside INGEST_UFN',      'ufn_nov',    '2027-02-28'::date, 'blocked by INGEST_NO_VALIDITY'),
    ('INGEST_NO_VALIDITY alone',                  'nov',        '2027-02-28'::date, 'resolves INGEST_UFN only'),
    ('INGEST_UFN without the reviewer''s date',   'mixed',      null::date,         'INGEST_UFN needs the reviewer''s end date'),
    ('the end date before the open tariff starts', 'mixed',     '2026-11-30'::date, 'before tariff mix-open''s valid_from 2026-12-01'),
    ('an end date 401 days after valid_from',      'ufn400',    '2028-01-06'::date, 'more than 400 days after tariff ufn400''s valid_from 2026-12-01')) t(what, k, valid_to, says)
  loop
    begin
      perform public.activate_rate_import((select id from imp where imp.k = r.k), null, r.valid_to);
      insert into act_failures values (format('activation accepted %s', r.what));
    exception when check_violation then
      if strpos(sqlerrm, r.says) = 0 then
        insert into act_failures values (format('%s was refused without saying %L: %s', r.what, r.says, sqlerrm));
      end if;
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
  insert into res values ('mixed', public.activate_rate_import((select id from imp where k = 'mixed'), null, '2027-03-31'));
  insert into res values ('ufn400', public.activate_rate_import((select id from imp where k = 'ufn400'), null, '2028-01-05'));
  insert into res values ('two', public.activate_rate_import((select id from imp where k = 'two'), null, '2027-02-28'));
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
  if public.rate_activation_public(v_imp.activation) is distinct from v_first
     or v_imp.activation ->> 'diff_hash' is distinct from v_imp.diff_hash
     or not jsonb_path_exists(v_imp.activation, '$.snapshots[*].content_hash') then
    insert into act_failures values ('the import does not hold the full activation record whose hash-free copy it returned');
  end if;
  if (select r from res where k = 'second') is distinct from v_first then
    insert into act_failures values ('a second activation returned a different result');
  end if;
  if jsonb_array_length(v_first -> 'snapshots') <> 2 or v_first ? 'diff_hash' or jsonb_path_exists(v_first, '$.snapshots[*].content_hash')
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
                     or tariff is distinct from (select t - 'canonical_hash' from jsonb_array_elements(v_imp.tariffs) t where t ->> 'id' = tariff_id))) then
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
     or v_audit.detail ? 'diff_hash' or jsonb_path_exists(v_audit.detail, '$.snapshots[*].content_hash')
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

-- ── 7. INGEST_UFN (0038): the filled snapshot loads, and the date is the reviewer's ──
do $$
declare s public.tariff_snapshots; v_audit jsonb; r record;
begin
  -- the filled tariff and every line that had no end now end on the reviewer's date
  select * into s from public.tariff_snapshots where tariff_id = 'ufn';
  if s.tariff ->> 'valid_to' is distinct from '2027-02-28'
     or exists (select 1 from jsonb_array_elements(s.tariff -> 'lines') l where l ->> 'valid_to' is distinct from '2027-02-28') then
    insert into act_failures values (format('the UFN snapshot''s tariff or a line does not end on the reviewer''s date: %s', s.tariff));
  end if;
  -- what loadTariff checks of validity holds on every snapshot (evals/live-rates.ts runs loadTariff itself):
  -- valid_from ≤ valid_to on the tariff and on each line (a line's missing date is the tariff's), and each
  -- line's validity inside its tariff's
  for r in
    select t.tariff_id, l ->> 'id' as line
      from public.tariff_snapshots t cross join lateral jsonb_array_elements(t.tariff -> 'lines') l
     where t.tenant_id = '0e362000-0000-4000-8000-0000000000a1'
       and (t.tariff ->> 'valid_to' is null or (t.tariff ->> 'valid_to')::date < (t.tariff ->> 'valid_from')::date
            or coalesce(l ->> 'valid_to', t.tariff ->> 'valid_to')::date < coalesce(l ->> 'valid_from', t.tariff ->> 'valid_from')::date
            or coalesce(l ->> 'valid_from', t.tariff ->> 'valid_from')::date < (t.tariff ->> 'valid_from')::date
            or coalesce(l ->> 'valid_to', t.tariff ->> 'valid_to')::date > (t.tariff ->> 'valid_to')::date)
  loop
    insert into act_failures values (format('snapshot %s line %s would not load: its validity is out of order', r.tariff_id, r.line));
  end loop;
  -- recorded as the reviewer's: on the snapshot (column + provenance) and per snapshot in the audit row
  if s.reviewer_valid_to is distinct from '2027-02-28'
     or s.provenance -> 'reviewer' ->> 'valid_to' is distinct from '2027-02-28'
     or (s.provenance -> 'reviewer' ->> 'by')::uuid is distinct from '1e362000-0000-4000-8000-0000000000a1'
     or s.provenance -> 'reviewer' ->> 'by_email' is distinct from 'act36a@test.local'
     or (s.provenance -> 'reviewer' ->> 'at')::timestamptz is distinct from s.activated_at
     or s.provenance -> 'reviewer' -> 'lines' is distinct from '["ufn:l1"]'::jsonb then
    insert into act_failures values (format('the UFN snapshot does not attribute its end date to the reviewer: %s / %s', s.reviewer_valid_to, s.provenance));
  end if;
  v_audit := (select detail from public.audit_log where event = 'rate_import_activated' and detail ->> 'import_id' = s.import_id::text);
  if v_audit -> 'snapshots' -> 0 ->> 'reviewer_valid_to' is distinct from '2027-02-28' then
    insert into act_failures values (format('the audit row does not name the reviewer''s date on the snapshot: %s', v_audit -> 'snapshots'));
  end if;

  -- a tariff that states its end keeps it (and its lines theirs); only the open one takes the reviewer's date
  select * into s from public.tariff_snapshots where tariff_id = 'mix-closed';
  if s.valid_to <> '2027-01-31' or s.tariff ->> 'valid_to' is distinct from '2027-01-31' or s.reviewer_valid_to is not null
     or s.tariff -> 'lines' -> 0 ->> 'valid_to' is distinct from '2027-01-15' or s.provenance ? 'reviewer' then
    insert into act_failures values (format('a tariff with a stated end took the reviewer''s date: %s ends %s (reviewer %s)', s.tariff_id, s.valid_to, s.reviewer_valid_to));
  end if;
  select * into s from public.tariff_snapshots where tariff_id = 'mix-open';
  if s.valid_to <> '2027-03-31' or s.reviewer_valid_to is distinct from '2027-03-31' then
    insert into act_failures values (format('the open tariff of a mixed import ends %s (reviewer %s), not on the reviewer''s date', s.valid_to, s.reviewer_valid_to));
  end if;
  -- in an open-ended tariff, a line with its own end keeps it; only the line without one takes the reviewer's
  -- date (a closed line ending after that date is refused above: the tariff is never extended past it)
  select * into s from public.tariff_snapshots where tariff_id = 'two';
  if s.valid_to <> '2027-02-28' or s.tariff -> 'lines' -> 0 ->> 'valid_to' is distinct from '2027-02-28'
     or s.tariff -> 'lines' -> 1 ->> 'valid_to' is distinct from '2027-01-15'
     or s.provenance -> 'reviewer' -> 'lines' is distinct from '["two:l1"]'::jsonb then
    insert into act_failures values (format('a closed line of an open-ended tariff did not keep its end: %s / %s', s.tariff -> 'lines', s.provenance -> 'reviewer'));
  end if;
  -- the 400-day bound is inclusive
  if (select valid_to from public.tariff_snapshots where tariff_id = 'ufn400') is distinct from '2028-01-05' then
    insert into act_failures values ('an end date exactly 400 days after valid_from was not accepted');
  end if;
  -- a non-UFN activation records no reviewer date
  if exists (select 1 from public.tariff_snapshots where tariff_id in ('air', 'ltl') and (reviewer_valid_to is not null or provenance ? 'reviewer')) then
    insert into act_failures values ('a snapshot whose sheet stated its end records a reviewer end date');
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
