-- 0038 — P2a review fixes to rate ingestion (0036 tables and RPCs, 0037 read path). Apply after 0036 and
-- 0037 (docs/setup/p2a-deploy.md). The contract the database reads from packages/rates (owner-decided):
--   reconciliation  { "tables": [TableReconciliation, …], "totals": { "mapped", "skipped", "rejected", "lines" } }
--                   — every total a non-negative integer; any other shape is refused with an error naming it.
--   tariffs[].tenant_id  the import's tenant as a uuid in any spelling (compared as a uuid, not as text);
--                   stored in its canonical spelling, since the worker's loader compares it as text.
--   tariffs[].lines[].valid_from / valid_to  optional (a missing one is the tariff's), YYYY-MM-DD calendar
--                   dates when given. Neither a tariff nor a line may end before it starts.
-- Proofs: supabase/tests/p2a_rate_*.sql; ASSUMPTIONS N10+.

-- ── create_rate_import: the worker / CLI stores one import (service_role) ─────────────────────────
-- 0036's rules, plus: the reconciliation shape and the tenant comparison above, and validity order.
create or replace function public.create_rate_import(
  p_tenant_id uuid, p_file_sha256 text, p_file_name text,
  p_mapping_id text, p_mapping_version int, p_mapping_spec jsonb, p_mapping_fingerprint text,
  p_issues jsonb, p_reconciliation jsonb, p_tariffs jsonb, p_diff jsonb, p_created_by text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_issue jsonb; v_t jsonb; v_ids text[] := '{}'; v_blocked boolean := false;
  v_map public.rate_mappings; v_id uuid; v_d date; v_tariffs jsonb; v_line text; v_lfrom text; v_lto text;
begin
  if p_tenant_id is null or not exists (select 1 from public.tenants t where t.id = p_tenant_id) then
    raise exception 'create_rate_import: unknown tenant %', p_tenant_id using errcode = 'check_violation';
  end if;
  if jsonb_typeof(p_issues) is distinct from 'array' then
    raise exception 'create_rate_import: issues must be a JSON array' using errcode = 'check_violation';
  end if;
  for v_issue in select value from jsonb_array_elements(p_issues) loop
    if jsonb_typeof(v_issue) is distinct from 'object'
       or coalesce(v_issue ->> 'code', '') !~ '^[A-Z][A-Z0-9_]{1,63}$'
       or coalesce(v_issue ->> 'severity', '') not in ('block', 'warn') then
      raise exception 'create_rate_import: malformed issue % (expected {"code": UPPER_SNAKE, "severity": "block" | "warn"})', left(v_issue::text, 200)
        using errcode = 'check_violation';
    end if;
    if v_issue ->> 'severity' = 'block' then
      v_blocked := true;
    end if;
  end loop;
  if jsonb_typeof(p_reconciliation) is distinct from 'object'
     or jsonb_typeof(p_reconciliation -> 'tables') is distinct from 'array'
     or jsonb_typeof(p_reconciliation -> 'totals') is distinct from 'object'
     or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p_reconciliation -> 'tables') = 'array'
                                                          then p_reconciliation -> 'tables' else '[]'::jsonb end) t
                 where jsonb_typeof(t) is distinct from 'object')
     or exists (select 1 from unnest(array['mapped', 'skipped', 'rejected', 'lines']) k
                 where case when jsonb_typeof(p_reconciliation -> 'totals' -> k) = 'number'
                            then (p_reconciliation -> 'totals' -> k)::numeric < 0 or (p_reconciliation -> 'totals' -> k)::numeric % 1 <> 0
                            else true end) then
    raise exception 'create_rate_import: reconciliation must be {"tables": [{…}, …], "totals": {"mapped", "skipped", "rejected", "lines"}} with non-negative integer totals, got %',
      left(coalesce(p_reconciliation::text, 'null'), 200) using errcode = 'check_violation';
  end if;
  if jsonb_typeof(p_diff) is distinct from 'object' then
    raise exception 'create_rate_import: the diff must be a JSON object' using errcode = 'check_violation';
  end if;
  if jsonb_typeof(p_tariffs) is distinct from 'array' or jsonb_array_length(p_tariffs) > 50 then
    raise exception 'create_rate_import: tariffs must be a JSON array of at most 50 tariffs' using errcode = 'check_violation';
  end if;
  if not v_blocked and jsonb_array_length(p_tariffs) = 0 then
    raise exception 'create_rate_import: an import without a blocking issue must carry its tariffs' using errcode = 'check_violation';
  end if;
  for v_t in select value from jsonb_array_elements(p_tariffs) loop
    if jsonb_typeof(v_t) is distinct from 'object' or coalesce(v_t ->> 'id', '') !~ '^[A-Za-z0-9._:-]{1,80}$'
       or coalesce(length(v_t ->> 'version'), 0) not between 1 and 60 then
      raise exception 'create_rate_import: every tariff needs an id and a version' using errcode = 'check_violation';
    end if;
    -- a uuid, compared as one (an upper-case spelling is the same tenant); stored canonical, below
    if (case when pg_input_is_valid(coalesce(v_t ->> 'tenant_id', ''), 'uuid') then (v_t ->> 'tenant_id')::uuid is distinct from p_tenant_id
             else true end) then
      raise exception 'create_rate_import: tariff % belongs to another tenant (%)', v_t ->> 'id', coalesce(v_t ->> 'tenant_id', 'none')
        using errcode = 'check_violation';
    end if;
    if (v_t ->> 'id') = any (v_ids) then
      raise exception 'create_rate_import: two tariffs share the id %', v_t ->> 'id' using errcode = 'check_violation';
    end if;
    v_ids := v_ids || (v_t ->> 'id');
    if coalesce(v_t ->> 'valid_from', '') !~ '^\d{4}-\d{2}-\d{2}$'
       or (v_t ? 'valid_to' and coalesce(v_t ->> 'valid_to', '') !~ '^\d{4}-\d{2}-\d{2}$') then
      raise exception 'create_rate_import: tariff % needs valid_from (and valid_to, unless INGEST_UFN) as YYYY-MM-DD', v_t ->> 'id'
        using errcode = 'check_violation';
    end if;
    begin
      v_d := (v_t ->> 'valid_from')::date;
      v_d := (v_t ->> 'valid_to')::date;
    exception when others then
      raise exception 'create_rate_import: tariff % has a validity date that is not a calendar date', v_t ->> 'id' using errcode = 'check_violation';
    end;
    if jsonb_typeof(v_t -> 'lines') is distinct from 'array' or jsonb_array_length(v_t -> 'lines') = 0
       or exists (select 1 from jsonb_array_elements(v_t -> 'lines') l
                   where jsonb_typeof(l) is distinct from 'object'
                      or not (array[coalesce(l ->> 'mode', '')] <@ array['FCL', 'LCL', 'BARGE', 'RAIL', 'AIR', 'LTL', 'FTL']::text[])) then
      raise exception 'create_rate_import: tariff % needs lines, each with a core tariff mode', v_t ->> 'id' using errcode = 'check_violation';
    end if;
    -- validity order (the interpreter flags it too; the database is the backstop): neither the tariff nor
    -- any line may end before it starts — a line's missing date is its tariff's
    if (v_t ->> 'valid_to')::date < (v_t ->> 'valid_from')::date then
      raise exception 'create_rate_import: tariff % ends (valid_to %) before it starts (valid_from %)', v_t ->> 'id', v_t ->> 'valid_to', v_t ->> 'valid_from'
        using errcode = 'check_violation';
    end if;
    v_line := (select coalesce(l ->> 'id', '(no id)') from jsonb_array_elements(v_t -> 'lines') l
                where exists (select 1 from unnest(array['valid_from', 'valid_to']) k
                               where l ? k and not (jsonb_typeof(l -> k) = 'string' and (l ->> k) ~ '^\d{4}-\d{2}-\d{2}$' and pg_input_is_valid(l ->> k, 'date')))
                limit 1);
    if v_line is not null then
      raise exception 'create_rate_import: line % of tariff % has a validity date that is not a YYYY-MM-DD calendar date', v_line, v_t ->> 'id'
        using errcode = 'check_violation';
    end if;
    select coalesce(l ->> 'id', '(no id)'), coalesce(l ->> 'valid_from', v_t ->> 'valid_from'), coalesce(l ->> 'valid_to', v_t ->> 'valid_to')
      into v_line, v_lfrom, v_lto
      from jsonb_array_elements(v_t -> 'lines') l
     where coalesce(l ->> 'valid_to', v_t ->> 'valid_to')::date < coalesce(l ->> 'valid_from', v_t ->> 'valid_from')::date
     limit 1;
    if found then
      raise exception 'create_rate_import: line % of tariff % ends (valid_to %) before it starts (valid_from %)', v_line, v_t ->> 'id', v_lto, v_lfrom
        using errcode = 'check_violation';
    end if;
  end loop;
  -- every tariff names the tenant in its canonical spelling (the worker's loader compares it as text)
  v_tariffs := (select coalesce(jsonb_agg(jsonb_set(e.t, '{tenant_id}', to_jsonb(p_tenant_id::text)) order by e.ord), '[]'::jsonb)
                  from jsonb_array_elements(p_tariffs) with ordinality e(t, ord));

  -- the mapping: stored once per version; the same version with another spec is refused (invariant 8)
  if jsonb_typeof(p_mapping_spec) is distinct from 'object' then
    raise exception 'create_rate_import: the mapping spec must be a JSON object' using errcode = 'check_violation';
  end if;
  insert into public.rate_mappings (tenant_id, mapping_id, version, spec, fingerprint)
  values (p_tenant_id, p_mapping_id, p_mapping_version, p_mapping_spec, p_mapping_fingerprint)
  on conflict (tenant_id, mapping_id, version) do nothing;
  select * into v_map from public.rate_mappings m
   where m.tenant_id = p_tenant_id and m.mapping_id = p_mapping_id and m.version = p_mapping_version;
  if v_map.spec is distinct from p_mapping_spec or v_map.fingerprint is distinct from p_mapping_fingerprint then
    raise exception 'create_rate_import: mapping % version % is already stored with a different spec — a changed mapping needs a new version', p_mapping_id, p_mapping_version
      using errcode = 'check_violation';
  end if;

  select i.id into v_id from public.rate_imports i
   where i.tenant_id = p_tenant_id and i.file_sha256 = p_file_sha256 and i.file_name = p_file_name
     and i.mapping_id = p_mapping_id and i.mapping_version = p_mapping_version
     and i.issues = p_issues and i.reconciliation = p_reconciliation and i.tariffs = v_tariffs and i.diff = p_diff
   order by i.created_at
   limit 1;
  if v_id is not null then
    return v_id;
  end if;

  insert into public.rate_imports (tenant_id, file_sha256, file_name, mapping_id, mapping_version, status,
                                   issues, reconciliation, tariffs, diff, created_by)
  values (p_tenant_id, p_file_sha256, p_file_name, p_mapping_id, p_mapping_version,
          case when v_blocked then 'blocked' else 'ready' end,
          p_issues, p_reconciliation, v_tariffs, p_diff, p_created_by)
  returning id into v_id;
  return v_id;
end; $$;

-- ── grants (lint: hardening_function_privileges.sql) ──────────────────────────────────────────────
revoke all on function public.create_rate_import(uuid, text, text, text, int, jsonb, text, jsonb, jsonb, jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function public.create_rate_import(uuid, text, text, text, int, jsonb, text, jsonb, jsonb, jsonb, jsonb, text) to service_role;
