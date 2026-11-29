-- Dashboard Stage 2 (migration 0042): the imports list stays fast on real-sized imports.
-- Proves: with 60 imports of 5,000 rate lines each (and a 5,000-row diff each), rate_import_list answers a page in well
-- under 300 ms — it reads each import's stored summary (rate_import_summaries: tariff and line counts, validity span,
-- issue counts, diff counts — written by a trigger when the import is created, backfilled by 0042), never walking a
-- tariff's lines, the issues or the diff; and the summary agrees with the import it summarises. Timed three times after
-- one warm-up call; the slowest must be under 300 ms. Failures are collected and raised together. Rolls back.
begin;

create temp table perf_failures (msg text) on commit drop;
create temp table perf_times (n int, ms numeric) on commit drop;
grant insert, select on perf_failures, perf_times to authenticated;

insert into public.tenants (id, name) values ('0e420000-0000-4000-8000-0000000000f1', 'Rate List Perf Tenant');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000', '1e420000-0000-4000-8000-0000000000f1', 'authenticated', 'authenticated', 'rr-perf@test.local', now(), now());
insert into public.profiles (user_id, tenant_id, role) values ('1e420000-0000-4000-8000-0000000000f1', '0e420000-0000-4000-8000-0000000000f1', 'reviewer');

-- one 5,000-line tariff and a 5,000-row diff, stored on 60 imports (written as the owner, as create_rate_import does)
insert into public.rate_mappings (tenant_id, mapping_id, version, spec, fingerprint)
values ('0e420000-0000-4000-8000-0000000000f1', 'perf/fcl', 1, '{"mapping":"perf/fcl"}', 'fp-perf');
do $$
declare
  v_lines jsonb := (select jsonb_agg(jsonb_build_object('id', 'perf:' || g, 'offer_id', 'o1', 'mode', 'FCL', 'carrier', 'Perf Line ' || (g % 7),
                     'origin', jsonb_build_object('unlocode', 'DEHAM'), 'destination', jsonb_build_object('unlocode', 'CN' || lpad((g % 500)::text, 3, '0')),
                     'equipment', '22G1', 'priority', 0, 'price_kind', 'BUY', 'source_ref', 'perf!A' || g,
                     'charges', jsonb_build_array(jsonb_build_object('id', 'OF', 'code', 'OF', 'description', 'Ocean freight', 'category', 'FREIGHT',
                                                                      'basis', 'PER_CONTAINER', 'rate', (1000 + g)::text, 'currency', 'USD'))))
                    from generate_series(1, 5000) g);
  v_rows jsonb := (select jsonb_agg(jsonb_build_object('bucket', 'ADDED', 'key', jsonb_build_object('mode', 'FCL', 'carrier', 'Perf Line', 'origin', 'DEHAM',
                     'destination', 'CN' || g, 'equipment', '22G1', 'charge', 'OF', 'price_kind', 'BUY'), 'key_text', 'k' || g, 'old', null,
                     'new', jsonb_build_object('tariff_id', 'perf', 'line_id', 'perf:' || g, 'valid_from', '2027-01-01', 'valid_to', '2027-03-31',
                                               'amount', (1000 + g) || ' USD', 'source', 'Perf!G' || g), 'changes', '[]'::jsonb, 'max_abs_delta_pct', null))
                   from generate_series(1, 5000) g);
  i int;
begin
  for i in 1 .. 60 loop
    insert into public.rate_imports (tenant_id, file_sha256, file_name, mapping_id, mapping_version, status, issues, reconciliation, tariffs, diff, created_by, created_at)
    values ('0e420000-0000-4000-8000-0000000000f1', lpad(to_hex(i), 64, '0'), 'perf-' || i || '.xlsx', 'perf/fcl', 1, 'ready',
            '[{"code":"INGEST_NOTE_IGNORED","severity":"warn","cell":"Perf!A1"}]'::jsonb,
            '{"tables":[],"totals":{"mapped":5000,"skipped":0,"rejected":0,"lines":5000}}'::jsonb,
            jsonb_build_array(jsonb_build_object('id', 'perf-' || i, 'tenant_id', '0e420000-0000-4000-8000-0000000000f1', 'version', 'v1',
                                                 'valid_from', '2027-01-01', 'valid_to', '2027-03-31', 'lines', v_lines)),
            jsonb_build_object('rows', v_rows, 'counts', '{"ADDED":5000,"REMOVED":0,"CHANGED":0,"VALIDITY_ONLY":0,"UNCHANGED":0}'::jsonb, 'coverage', '[]'::jsonb),
            'perf', now() - make_interval(mins => i));
  end loop;
end $$;

-- the stored summary agrees with the import (counted the slow way here, once)
do $$
begin
  if to_regclass('public.rate_import_summaries') is null then
    insert into perf_failures values ('no stored import summary (rate_import_summaries)');
  elsif exists (select 1 from public.rate_imports i left join public.rate_import_summaries m on m.import_id = i.id
                 where i.tenant_id = '0e420000-0000-4000-8000-0000000000f1'
                   and (m.import_id is null or m.tariffs <> 1 or m.lines <> 5000 or m.valid_from <> '2027-01-01' or m.valid_to <> '2027-03-31'
                        or m.warnings <> 1 or m.blocking <> 0 or (m.diff_counts ->> 'ADDED')::int <> 5000)) then
    insert into perf_failures values ('an import''s stored summary is missing or disagrees with the import');
  end if;
end $$;

-- the list, timed as the reviewer
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e420000-0000-4000-8000-0000000000f1"}', true);
do $$
declare t0 timestamptz; v jsonb; k int;
begin
  perform public.rate_import_list(p_limit => 50);  -- warm-up
  for k in 1 .. 3 loop
    t0 := clock_timestamp();
    v := public.rate_import_list(p_limit => 50);
    insert into perf_times values (k, round(extract(epoch from clock_timestamp() - t0) * 1000, 1));
  end loop;
  if jsonb_array_length(v) <> 51 or (v -> 0 ->> 'lines')::int <> 5000 then
    insert into perf_failures values (format('the list page reads %s items, the first with %s lines', jsonb_array_length(v), v -> 0 ->> 'lines'));
  end if;
  if (select max(ms) from perf_times) >= 300 then
    insert into perf_failures values (format('rate_import_list took %s ms (60 imports × 5,000 lines; must be under 300 ms)', (select string_agg(t.ms::text, ' / ' order by t.n) from perf_times t)));
  end if;
end $$;
reset role;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from perf_failures;
  if v_fail is not null then
    raise exception E'DASH RATE LIST PERF FAIL:\n%', v_fail;
  end if;
end $$;

select format('PASS: rate_import_list over 60 imports × 5,000 lines: %s ms (three runs after a warm-up)',
              (select string_agg(ms::text, ' / ' order by n) from perf_times)) as result;

rollback;
