-- Dashboard Stage 2 (migration 0042): the rate pages' read path — rate_import_list, rate_import_report,
-- rate_snapshot_list and rate_imports_pending — and the narrowing of the direct table reads.
-- Proves:
--   * no amount ever comes back: no forbidden key at any depth of any output, every key from the allowlist, and none
--     of the fixture's stored amounts (diff sides, changes, tariff lines, issue messages, a sheet name stating one) as
--     a value; issue messages are never returned; a source cell whose sheet name states an amount is withheld;
--   * Δ% is the server's: (new − old) ÷ |old| × 100, one decimal, half away from zero — never the stored delta_pct;
--     none when the currency changed, the field was added or removed, or the old value is zero (and then no direction:
--     a zero base is itself an amount);
--   * the report carries what the review needs: warning / blocking codes over every issue, each issue's cell, the
--     reconciliation, the mapped rows per source row, the tariffs, the carriers' charges, the diff rows sorted by
--     |Δ%| (bounded, with the total), lane coverage, what an activation supersedes (by tariff id and by mapping)
--     and, once activated, the snapshots it wrote;
--   * tenant scope and roles: a viewer reads their own tenant; another tenant's member is refused (QA404 for a report,
--     only their own rows in a list); a user with no company (QA403), no session (QA401) and anon (no EXECUTE) are
--     refused; the functions are SECURITY DEFINER with a pinned search_path, authenticated-only;
--   * the direct reads are closed: authenticated cannot SELECT rate_mappings, rate_imports or tariff_snapshots, nor
--     execute the 0037 computed columns; the worker role still reads every snapshot;
--   * every guard has teeth: each is mutated away in turn (the function rebuilt from its own definition without it)
--     and the check above it must then fail — including each tenant guard of what an activation supersedes, against
--     another tenant whose active snapshots collide on a tariff id and on the mapping id;
--   * no hash over an amount-bearing document reaches a member (Stage 2 review): the report has no diff_hash; an
--     activation's return value — first call and idempotent re-call — and the activation / rejection audit rows carry
--     no diff, content or canonical hash (they name the import); the full record stays on the import row;
--   * the diff pages through the server: a bucket (all | changed | added | removed | validity) with offset and limit,
--     the per-bucket row counts and the bucket's total — every REMOVED row is reachable; lane coverage is capped
--     (p_lanes) with its total; an unknown bucket is refused.
-- Failures are collected and raised together. Rolls back.
begin;

create temp table rr_failures (msg text) on commit drop;
create temp table rr_out (k text primary key, v jsonb) on commit drop;
create temp table rr_imp (k text primary key, id uuid) on commit drop;
create temp table mut_orig (fn regprocedure primary key, def text) on commit drop;
grant insert, select, update, delete on rr_failures, rr_out, rr_imp to authenticated, anon, service_role;

insert into public.tenants (id, name) values
  ('0e420000-0000-4000-8000-0000000000a1', 'Rate Reads Tenant'),
  ('0e420000-0000-4000-8000-0000000000b1', 'Rate Reads Other Tenant');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000', '1e420000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'rr-reviewer@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000', '1e420000-0000-4000-8000-0000000000a2', 'authenticated', 'authenticated', 'rr-viewer@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000', '1e420000-0000-4000-8000-0000000000b1', 'authenticated', 'authenticated', 'rr-other@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000', '1e420000-0000-4000-8000-0000000000c1', 'authenticated', 'authenticated', 'rr-nobody@test.local', now(), now());
insert into public.profiles (user_id, tenant_id, role) values
  ('1e420000-0000-4000-8000-0000000000a1', '0e420000-0000-4000-8000-0000000000a1', 'reviewer'),
  ('1e420000-0000-4000-8000-0000000000a2', '0e420000-0000-4000-8000-0000000000a1', 'viewer'),
  ('1e420000-0000-4000-8000-0000000000b1', '0e420000-0000-4000-8000-0000000000b1', 'reviewer');

-- ── fixtures: canonical tariffs with buy rates (cost-confidential), the producer's shapes ──────────────────────────
create function pg_temp.line(p_id text, p_dest text, p_equip text, p_charges jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object('id', p_id, 'offer_id', 'o1', 'mode', 'FCL', 'carrier', 'Northwind Lines',
    'origin', jsonb_build_object('unlocode', 'DEHAM'), 'destination', jsonb_build_object('unlocode', p_dest), 'equipment', p_equip,
    'priority', 0, 'price_kind', 'BUY', 'source_ref', 'proof!A1', 'charges', p_charges)
$$;
create function pg_temp.charge(p_code text, p_rate text, p_cur text) returns jsonb language sql immutable as $$
  select jsonb_build_object('id', p_code, 'code', p_code, 'description', p_code || ' charge', 'category', 'FREIGHT',
    'basis', 'PER_CONTAINER', 'rate', p_rate, 'currency', p_cur)
$$;
create function pg_temp.tariff(p_tenant uuid, p_id text, p_ver text, p_from text, p_to text, p_lines jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object('id', p_id, 'tenant_id', p_tenant::text, 'version', p_ver,
    'source', jsonb_build_object('kind', 'sheet', 'ref', 'proof'), 'valid_from', p_from, 'valid_to', p_to,
    'canonical_hash', encode(sha256(convert_to(p_tenant::text || p_id || p_ver, 'UTF8')), 'hex'),
    'port_groups', '{}'::jsonb, 'lines', p_lines)
$$;
create function pg_temp.recon(p_rows int, p_mapped int, p_skipped int, p_lines int, p_reasons jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object('tables', jsonb_build_array(jsonb_build_object('sheet', 'FCL Q1', 'table', 1, 'data_rows', p_rows,
    'mapped', p_mapped, 'skipped', p_skipped, 'rejected', 0, 'lines', p_lines, 'skipped_by_reason', p_reasons, 'rejected_by_code', '{}'::jsonb, 'balanced', true)),
    'totals', jsonb_build_object('mapped', p_mapped, 'skipped', p_skipped, 'rejected', 0, 'lines', p_lines))
$$;

set local role service_role;
do $$
declare
  a uuid := '0e420000-0000-4000-8000-0000000000a1';
  b uuid := '0e420000-0000-4000-8000-0000000000b1';
  v_spec jsonb := '{"mapping":"proof/fcl","version":1}';
  v_q4_receipt text := 'sha256:' || repeat('c', 64) || ' · FCL Q4!G6 · proof/fcl@1';
begin
  -- prev: the supplier's previous sheet (two tariffs), activated below
  insert into rr_imp values ('prev', public.create_rate_import(a, repeat('a', 64), 'prev.xlsx', 'proof/fcl', 1, v_spec, 'fp-fcl',
    '[]'::jsonb, pg_temp.recon(2, 2, 0, 2, '{}'::jsonb),
    jsonb_build_array(
      pg_temp.tariff(a, 'proof-fcl-q4', 'q4', '2026-10-01', '2026-12-31',
        jsonb_build_array(pg_temp.line('proof-fcl-q4:t1r6c7', 'CNSHA', '22G1', jsonb_build_array(pg_temp.charge('OF', '1900', 'USD'), pg_temp.charge('BAF', '420', 'USD'))))),
      pg_temp.tariff(a, 'proof-fcl-spot', 's1', '2026-10-01', '2026-12-31',
        jsonb_build_array(pg_temp.line('proof-fcl-spot:t2r6c7', 'SGSIN', '22G1', jsonb_build_array(pg_temp.charge('OF', '1612.5', 'USD')))))),
    '{"rows":[],"counts":{"ADDED":3,"REMOVED":0,"CHANGED":0,"VALIDITY_ONLY":0,"UNCHANGED":0},"coverage":[]}'::jsonb, 'rates-cli', '{}'::jsonb));

  -- next: the new sheet, ready with three warnings (their messages state amounts), diffed against prev
  insert into rr_imp values ('next', public.create_rate_import(a, repeat('b', 64), 'next.xlsx', 'proof/fcl', 1, v_spec, 'fp-fcl',
    jsonb_build_array(
      jsonb_build_object('code', 'INGEST_RATE_JUMP', 'severity', 'warn', 'message', 'FCL · Northwind Lines · DEHAM · CNSHA · 22G1 · OF: rate 1900 → 2000', 'cell', 'FCL Q1!G6'),
      jsonb_build_object('code', 'INGEST_NOTE_WITH_AMOUNT', 'severity', 'warn', 'message', 'note row 14 states an amount: ''*** GRI USD 300/TEU ***''', 'cell', 'FCL Q1!A14'),
      jsonb_build_object('code', 'INGEST_HIDDEN_COLUMN_IGNORED', 'severity', 'warn', 'message', 'hidden column K ''Int. Kosten'' is ignored', 'cell', 'Kosten USD 1900!K5')),
    pg_temp.recon(3, 2, 1, 2, '{"note":1}'::jsonb),
    jsonb_build_array(
      pg_temp.tariff(a, 'proof-fcl-q1', 'q1', '2027-01-01', '2027-03-31', jsonb_build_array(
        pg_temp.line('proof-fcl-q1:t1r6c7', 'CNSHA', '22G1', jsonb_build_array(pg_temp.charge('OF', '2000', 'USD'), pg_temp.charge('BAF', '380', 'EUR'))),
        pg_temp.line('proof-fcl-q1:t1r7c8', 'CNNGB', '42G1', jsonb_build_array(pg_temp.charge('OF', '2137.45', 'USD'))))),
      pg_temp.tariff(a, 'proof-fcl-spot', 's2', '2027-01-01', '2027-03-31', jsonb_build_array(
        pg_temp.line('proof-fcl-spot:x1', 'SGSIN', '22G1', jsonb_build_array(pg_temp.charge('OF', '1650', 'USD')))))),
    jsonb_build_object(
      'rows', jsonb_build_array(
        -- a: three amount changes; the stored delta_pct are bogus (the server computes its own)
        jsonb_build_object('bucket', 'CHANGED',
          'key', jsonb_build_object('mode', 'FCL', 'carrier', 'Northwind Lines', 'origin', 'DEHAM', 'destination', 'CNSHA', 'equipment', '22G1', 'charge', 'OF', 'price_kind', 'BUY'),
          'key_text', 'FCL · Northwind Lines · DEHAM · CNSHA · 22G1 · OF · BUY',
          'old', jsonb_build_object('tariff_id', 'proof-fcl-q4', 'line_id', 'proof-fcl-q4:t1r6c7', 'valid_from', '2026-10-01', 'valid_to', '2026-12-31', 'amount', '1900 USD', 'source', v_q4_receipt),
          'new', jsonb_build_object('tariff_id', 'proof-fcl-q1', 'line_id', 'proof-fcl-q1:t1r6c7', 'valid_from', '2027-01-01', 'valid_to', '2027-03-31', 'amount', '2000 USD', 'source', 'FCL Q1!G6'),
          'changes', jsonb_build_array(
            jsonb_build_object('field', 'rate', 'old', '1900', 'new', '2000', 'delta', '100', 'delta_pct', '99.99'),
            jsonb_build_object('field', 'min', 'old', '400', 'new', '400.2', 'delta', '0.2', 'delta_pct', '0.05'),
            jsonb_build_object('field', 'max', 'old', '1000', 'new', '999.5', 'delta', '-0.5', 'delta_pct', '-0.05')),
          'max_abs_delta_pct', '99.99'),
        -- b: the currency changed — no Δ% for its amounts; the currency codes themselves are shown
        jsonb_build_object('bucket', 'CHANGED',
          'key', jsonb_build_object('mode', 'FCL', 'carrier', 'Northwind Lines', 'origin', 'DEHAM', 'destination', 'CNSHA', 'equipment', '22G1', 'charge', 'BAF', 'price_kind', 'BUY'),
          'key_text', 'FCL · Northwind Lines · DEHAM · CNSHA · 22G1 · BAF · BUY',
          'old', jsonb_build_object('tariff_id', 'proof-fcl-q4', 'line_id', 'proof-fcl-q4:t1r6c7', 'valid_from', '2026-10-01', 'valid_to', '2026-12-31', 'amount', '420 USD', 'source', v_q4_receipt),
          'new', jsonb_build_object('tariff_id', 'proof-fcl-q1', 'line_id', 'proof-fcl-q1:t1r6c7', 'valid_from', '2027-01-01', 'valid_to', '2027-03-31', 'amount', '380 EUR', 'source', 'FCL Q1!J6'),
          'changes', jsonb_build_array(
            jsonb_build_object('field', 'currency', 'old', 'USD', 'new', 'EUR', 'delta', null, 'delta_pct', null),
            jsonb_build_object('field', 'rate', 'old', '420', 'new', '380', 'delta', null, 'delta_pct', null)),
          'max_abs_delta_pct', null),
        -- c: from zero — no Δ% and no direction
        jsonb_build_object('bucket', 'CHANGED',
          'key', jsonb_build_object('mode', 'FCL', 'carrier', 'Northwind Lines', 'origin', 'DEHAM', 'destination', 'CNSHA', 'equipment', '22G1', 'charge', 'ETS', 'price_kind', 'BUY'),
          'key_text', 'FCL · Northwind Lines · DEHAM · CNSHA · 22G1 · ETS · BUY',
          'old', jsonb_build_object('tariff_id', 'proof-fcl-q4', 'line_id', 'proof-fcl-q4:t1r6c7', 'valid_from', '2026-10-01', 'valid_to', '2026-12-31', 'amount', '0 EUR', 'source', v_q4_receipt),
          'new', jsonb_build_object('tariff_id', 'proof-fcl-q1', 'line_id', 'proof-fcl-q1:t1r6c7', 'valid_from', '2027-01-01', 'valid_to', '2027-03-31', 'amount', '77.77 EUR', 'source', 'FCL Q1!M6'),
          'changes', jsonb_build_array(jsonb_build_object('field', 'rate', 'old', '0', 'new', '77.77', 'delta', '77.77', 'delta_pct', null)),
          'max_abs_delta_pct', null),
        -- d: zone rates (amounts inside the structure) — the change is named, its values never shown
        jsonb_build_object('bucket', 'CHANGED',
          'key', jsonb_build_object('mode', 'FCL', 'carrier', 'Northwind Lines', 'origin', 'DEHAM', 'destination', 'CNSHA', 'equipment', '22G1', 'charge', 'THC', 'price_kind', 'BUY'),
          'key_text', 'FCL · Northwind Lines · DEHAM · CNSHA · 22G1 · THC · BUY',
          'old', jsonb_build_object('tariff_id', 'proof-fcl-q4', 'line_id', 'proof-fcl-q4:t1r6c7', 'valid_from', '2026-10-01', 'valid_to', '2026-12-31', 'amount', 'EUR', 'source', v_q4_receipt),
          'new', jsonb_build_object('tariff_id', 'proof-fcl-q1', 'line_id', 'proof-fcl-q1:t1r6c7', 'valid_from', '2027-01-01', 'valid_to', '2027-03-31', 'amount', 'EUR', 'source', 'FCL Q1!N6'),
          'changes', jsonb_build_array(jsonb_build_object('field', 'zone_rates', 'old', '{"Z1":"121.5"}', 'new', '{"Z1":"133.25"}', 'delta', null, 'delta_pct', null)),
          'max_abs_delta_pct', null),
        -- e: added
        jsonb_build_object('bucket', 'ADDED',
          'key', jsonb_build_object('mode', 'FCL', 'carrier', 'Northwind Lines', 'origin', 'DEHAM', 'destination', 'CNNGB', 'equipment', '42G1', 'charge', 'OF', 'price_kind', 'BUY'),
          'key_text', 'FCL · Northwind Lines · DEHAM · CNNGB · 42G1 · OF · BUY', 'old', null,
          'new', jsonb_build_object('tariff_id', 'proof-fcl-q1', 'line_id', 'proof-fcl-q1:t1r7c8', 'valid_from', '2027-01-01', 'valid_to', '2027-03-31', 'amount', '2137.45 USD', 'source', 'FCL Q1!H7'),
          'changes', '[]'::jsonb, 'max_abs_delta_pct', null),
        -- f: removed (its cell is the old line's receipt's)
        jsonb_build_object('bucket', 'REMOVED',
          'key', jsonb_build_object('mode', 'FCL', 'carrier', 'Northwind Lines', 'origin', 'DEHAM', 'destination', 'SGSIN', 'equipment', '22G1', 'charge', 'OF', 'price_kind', 'BUY'),
          'key_text', 'FCL · Northwind Lines · DEHAM · SGSIN · 22G1 · OF · BUY',
          'old', jsonb_build_object('tariff_id', 'proof-fcl-q4', 'line_id', 'proof-fcl-q4:t1r8c7', 'valid_from', '2026-10-01', 'valid_to', '2026-12-31', 'amount', '1612.5 USD',
                                    'source', 'sha256:' || repeat('c', 64) || ' · FCL Q4!G8 · proof/fcl@1'),
          'new', null, 'changes', '[]'::jsonb, 'max_abs_delta_pct', null),
        -- g: validity only
        jsonb_build_object('bucket', 'VALIDITY_ONLY',
          'key', jsonb_build_object('mode', 'FCL', 'carrier', 'Northwind Lines', 'origin', 'DEHAM', 'destination', 'CNSHA', 'equipment', '22G1', 'charge', 'DOC', 'price_kind', 'BUY'),
          'key_text', 'FCL · Northwind Lines · DEHAM · CNSHA · 22G1 · DOC · BUY',
          'old', jsonb_build_object('tariff_id', 'proof-fcl-q4', 'line_id', 'proof-fcl-q4:t1r6c7', 'valid_from', '2026-10-01', 'valid_to', '2026-12-31', 'amount', '88 EUR', 'source', v_q4_receipt),
          'new', jsonb_build_object('tariff_id', 'proof-fcl-q1', 'line_id', 'proof-fcl-q1:t1r6c7', 'valid_from', '2027-01-01', 'valid_to', '2027-03-31', 'amount', '88 EUR', 'source', 'FCL Q1!O6'),
          'changes', '[]'::jsonb, 'max_abs_delta_pct', null),
        -- h: the largest move, from a sheet whose NAME states an amount — its cell is withheld
        jsonb_build_object('bucket', 'CHANGED',
          'key', jsonb_build_object('mode', 'FCL', 'carrier', 'Northwind Lines', 'origin', 'DEHAM', 'destination', 'CNSHA', 'equipment', '45G1', 'charge', 'OF', 'price_kind', 'BUY'),
          'key_text', 'FCL · Northwind Lines · DEHAM · CNSHA · 45G1 · OF · BUY',
          'old', jsonb_build_object('tariff_id', 'proof-fcl-q4', 'line_id', 'proof-fcl-q4:t1r6c9', 'valid_from', '2026-10-01', 'valid_to', '2026-12-31', 'amount', '640 USD', 'source', v_q4_receipt),
          'new', jsonb_build_object('tariff_id', 'proof-fcl-q1', 'line_id', 'proof-fcl-q1:t1r6c9', 'valid_from', '2027-01-01', 'valid_to', '2027-03-31', 'amount', '960 USD', 'source', 'Kosten USD 1900!B3'),
          'changes', jsonb_build_array(jsonb_build_object('field', 'rate', 'old', '640', 'new', '960', 'delta', '320', 'delta_pct', '50.00')),
          'max_abs_delta_pct', '50.00')),
      'counts', jsonb_build_object('ADDED', 1, 'REMOVED', 1, 'CHANGED', 5, 'VALIDITY_ONLY', 1, 'UNCHANGED', 3),
      'coverage', jsonb_build_array(
        jsonb_build_object('mode', 'FCL', 'carrier', 'Northwind Lines', 'origin', 'DEHAM', 'destination', 'CNNGB', 'before', '[]'::jsonb, 'after', '["42G1"]'::jsonb, 'status', 'added'),
        jsonb_build_object('mode', 'FCL', 'carrier', 'Northwind Lines', 'origin', 'DEHAM', 'destination', 'CNSHA', 'before', '["22G1"]'::jsonb, 'after', '["22G1"]'::jsonb, 'status', 'kept'),
        jsonb_build_object('mode', 'FCL', 'carrier', 'Northwind Lines', 'origin', 'DEHAM', 'destination', 'SGSIN', 'before', '["22G1"]'::jsonb, 'after', '[]'::jsonb, 'status', 'dropped')),
      'hash', repeat('d', 64)),
    'rates-cli',
    jsonb_build_object('lines', jsonb_build_array(
      jsonb_build_object('line_id', 'proof-fcl-q1:t1r6c7', 'tariff_id', 'proof-fcl-q1', 'source_ref', 'sha256:' || repeat('b', 64) || ' · FCL Q1!G6 · proof/fcl@1',
        'cell', 'FCL Q1!G6', 'charges', jsonb_build_object('OF', 'FCL Q1!G6', 'BAF', 'FCL Q1!J6'), 'included', '[]'::jsonb,
        'validity', jsonb_build_object('from', 'FCL Q1!E6', 'to', 'FCL Q1!F6')),
      jsonb_build_object('line_id', 'proof-fcl-q1:t1r7c8', 'tariff_id', 'proof-fcl-q1', 'source_ref', 'sha256:' || repeat('b', 64) || ' · FCL Q1!H7 · proof/fcl@1',
        'cell', 'FCL Q1!H7', 'charges', jsonb_build_object('OF', 'FCL Q1!H7'), 'included', '["BAF"]'::jsonb,
        'validity', jsonb_build_object('from', 'FCL Q1!E7', 'to', 'FCL Q1!F7'))))));

  -- blocked: an unknown place (its message states an amount); no tariffs
  insert into rr_imp values ('blocked', public.create_rate_import(a, repeat('e', 64), 'blocked.xlsx', 'proof/fcl', 1, v_spec, 'fp-fcl',
    jsonb_build_array(jsonb_build_object('code', 'INGEST_UNKNOWN_PLACE', 'severity', 'block', 'message', 'unknown place ''Hamburg 1900 USD''', 'cell', 'FCL Q1!C9')),
    pg_temp.recon(1, 0, 0, 0, '{}'::jsonb) - 'tables' || jsonb_build_object('tables', jsonb_build_array(jsonb_build_object('sheet', 'FCL Q1', 'table', 1, 'data_rows', 1,
      'mapped', 0, 'skipped', 0, 'rejected', 1, 'lines', 0, 'skipped_by_reason', '{}'::jsonb, 'rejected_by_code', '{"INGEST_UNKNOWN_PLACE":1}'::jsonb, 'balanced', true)))
      || jsonb_build_object('totals', jsonb_build_object('mapped', 0, 'skipped', 0, 'rejected', 1, 'lines', 0)),
    '[]'::jsonb, '{}'::jsonb, 'rates-cli', '{}'::jsonb));

  -- the other tenant's import, of the SAME mapping id, with one tariff id that collides with tenant A's (proof-fcl-spot):
  -- once activated, tenant B holds an active snapshot of A's mapping id (other-fcl) and of A's tariff id (proof-fcl-spot)
  insert into rr_imp values ('other', public.create_rate_import(b, repeat('f', 64), 'other.xlsx', 'proof/fcl', 1, v_spec, 'fp-fcl',
    '[]'::jsonb, pg_temp.recon(2, 2, 0, 2, '{}'::jsonb),
    jsonb_build_array(
      pg_temp.tariff(b, 'other-fcl', 'o1', '2027-01-01', '2027-03-31',
        jsonb_build_array(pg_temp.line('other-fcl:1', 'CNSHA', '22G1', jsonb_build_array(pg_temp.charge('OF', '1900', 'USD'))))),
      pg_temp.tariff(b, 'proof-fcl-spot', 'b1', '2027-01-01', '2027-03-31',
        jsonb_build_array(pg_temp.line('proof-fcl-spot:b1', 'SGSIN', '22G1', jsonb_build_array(pg_temp.charge('OF', '1650', 'USD')))))),
    '{"rows":[],"counts":{"ADDED":2,"REMOVED":0,"CHANGED":0,"VALIDITY_ONLY":0,"UNCHANGED":0},"coverage":[]}'::jsonb, 'rates-cli', '{}'::jsonb));
end $$;
reset role;

-- the reviewer activates the previous sheet (the real path) — two snapshots become active; the call's return value, and
-- an idempotent second call's, are kept for the hash checks. Tenant B's reviewer activates B's colliding import.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e420000-0000-4000-8000-0000000000a1"}', true);
insert into rr_out values ('act_prev', public.activate_rate_import((select id from rr_imp where k = 'prev'), null));
insert into rr_out values ('act_again', public.activate_rate_import((select id from rr_imp where k = 'prev'), null));
select set_config('request.jwt.claims', '{"sub":"1e420000-0000-4000-8000-0000000000b1"}', true);
select public.activate_rate_import((select id from rr_imp where k = 'other'), null);
reset role;

-- ── the checks, as functions (the mutation section re-runs them against each mutant) ──────────────────────────────
-- An expected refusal: null when `p_sql` raises `p_state`, else what happened.
create function pg_temp.refused(p_sql text, p_state text) returns text language plpgsql as $f$
begin
  execute p_sql;
  return format('%s was not refused (expected %s)', p_sql, p_state);
exception when others then
  if sqlstate = p_state then return null; end if;
  return format('%s raised %s %s (expected %s)', p_sql, sqlstate, sqlerrm, p_state);
end $f$;

-- No amount anywhere: keys from the allowlist only, no money key at any depth, none of the stored amounts as a value.
create function pg_temp.amount_free(p_label text, v jsonb) returns text language plpgsql as $f$
declare
  v_keys text[];
  v_vals text[];
  v_bad text[];
  v_forbidden text[] := array['amount', 'rate', 'rates', 'min', 'max', 'buy', 'sell', 'price', 'cost', 'delta', 'minor', 'total', 'totals',
                              'breaks', 'bands', 'zone_rates_values', 'charges_raw', 'tariff', 'provenance', 'message', 'messages', 'old', 'new',
                              'key_text', 'price_kind', 'content_hash', 'canonical_hash', 'diff_hash', 'activation', 'diff', 'issues_raw', 'spec'];
  v_allowed text[] := array[
    -- envelopes
    'import', 'issues', 'issue_total', 'blocking_codes', 'warning_codes', 'reconciliation', 'rows', 'tariffs', 'carriers', 'diff_rows', 'diff_counts',
    'rows_total', 'row_counts', 'coverage', 'coverage_total', 'supersedes', 'snapshots', 'truncated', 'retired_from', 'items',
    -- import
    'id', 'status', 'file_name', 'file_sha256', 'mapping_id', 'mapping_version', 'created_at', 'created_by',
    'acknowledged_warning_codes', 'reviewer_valid_to', 'activated_by_email', 'activated_at', 'rejected_by_email', 'rejected_at',
    'rejection_reason', 'superseded_at', 'blocking', 'warnings', 'lines', 'charges', 'valid_from', 'valid_to',
    -- issues
    'code', 'severity', 'cell', 'cell_withheld',
    -- reconciliation
    'tables', 'counts', 'sheet', 'table', 'data_rows', 'mapped', 'skipped', 'rejected', 'skipped_by_reason', 'rejected_by_code', 'balanced', 'source_rows',
    -- ribbon rows
    'row',
    -- tariffs and carriers
    'version', 'modes', 'mode', 'carrier', 'included', 'first_row', 'last_row',
    -- diff
    'ADDED', 'REMOVED', 'CHANGED', 'VALIDITY_ONLY', 'UNCHANGED',
    'bucket', 'origin', 'destination', 'equipment', 'charge', 'old_valid', 'new_valid', 'from', 'to', 'source_cell', 'source_withheld', 'prev_cell',
    'changes', 'field', 'kind', 'delta_pct', 'direction', 'na', 'was', 'now', 'max_abs_delta_pct', 'before', 'after',
    -- snapshots
    'role', 'import_id', 'tariff_id', 'superseded_from', 'superseded_by_import'];
begin
  select array_agg(distinct k) into v_keys
    from jsonb_path_query(v, 'strict $.**') j, lateral jsonb_object_keys(case when jsonb_typeof(j) = 'object' then j else '{}'::jsonb end) k;
  select array_agg(distinct j #>> '{}') into v_vals
    from jsonb_path_query(v, 'strict $.**') j where jsonb_typeof(j) in ('string', 'number');
  if coalesce(v_keys, '{}') && v_forbidden then
    return format('%s: names a money / raw key: %s', p_label, array(select unnest(v_keys) intersect select unnest(v_forbidden)));
  end if;
  if not (coalesce(v_keys, '{}') <@ v_allowed) then
    return format('%s: keys outside the allowlist: %s', p_label, array(select unnest(v_keys) except select unnest(v_allowed)));
  end if;
  -- the stored amounts (number-bounded, so an id or a date cannot match by accident), an amount with its currency,
  -- the messages' words, and the zone-rate structure
  v_bad := array(select x from unnest(coalesce(v_vals, '{}')) x
                  where x !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' and x !~ '^[0-9a-f]{64}$'
                    and x !~ '^\d{4}-\d{2}-\d{2}(T|$)'
                    and (x ~ '(^|[^0-9.])(1900|2000|420|380|400\.2|400|1000|999\.5|77\.77|121\.5|133\.25|2137\.45|1612\.5|1650|640|960|88|300|99\.99|0\.05)([^0-9]|$)'
                         or x ~* '[0-9]\s*(usd|eur)|(usd|eur)\s*[0-9]' or x ~* 'gri|kosten|hamburg|Z1|rate 1900'));
  if cardinality(v_bad) > 0 then
    return format('%s: carries a stored amount or message: %s', p_label, v_bad);
  end if;
  return null;
end $f$;

-- Δ% is the server's: one decimal, half away from zero, from old/new — never the stored delta_pct.
create function pg_temp.rounding(v jsonb) returns text language plpgsql as $f$
declare v_row jsonb := (select r from jsonb_array_elements(v -> 'diff_rows') r where r ->> 'charge' = 'OF' and r ->> 'equipment' = '22G1' and r ->> 'bucket' = 'CHANGED');
begin
  if (select jsonb_agg(jsonb_build_array(c ->> 'field', c ->> 'delta_pct', c ->> 'direction') order by o) from jsonb_array_elements(v_row -> 'changes') with ordinality x(c, o))
     is distinct from '[["rate","5.3","up"],["min","0.1","up"],["max","-0.1","down"]]'::jsonb
     or v_row ->> 'max_abs_delta_pct' is distinct from '5.3' then
    return format('Δ%% is not (new − old) ÷ |old| × 100 to one decimal, half away from zero: %s', v_row);
  end if;
  return null;
end $f$;

grant execute on function pg_temp.refused(text, text), pg_temp.amount_free(text, jsonb), pg_temp.rounding(jsonb) to authenticated, anon;

-- ── 1. the reviewer reads its tenant ──────────────────────────────────────────────────────────────────────────────────
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e420000-0000-4000-8000-0000000000a1"}', true);
insert into rr_out values ('next', public.rate_import_report((select id from rr_imp where k = 'next')));
insert into rr_out values ('next2', public.rate_import_report((select id from rr_imp where k = 'next'), p_limit => 2));
insert into rr_out values ('next_removed', public.rate_import_report((select id from rr_imp where k = 'next'), p_bucket => 'removed'));
insert into rr_out values ('next_changed_p2', public.rate_import_report((select id from rr_imp where k = 'next'), p_bucket => 'changed', p_offset => 2, p_limit => 2));
insert into rr_out values ('next_lanes', public.rate_import_report((select id from rr_imp where k = 'next'), p_lanes => 2));
insert into rr_failures select pg_temp.refused(format('select public.rate_import_report(%L, p_bucket => %L)', (select id from rr_imp where k = 'next'), 'sideways'), '22023')
  where pg_temp.refused(format('select public.rate_import_report(%L, p_bucket => %L)', (select id from rr_imp where k = 'next'), 'sideways'), '22023') is not null;
insert into rr_out values ('prev', public.rate_import_report((select id from rr_imp where k = 'prev')));
insert into rr_out values ('blocked', public.rate_import_report((select id from rr_imp where k = 'blocked')));
insert into rr_out values ('list', public.rate_import_list());
insert into rr_out values ('list_probe', public.rate_import_list(p_limit => 1));
insert into rr_out values ('snaps', public.rate_snapshot_list());
insert into rr_out values ('pending', to_jsonb(public.rate_imports_pending()));
-- the direct table reads are closed (0042): only the RPCs above read rate data
do $$
declare r text;
begin
  foreach r in array array['rate_mappings', 'rate_imports', 'tariff_snapshots'] loop
    begin
      execute format('select count(*) from public.%I', r);
      insert into rr_failures values (format('authenticated can still SELECT %s directly', r));
    exception when insufficient_privilege then null;
    end;
  end loop;
  begin
    perform public.import_tariff_heads(null::public.rate_imports);
    insert into rr_failures values ('authenticated can still execute the 0037 computed column import_tariff_heads');
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── 2. a viewer reads its own tenant (reading is every role's right) ──────────────────────────────────────────────────
select set_config('request.jwt.claims', '{"sub":"1e420000-0000-4000-8000-0000000000a2"}', true);
insert into rr_out values ('viewer', public.rate_import_report((select id from rr_imp where k = 'next')));
insert into rr_out values ('viewer_list', public.rate_import_list());

-- ── 3. another tenant's member: refused for this tenant's import, and lists only its own ─────────────────────────────
select set_config('request.jwt.claims', '{"sub":"1e420000-0000-4000-8000-0000000000b1"}', true);
insert into rr_failures
  select f from unnest(array[
    pg_temp.refused(format('select public.rate_import_report(%L)', (select id from rr_imp where k = 'next')), 'QA404'),
    pg_temp.refused(format('select public.rate_import_report(%L)', gen_random_uuid()), 'QA404')]) f where f is not null;
insert into rr_out values ('other_list', public.rate_import_list());
insert into rr_out values ('other_snaps', public.rate_snapshot_list());
insert into rr_out values ('other_pending', to_jsonb(public.rate_imports_pending()));

-- ── 4. a user with no company (QA403) and no session (QA401) ─────────────────────────────────────────────────────────
select set_config('request.jwt.claims', '{"sub":"1e420000-0000-4000-8000-0000000000c1"}', true);
insert into rr_failures
  select f from unnest(array[
    pg_temp.refused(format('select public.rate_import_report(%L)', (select id from rr_imp where k = 'next')), 'QA403'),
    pg_temp.refused('select public.rate_import_list()', 'QA403'),
    pg_temp.refused('select public.rate_snapshot_list()', 'QA403'),
    pg_temp.refused('select public.rate_imports_pending()', 'QA403')]) f where f is not null;
select set_config('request.jwt.claims', '', true);
insert into rr_failures
  select f from unnest(array[
    pg_temp.refused(format('select public.rate_import_report(%L)', (select id from rr_imp where k = 'next')), 'QA401'),
    pg_temp.refused('select public.rate_import_list()', 'QA401'),
    pg_temp.refused('select public.rate_snapshot_list()', 'QA401'),
    pg_temp.refused('select public.rate_imports_pending()', 'QA401')]) f where f is not null;
reset role;

-- ── 5. anon cannot execute them; the matrix: authenticated only, SECURITY DEFINER, pinned search_path ───────────────
set local role anon;
insert into rr_failures
  select f from unnest(array[
    pg_temp.refused(format('select public.rate_import_report(%L)', (select id from rr_imp where k = 'next')), '42501'),
    pg_temp.refused('select public.rate_import_list()', '42501'),
    pg_temp.refused('select public.rate_snapshot_list()', '42501'),
    pg_temp.refused('select public.rate_imports_pending()', '42501')]) f where f is not null;
reset role;
do $$
declare f regprocedure;
begin
  foreach f in array array['public.rate_import_report(uuid, text, integer, integer, integer)', 'public.rate_import_list(timestamptz, uuid, timestamptz, uuid, integer)',
                           'public.rate_snapshot_list(integer)', 'public.rate_imports_pending()']::regprocedure[] loop
    if has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('service_role', f, 'EXECUTE')
       or not has_function_privilege('authenticated', f, 'EXECUTE') then
      insert into rr_failures values (format('%s: EXECUTE is not authenticated-only', f));
    end if;
    if not (select p.prosecdef from pg_proc p where p.oid = f)
       or not exists (select 1 from pg_proc p where p.oid = f and p.proconfig @> array['search_path=public']) then
      insert into rr_failures values (format('%s: not SECURITY DEFINER with a pinned search_path', f));
    end if;
  end loop;
end $$;
-- the worker role still reads every snapshot it prices from
set local role service_role;
do $$
begin
  if (select count(*) from public.tariff_snapshots where tenant_id = '0e420000-0000-4000-8000-0000000000a1') <> 2 then
    insert into rr_failures values ('service_role cannot read the snapshots it prices from');
  end if;
end $$;
reset role;

-- ── 6. what comes back ───────────────────────────────────────────────────────────────────────────────────────────────
-- (the browser reads; an activation's return value is checked for hashes in 6b)
insert into rr_failures select pg_temp.amount_free(k, v) from rr_out where k not like 'act\_%' and pg_temp.amount_free(k, v) is not null;
insert into rr_failures select pg_temp.rounding(v) from rr_out where k = 'next' and pg_temp.rounding(v) is not null;
do $$
declare
  nx   jsonb := (select o.v from rr_out o where o.k = 'next');
  prev jsonb := (select o.v from rr_out o where o.k = 'prev');
  blk  jsonb := (select o.v from rr_out o where o.k = 'blocked');
  r    jsonb;
begin
  -- the viewer reads exactly what the reviewer reads
  if (select o.v from rr_out o where o.k = 'viewer') is distinct from nx then
    insert into rr_failures values ('the viewer''s report differs from the reviewer''s');
  end if;
  -- the import, its codes over every issue, each issue's cell (an amount in the sheet name withholds it), no message
  if nx -> 'import' ->> 'status' <> 'ready' or nx -> 'import' ->> 'file_name' <> 'next.xlsx' or nx -> 'import' ->> 'mapping_id' <> 'proof/fcl'
     or (nx -> 'import' ->> 'mapping_version')::int <> 1 or nx -> 'import' ? 'diff_hash' then
    insert into rr_failures values (format('the import reads %s', nx -> 'import'));
  end if;
  if nx -> 'warning_codes' is distinct from '["INGEST_HIDDEN_COLUMN_IGNORED","INGEST_NOTE_WITH_AMOUNT","INGEST_RATE_JUMP"]'::jsonb
     or nx -> 'blocking_codes' is distinct from '[]'::jsonb or (nx ->> 'issue_total')::int <> 3 then
    insert into rr_failures values (format('the codes read %s / %s', nx -> 'warning_codes', nx -> 'blocking_codes'));
  end if;
  if nx -> 'issues' is distinct from
     '[{"code":"INGEST_RATE_JUMP","severity":"warn","cell":"FCL Q1!G6","cell_withheld":false},
       {"code":"INGEST_NOTE_WITH_AMOUNT","severity":"warn","cell":"FCL Q1!A14","cell_withheld":false},
       {"code":"INGEST_HIDDEN_COLUMN_IGNORED","severity":"warn","cell":null,"cell_withheld":true}]'::jsonb then
    insert into rr_failures values (format('the issues read %s', nx -> 'issues'));
  end if;
  if blk -> 'blocking_codes' is distinct from '["INGEST_UNKNOWN_PLACE"]'::jsonb or blk -> 'import' ->> 'status' <> 'blocked'
     or blk -> 'issues' is distinct from '[{"code":"INGEST_UNKNOWN_PLACE","severity":"block","cell":"FCL Q1!C9","cell_withheld":false}]'::jsonb then
    insert into rr_failures values (format('the blocked import reads %s / %s', blk -> 'blocking_codes', blk -> 'issues'));
  end if;
  -- the reconciliation, as the interpreter counted it
  if nx -> 'reconciliation' is distinct from
     '{"tables":[{"sheet":"FCL Q1","table":1,"data_rows":3,"mapped":2,"skipped":1,"rejected":0,"lines":2,"skipped_by_reason":[["note",1]],"rejected_by_code":[],"balanced":true}],
       "counts":{"source_rows":null,"mapped":2,"skipped":1,"rejected":0,"lines":2}}'::jsonb then
    insert into rr_failures values (format('the reconciliation reads %s', nx -> 'reconciliation'));
  end if;
  -- the mapped source rows (from the lines' own cells), with their table from the line id
  if nx -> 'rows' is distinct from '[{"sheet":"FCL Q1","table":1,"row":6,"lines":1},{"sheet":"FCL Q1","table":1,"row":7,"lines":1}]'::jsonb then
    insert into rr_failures values (format('the source rows read %s', nx -> 'rows'));
  end if;
  -- the tariffs and the carriers' charge codes (first appearance), included codes and rows
  if nx -> 'tariffs' is distinct from
     '[{"id":"proof-fcl-q1","version":"q1","valid_from":"2027-01-01","valid_to":"2027-03-31","modes":["FCL"],"lines":2,"charges":3},
       {"id":"proof-fcl-spot","version":"s2","valid_from":"2027-01-01","valid_to":"2027-03-31","modes":["FCL"],"lines":1,"charges":1}]'::jsonb then
    insert into rr_failures values (format('the tariffs read %s', nx -> 'tariffs'));
  end if;
  if nx -> 'carriers' is distinct from
     '[{"mode":"FCL","carrier":"Northwind Lines","charges":["OF","BAF"],"included":["BAF"],"first_row":6,"last_row":7}]'::jsonb then
    insert into rr_failures values (format('the carriers read %s', nx -> 'carriers'));
  end if;
  -- the diff: counts, every row sorted by |Δ%| (largest first; none last, then CHANGED, ADDED, REMOVED, VALIDITY_ONLY)
  if nx -> 'diff_counts' is distinct from '{"ADDED":1,"REMOVED":1,"CHANGED":5,"VALIDITY_ONLY":1,"UNCHANGED":3}'::jsonb or (nx ->> 'rows_total')::int <> 8 then
    insert into rr_failures values (format('the diff counts read %s (%s rows)', nx -> 'diff_counts', nx ->> 'rows_total'));
  end if;
  if (select jsonb_agg(jsonb_build_array(dr ->> 'bucket', dr ->> 'charge', dr ->> 'equipment', dr ->> 'destination') order by o) from jsonb_array_elements(nx -> 'diff_rows') with ordinality x(dr, o))
     is distinct from '[["CHANGED","OF","45G1","CNSHA"],["CHANGED","OF","22G1","CNSHA"],["CHANGED","BAF","22G1","CNSHA"],["CHANGED","ETS","22G1","CNSHA"],
                        ["CHANGED","THC","22G1","CNSHA"],["ADDED","OF","42G1","CNNGB"],["REMOVED","OF","22G1","SGSIN"],["VALIDITY_ONLY","DOC","22G1","CNSHA"]]'::jsonb then
    insert into rr_failures values (format('the diff rows are not sorted by |Δ%%|: %s', nx -> 'diff_rows'));
  end if;
  if jsonb_array_length((select o.v from rr_out o where o.k = 'next2') -> 'diff_rows') <> 2 or ((select o.v from rr_out o where o.k = 'next2') ->> 'rows_total')::int <> 8 then
    insert into rr_failures values ('the diff rows are not bounded by p_limit (with the total kept)');
  end if;
  -- paging through the server: per-bucket row counts; a bucket's rows with its own total; every REMOVED row reachable
  if nx -> 'row_counts' is distinct from '{"ADDED":1,"REMOVED":1,"CHANGED":5,"VALIDITY_ONLY":1}'::jsonb then
    insert into rr_failures values (format('the per-bucket row counts read %s', nx -> 'row_counts'));
  end if;
  if (select jsonb_agg(dr ->> 'bucket') from jsonb_array_elements((select o.v from rr_out o where o.k = 'next_removed') -> 'diff_rows') dr) is distinct from '["REMOVED"]'::jsonb
     or ((select o.v from rr_out o where o.k = 'next_removed') ->> 'rows_total')::int <> 1 then
    insert into rr_failures values (format('the removed bucket reads %s', (select o.v from rr_out o where o.k = 'next_removed') -> 'diff_rows'));
  end if;
  if (select jsonb_agg(dr ->> 'charge' order by ord) from jsonb_array_elements((select o.v from rr_out o where o.k = 'next_changed_p2') -> 'diff_rows') with ordinality x(dr, ord))
       is distinct from '["BAF","ETS"]'::jsonb
     or ((select o.v from rr_out o where o.k = 'next_changed_p2') ->> 'rows_total')::int <> 5 then
    insert into rr_failures values (format('the changed bucket''s second page reads %s', (select o.v from rr_out o where o.k = 'next_changed_p2') -> 'diff_rows'));
  end if;
  -- lane coverage is capped, with its total
  if jsonb_array_length((select o.v from rr_out o where o.k = 'next_lanes') -> 'coverage') <> 2 or ((select o.v from rr_out o where o.k = 'next_lanes') ->> 'coverage_total')::int <> 3
     or (nx ->> 'coverage_total')::int <> 3 then
    insert into rr_failures values ('lane coverage is not capped by p_lanes with its total');
  end if;
  r := nx -> 'diff_rows' -> 0;
  if r is distinct from '{"bucket":"CHANGED","mode":"FCL","carrier":"Northwind Lines","origin":"DEHAM","destination":"CNSHA","equipment":"45G1","charge":"OF",
       "old_valid":{"from":"2026-10-01","to":"2026-12-31"},"new_valid":{"from":"2027-01-01","to":"2027-03-31"},
       "source_cell":null,"source_withheld":true,"prev_cell":"FCL Q4!G6",
       "changes":[{"field":"rate","kind":"amount","delta_pct":"50.0","direction":"up","na":null,"was":null,"now":null}],"max_abs_delta_pct":"50.0"}'::jsonb then
    insert into rr_failures values (format('the largest move reads %s', r));
  end if;
  r := nx -> 'diff_rows' -> 1;
  if r ->> 'source_cell' <> 'FCL Q1!G6' or r ->> 'prev_cell' <> 'FCL Q4!G6' or (r ->> 'source_withheld')::boolean then
    insert into rr_failures values (format('a changed row''s cells read %s / %s', r ->> 'source_cell', r ->> 'prev_cell'));
  end if;
  r := nx -> 'diff_rows' -> 2;
  if r -> 'changes' is distinct from '[{"field":"currency","kind":"term","delta_pct":null,"direction":null,"na":null,"was":"USD","now":"EUR"},
                                       {"field":"rate","kind":"amount","delta_pct":null,"direction":null,"na":"currency_changed","was":null,"now":null}]'::jsonb then
    insert into rr_failures values (format('a currency change reads %s', r -> 'changes'));
  end if;
  r := nx -> 'diff_rows' -> 3;
  if r -> 'changes' is distinct from '[{"field":"rate","kind":"amount","delta_pct":null,"direction":null,"na":"no_base","was":null,"now":null}]'::jsonb then
    insert into rr_failures values (format('a change from zero reads %s (no Δ%%, no direction: a zero base is an amount)', r -> 'changes'));
  end if;
  r := nx -> 'diff_rows' -> 4;
  if r -> 'changes' is distinct from '[{"field":"zone_rates","kind":"structure","delta_pct":null,"direction":null,"na":null,"was":null,"now":null}]'::jsonb then
    insert into rr_failures values (format('a zone-rate change reads %s', r -> 'changes'));
  end if;
  r := nx -> 'diff_rows' -> 5;
  if r ->> 'source_cell' <> 'FCL Q1!H7' or r -> 'old_valid' <> 'null'::jsonb or r -> 'new_valid' <> '{"from":"2027-01-01","to":"2027-03-31"}'::jsonb then
    insert into rr_failures values (format('an added row reads %s', r));
  end if;
  r := nx -> 'diff_rows' -> 6;
  if r ->> 'source_cell' <> 'FCL Q4!G8' or r -> 'new_valid' <> 'null'::jsonb or r ->> 'prev_cell' is not null then
    insert into rr_failures values (format('a removed row reads %s (its cell is the old line''s)', r));
  end if;
  if nx -> 'coverage' is distinct from
     '[{"mode":"FCL","carrier":"Northwind Lines","origin":"DEHAM","destination":"CNNGB","before":[],"after":["42G1"],"status":"added"},
       {"mode":"FCL","carrier":"Northwind Lines","origin":"DEHAM","destination":"CNSHA","before":["22G1"],"after":["22G1"],"status":"kept"},
       {"mode":"FCL","carrier":"Northwind Lines","origin":"DEHAM","destination":"SGSIN","before":["22G1"],"after":[],"status":"dropped"}]'::jsonb then
    insert into rr_failures values (format('the coverage reads %s', nx -> 'coverage'));
  end if;
  -- before activation: the same tariff id is replaced; the mapping's other active snapshot is retired from the earliest start
  if (select jsonb_agg(jsonb_build_array(s ->> 'tariff_id', s ->> 'version', s ->> 'role', s ->> 'status') order by s ->> 'tariff_id') from jsonb_array_elements(nx -> 'supersedes' -> 'snapshots') s)
     is distinct from '[["proof-fcl-q4","q4","retires","active"],["proof-fcl-spot","s1","replaces","active"]]'::jsonb
     or nx -> 'supersedes' ->> 'retired_from' <> '2027-01-01' or (nx -> 'supersedes' ->> 'truncated')::boolean then
    insert into rr_failures values (format('what activation supersedes reads %s', nx -> 'supersedes'));
  end if;
  -- after activation: the snapshots it wrote, with who activated them
  if (select jsonb_agg(jsonb_build_array(s ->> 'tariff_id', s ->> 'role', s ->> 'status', s ->> 'activated_by_email', (s ->> 'lines')::int) order by s ->> 'tariff_id') from jsonb_array_elements(prev -> 'supersedes' -> 'snapshots') s)
     is distinct from '[["proof-fcl-q4","written","active","rr-reviewer@test.local",1],["proof-fcl-spot","written","active","rr-reviewer@test.local",1]]'::jsonb
     or prev -> 'import' ->> 'status' <> 'activated' or prev -> 'import' ->> 'activated_by_email' <> 'rr-reviewer@test.local' then
    insert into rr_failures values (format('the activated import reads %s / %s', prev -> 'import', prev -> 'supersedes'));
  end if;
  -- the list: this tenant's imports newest first, with the database's counts and the diff's counts only
  if (select jsonb_agg(i ->> 'file_name' order by o) from jsonb_array_elements((select o.v from rr_out o where o.k = 'list')) with ordinality x(i, o))
     is distinct from '["blocked.xlsx","next.xlsx","prev.xlsx"]'::jsonb then
    insert into rr_failures values (format('the list reads %s', (select o.v from rr_out o where o.k = 'list')));
  end if;
  if (select i from jsonb_array_elements((select o.v from rr_out o where o.k = 'list')) i where i ->> 'file_name' = 'next.xlsx') is distinct from
     (select jsonb_build_object('id', id, 'status', 'ready', 'file_name', 'next.xlsx', 'mapping_id', 'proof/fcl', 'mapping_version', 1,
        'created_at', (select created_at from public.rate_imports where id = rr_imp.id), 'blocking', 0, 'warnings', 3, 'tariffs', 2, 'lines', 3,
        'valid_from', '2027-01-01', 'valid_to', '2027-03-31', 'activated_at', null,
        'diff_counts', '{"ADDED":1,"REMOVED":1,"CHANGED":5,"VALIDITY_ONLY":1,"UNCHANGED":3}'::jsonb) from rr_imp where k = 'next') then
    insert into rr_failures values (format('a list item reads %s', (select i from jsonb_array_elements((select o.v from rr_out o where o.k = 'list')) i where i ->> 'file_name' = 'next.xlsx')));
  end if;
  if jsonb_array_length((select o.v from rr_out o where o.k = 'list_probe')) <> 2 then
    insert into rr_failures values ('the list does not read p_limit + 1 rows (the probe that says "more")');
  end if;
  if (select o.v from rr_out o where o.k = 'viewer_list') is distinct from (select o.v from rr_out o where o.k = 'list') then
    insert into rr_failures values ('the viewer''s list differs from the reviewer''s');
  end if;
  if (select jsonb_agg(i ->> 'file_name') from jsonb_array_elements((select o.v from rr_out o where o.k = 'other_list')) i) is distinct from '["other.xlsx"]'::jsonb
     or (select jsonb_agg(distinct s ->> 'file_name') from jsonb_array_elements((select o.v from rr_out o where o.k = 'other_snaps') -> 'snapshots') s) is distinct from '["other.xlsx"]'::jsonb
     or (select o.v from rr_out o where o.k = 'other_pending') <> '0'::jsonb then
    insert into rr_failures values ('another tenant''s member reads rows that are not its own');
  end if;
  -- the snapshots: this tenant's, active first, never the tariff, its provenance or its hashes
  if (select jsonb_agg(jsonb_build_array(s ->> 'tariff_id', s ->> 'status', s ->> 'file_name', s -> 'modes', (s ->> 'lines')::int) order by s ->> 'tariff_id')
        from jsonb_array_elements((select o.v from rr_out o where o.k = 'snaps') -> 'snapshots') s)
     is distinct from '[["proof-fcl-q4","active","prev.xlsx",["FCL"],1],["proof-fcl-spot","active","prev.xlsx",["FCL"],1]]'::jsonb
     or ((select o.v from rr_out o where o.k = 'snaps') ->> 'truncated')::boolean then
    insert into rr_failures values (format('the snapshots read %s', (select o.v from rr_out o where o.k = 'snaps')));
  end if;
  if (select o.v from rr_out o where o.k = 'pending') <> '2'::jsonb then
    insert into rr_failures values (format('pending reads %s (expected 2: one ready, one blocked)', (select o.v from rr_out o where o.k = 'pending')));
  end if;
end $$;

-- ── 6b. no hash over an amount-bearing document reaches a member ──────────────────────────────────────────────────
-- a rejection (of the blocked import), so its audit row exists
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e420000-0000-4000-8000-0000000000a1"}', true);
select public.reject_rate_import((select id from rr_imp where k = 'blocked'), 'proof: wrong sheet');
reset role;
create function pg_temp.hash_keys(v jsonb) returns text[] language sql immutable as $$
  select coalesce(array_agg(distinct k), '{}')
    from jsonb_path_query(v, 'strict $.**') j, lateral jsonb_object_keys(case when jsonb_typeof(j) = 'object' then j else '{}'::jsonb end) k
   where k in ('diff_hash', 'content_hash', 'canonical_hash')
$$;
do $$
declare v_act jsonb := (select o.v from rr_out o where o.k = 'act_prev');
begin
  if cardinality(pg_temp.hash_keys(v_act)) > 0 or cardinality(pg_temp.hash_keys((select o.v from rr_out o where o.k = 'act_again'))) > 0 then
    insert into rr_failures values (format('activate_rate_import returns hashes: %s', pg_temp.hash_keys(v_act)));
  end if;
  if (select o.v from rr_out o where o.k = 'act_again') is distinct from v_act or v_act ->> 'import_id' is distinct from (select id::text from rr_imp where k = 'prev')
     or jsonb_array_length(v_act -> 'snapshots') <> 2 then
    insert into rr_failures values (format('the activation''s return value reads %s', v_act));
  end if;
  if exists (select 1 from public.audit_log a
              where a.tenant_id in ('0e420000-0000-4000-8000-0000000000a1', '0e420000-0000-4000-8000-0000000000b1')
                and a.event in ('rate_import_activated', 'rate_import_rejected') and cardinality(pg_temp.hash_keys(a.detail)) > 0) then
    insert into rr_failures values ('an activation or rejection audit row carries a diff, content or canonical hash');
  end if;
  if (select count(*) from public.audit_log a where a.tenant_id = '0e420000-0000-4000-8000-0000000000a1'
        and a.event in ('rate_import_activated', 'rate_import_rejected')
        and a.detail ->> 'import_id' in (select id::text from rr_imp where k in ('prev', 'blocked'))) <> 2 then
    insert into rr_failures values ('the activation and rejection audit rows do not name their imports');
  end if;
  -- integrity stays on the import row (which members can no longer read): the full record, with its hashes
  if (select i.activation ->> 'diff_hash' = i.diff_hash and jsonb_path_exists(i.activation, '$.snapshots[*].content_hash')
        from public.rate_imports i where i.id = (select id from rr_imp where k = 'prev')) is not true then
    insert into rr_failures values ('the import row no longer keeps its full activation record');
  end if;
end $$;

-- ── 6c. another tenant's colliding active snapshots never appear in what this tenant's activation supersedes ─────────
-- (tenant B holds active snapshots of A's mapping id — other-fcl — and of A's tariff id — proof-fcl-spot b1)
create function pg_temp.sup_has(v jsonb, p_tariff text, p_version text) returns boolean language sql immutable as $$
  select exists (select 1 from jsonb_array_elements(v -> 'supersedes' -> 'snapshots') s where s ->> 'tariff_id' = p_tariff and s ->> 'version' = p_version)
$$;
do $$
begin
  if pg_temp.sup_has((select o.v from rr_out o where o.k = 'next'), 'proof-fcl-spot', 'b1') or pg_temp.sup_has((select o.v from rr_out o where o.k = 'next'), 'other-fcl', 'o1') then
    insert into rr_failures values ('another tenant''s active snapshot appears in what this tenant''s activation supersedes');
  end if;
  -- the after-activation branch is tenant-safe by construction: a snapshot names its import and its superseding import
  -- through composite foreign keys with its own tenant_id (so its tenant guard cannot be shown load-bearing by a mutant)
  if (select count(*) from pg_constraint c where c.conrelid = 'public.tariff_snapshots'::regclass and c.contype = 'f'
        and c.confrelid = 'public.rate_imports'::regclass and array_length(c.conkey, 1) = 2) <> 2 then
    insert into rr_failures values ('tariff_snapshots lost a (tenant_id, import) foreign key');
  end if;
end $$;

-- ── 7. every guard has teeth: mutate it away, re-run its check, and the check must fail ──────────────────────────────
create function pg_temp.mutate(p_fn regprocedure, p_from text, p_to text) returns void language plpgsql as $f$
declare d text := pg_get_functiondef(p_fn); m text := replace(pg_get_functiondef(p_fn), p_from, p_to);
begin
  if m = d then raise exception 'MUTATION SETUP: % does not contain %', p_fn, p_from; end if;
  insert into mut_orig values (p_fn, d) on conflict (fn) do nothing;
  execute m;
end $f$;
create function pg_temp.restore(p_fn regprocedure) returns void language plpgsql as $f$
begin
  execute (select def from mut_orig where fn = p_fn);
  delete from mut_orig where fn = p_fn;
end $f$;
create temp table mut_runs (guard text primary key, caught boolean) on commit drop;
grant insert, select on mut_runs to authenticated;

-- M1 the session guard (QA401)
select pg_temp.mutate('public.rate_import_report(uuid, text, integer, integer, integer)', 'if v_uid is null then', 'if false then');
set local role authenticated;
select set_config('request.jwt.claims', '', true);
insert into mut_runs select 'session', pg_temp.refused(format('select public.rate_import_report(%L)', (select id from rr_imp where k = 'next')), 'QA401') is not null;
reset role;
select pg_temp.restore('public.rate_import_report(uuid, text, integer, integer, integer)');

-- M2 the company-role guard (QA403)
select pg_temp.mutate('public.rate_import_list(timestamptz, uuid, timestamptz, uuid, integer)', 'if v_tenant is null or v_role is null then', 'if false then');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e420000-0000-4000-8000-0000000000c1"}', true);
insert into mut_runs select 'role', pg_temp.refused('select public.rate_import_list()', 'QA403') is not null;
reset role;
select pg_temp.restore('public.rate_import_list(timestamptz, uuid, timestamptz, uuid, integer)');

-- M3 the report's tenant scope (QA404 for another tenant's member)
select pg_temp.mutate('public.rate_import_report(uuid, text, integer, integer, integer)', 'i.tenant_id = v_tenant', 'true');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e420000-0000-4000-8000-0000000000b1"}', true);
insert into mut_runs select 'report tenant', pg_temp.refused(format('select public.rate_import_report(%L)', (select id from rr_imp where k = 'next')), 'QA404') is not null;
reset role;
select pg_temp.restore('public.rate_import_report(uuid, text, integer, integer, integer)');

-- M4 the list's tenant scope
select pg_temp.mutate('public.rate_import_list(timestamptz, uuid, timestamptz, uuid, integer)', 'i.tenant_id = v_tenant', 'true');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e420000-0000-4000-8000-0000000000b1"}', true);
insert into mut_runs select 'list tenant', jsonb_array_length(public.rate_import_list()) <> 1;
reset role;
select pg_temp.restore('public.rate_import_list(timestamptz, uuid, timestamptz, uuid, integer)');

-- M5 the snapshot list's tenant scope
select pg_temp.mutate('public.rate_snapshot_list(integer)', 's.tenant_id = v_tenant', 'true');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e420000-0000-4000-8000-0000000000b1"}', true);
insert into mut_runs select 'snapshots tenant', jsonb_array_length(public.rate_snapshot_list() -> 'snapshots') <> 0;
reset role;
select pg_temp.restore('public.rate_snapshot_list(integer)');

-- M6 the diff row's allowlist (a row that also carried its side's amount)
select pg_temp.mutate('public.rate_diff_row(jsonb)', '''source_cell'', v_src,', '''source_cell'', v_src, ''amount'', v_side ->> ''amount'',');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e420000-0000-4000-8000-0000000000a1"}', true);
insert into mut_runs select 'diff allowlist', pg_temp.amount_free('mutant', public.rate_import_report((select id from rr_imp where k = 'next'))) is not null;
reset role;
select pg_temp.restore('public.rate_diff_row(jsonb)');

-- M7 the issues' allowlist (an issue that also carried its message)
select pg_temp.mutate('public.rate_import_report(uuid, text, integer, integer, integer)', '''severity'', case', '''message'', i ->> ''message'', ''severity'', case');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e420000-0000-4000-8000-0000000000a1"}', true);
insert into mut_runs select 'issue allowlist', pg_temp.amount_free('mutant', public.rate_import_report((select id from rr_imp where k = 'next'))) is not null;
reset role;
select pg_temp.restore('public.rate_import_report(uuid, text, integer, integer, integer)');

-- M8 the cell filter (a sheet name that states an amount)
select pg_temp.mutate('public.rate_cell_ref(text)', 'public.rate_safe_text(', 'coalesce(');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e420000-0000-4000-8000-0000000000a1"}', true);
insert into mut_runs select 'cell filter', pg_temp.amount_free('mutant', public.rate_import_report((select id from rr_imp where k = 'next'))) is not null;
reset role;
select pg_temp.restore('public.rate_cell_ref(text)');

-- M9 the rounding rule (two decimals instead of one)
select pg_temp.mutate('public.rate_diff_change(jsonb, boolean)', '* 100 / abs(v_o), 1)', '* 100 / abs(v_o), 2)');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e420000-0000-4000-8000-0000000000a1"}', true);
insert into mut_runs select 'rounding', pg_temp.rounding(public.rate_import_report((select id from rr_imp where k = 'next'))) is not null;
reset role;
select pg_temp.restore('public.rate_diff_change(jsonb, boolean)');

-- M10 the zero base (a direction from a zero old value would state that amount)
select pg_temp.mutate('public.rate_diff_change(jsonb, boolean)', 'v_na := ''no_base'';', 'v_na := ''no_base''; v_dir := case sign(v_n - v_o) when 1 then ''up'' else ''down'' end;');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e420000-0000-4000-8000-0000000000a1"}', true);
insert into mut_runs
  select 'zero base', (select c from jsonb_array_elements(public.rate_import_report((select id from rr_imp where k = 'next')) -> 'diff_rows') r,
                         jsonb_array_elements(r -> 'changes') c where r ->> 'charge' = 'ETS') is distinct from
                      '{"field":"rate","kind":"amount","delta_pct":null,"direction":null,"na":"no_base","was":null,"now":null}'::jsonb;
reset role;
select pg_temp.restore('public.rate_diff_change(jsonb, boolean)');

-- M11 the supersede preview's tenant guard (pending branch): B's snapshot of A's tariff id would be listed
select pg_temp.mutate('public.rate_import_report(uuid, text, integer, integer, integer)', 's.tenant_id = v_tenant and s.status = ''active''', 's.status = ''active''');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e420000-0000-4000-8000-0000000000a1"}', true);
insert into rr_out values ('m11', public.rate_import_report((select id from rr_imp where k = 'next')));
insert into mut_runs select 'supersede tenant (tariff id)', pg_temp.sup_has((select o.v from rr_out o where o.k = 'm11'), 'proof-fcl-spot', 'b1');
-- … while the inner guard of the mapping path still keeps B's snapshot of A's mapping id out
insert into rr_failures select 'with the outer tenant guard removed, the mapping path''s own tenant guard let B''s snapshot of A''s mapping in'
  where pg_temp.sup_has((select o.v from rr_out o where o.k = 'm11'), 'other-fcl', 'o1');
reset role;
-- M12 … and with the mapping path's tenant guard removed too, B's snapshot of A's mapping id is listed
select pg_temp.mutate('public.rate_import_report(uuid, text, integer, integer, integer)', 'mp.tenant_id = v_tenant', 'true');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e420000-0000-4000-8000-0000000000a1"}', true);
insert into mut_runs select 'supersede tenant (mapping id)', pg_temp.sup_has(public.rate_import_report((select id from rr_imp where k = 'next')), 'other-fcl', 'o1');
reset role;
select pg_temp.restore('public.rate_import_report(uuid, text, integer, integer, integer)');

-- M13 the pending count's tenant guard (B has nothing pending; A has)
select pg_temp.mutate('public.rate_imports_pending()', 'i.tenant_id = v_tenant', 'true');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e420000-0000-4000-8000-0000000000b1"}', true);
insert into mut_runs select 'pending tenant', public.rate_imports_pending() <> 0;
reset role;
select pg_temp.restore('public.rate_imports_pending()');

-- M14 the activation's public copy (its return value would carry the hashes again)
select pg_temp.mutate('public.rate_activation_public(jsonb)', '(a - ''diff_hash'')', 'a');
insert into mut_runs select 'activation without hashes',
  cardinality(pg_temp.hash_keys(public.rate_activation_public((select i.activation from public.rate_imports i where i.id = (select id from rr_imp where k = 'prev'))))) > 0;
select pg_temp.restore('public.rate_activation_public(jsonb)');

do $$
begin
  insert into rr_failures select format('mutation "%s" survived: its check did not catch the guard''s removal', guard) from mut_runs where not caught;
  if (select count(*) from mut_runs) <> 14 then
    insert into rr_failures values (format('expected 14 mutation runs, got %s', (select count(*) from mut_runs)));
  end if;
  if exists (select 1 from mut_orig) then
    insert into rr_failures values ('a mutated function was not restored');
  end if;
end $$;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from rr_failures;
  if v_fail is not null then
    raise exception E'DASH RATE READS FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'PASS: the rate pages read reports, diffs (server Δ%), coverage and snapshots with no amount, scoped to the caller''s tenant; direct reads are closed; every guard is load-bearing' as result;
