-- 0038 — P2a review fixes to rate ingestion (0036 tables and RPCs, 0037 read path). Apply after 0036 and
-- 0037 (docs/setup/p2a-deploy.md). The contract the database reads from packages/rates (owner-decided):
--   reconciliation  { "tables": [TableReconciliation, …], "totals": { "mapped", "skipped", "rejected", "lines" } }
--                   — every total a non-negative integer; any other shape is refused with an error naming it.
--   tariffs[].tenant_id  the import's tenant as a uuid in any spelling (compared as a uuid, not as text);
--                   stored in its canonical spelling, since the worker's loader compares it as text.
--   tariffs[].lines[].valid_from / valid_to  optional (a missing one is the tariff's), YYYY-MM-DD calendar
--                   dates when given. Neither a tariff nor a line may end before it starts.
--   provenance      { "lines": [LineProvenance, …] (packages/rates interpret.ts: line_id, tariff_id, the line's
--                   and each charge's source cell, included charge codes, validity cells), … } — optional
--                   (the 0036 signature stores {}); each line entry names one line of the import's tariffs,
--                   once. "reviewer" is the database's: written on a snapshot by activate_rate_import, so an
--                   upload carrying one is refused. Stored on rate_imports.provenance and copied, per tariff
--                   (its own lines), onto tariff_snapshots.provenance at activation, so a receipt that names a
--                   snapshot and a line id links that priced line to its sheet cells.
--
-- Activation (activate_rate_import, same signature). INGEST_UFN ("until further notice") tariffs and lines
-- arrive without valid_to, with an INGEST_UFN block issue. The reviewer's end date is accepted only when
-- that issue exists and resolves it alone (INGEST_NO_VALIDITY — no start — never). It fills valid_to on
-- each open-ended tariff and on each of its lines that has none; a line or tariff that states its end
-- keeps it. It must lie within the filled tariff's valid_from … valid_from + 400 days (the tariff-level
-- valid_from is the minimum over its lines), no line without an end may start after it, and a closed line
-- of that tariff may not end after it: that is refused, naming the line, rather than extending the tariff
-- past the date the reviewer typed — so the snapshot passes loadTariff's validity rules and its end is
-- exactly the reviewer's. A date that would fill nothing is refused. It is recorded as the reviewer's:
-- on the import (reviewer_valid_to), on each snapshot it filled (tariff_snapshots.reviewer_valid_to and
-- provenance.reviewer: date, reviewer, time, the line ids filled) and in the audit row. Every tariff is
-- checked before anything is written.
-- Supersession by supplier mapping: an activation supersedes every active snapshot of the tenant that came
-- from an import with the same mapping id (any version) — the supplier's previous sheet — as well as any
-- with one of its tariff ids (0036's rule). A snapshot of the same tariff id is superseded from that
-- tariff's new valid_from; a tariff dropped from the new sheet, or renamed (e.g. a quarter in its id), from
-- the new import's earliest valid_from — so it is retired, not left live. The result names each with its
-- cause. An import is stale (QA409) when a snapshot of one of its tariff ids or of its mapping was
-- activated after it was created: its diff was computed against the set this activation supersedes.
-- Proofs: supabase/tests/p2a_rate_*.sql; matrices: hardening_function_privileges.sql (both create_rate_import
-- signatures). ASSUMPTIONS N10+.

-- ── 1. columns ────────────────────────────────────────────────────────────────────────────────────
-- (the freeze triggers compare whole rows, so the new columns are frozen with the rest)
alter table public.rate_imports add column if not exists provenance jsonb not null default '{}'::jsonb
  constraint rate_imports_provenance check (jsonb_typeof(provenance) = 'object');
alter table public.tariff_snapshots add column if not exists provenance jsonb not null default '{}'::jsonb
  constraint tariff_snapshots_provenance check (jsonb_typeof(provenance) = 'object');
-- the reviewer's end date, when this snapshot's end is theirs (INGEST_UFN); the sheet's own end otherwise null
alter table public.tariff_snapshots add column if not exists reviewer_valid_to date
  constraint tariff_snapshots_reviewer_valid_to check (reviewer_valid_to is null or reviewer_valid_to = valid_to);

-- ── 2. create_rate_import: the worker / CLI stores one import (service_role) ──────────────────────
-- 0036's rules, plus: the reconciliation shape, the tenant comparison, validity order and provenance above.
create or replace function public.create_rate_import(
  p_tenant_id uuid, p_file_sha256 text, p_file_name text,
  p_mapping_id text, p_mapping_version int, p_mapping_spec jsonb, p_mapping_fingerprint text,
  p_issues jsonb, p_reconciliation jsonb, p_tariffs jsonb, p_diff jsonb, p_created_by text, p_provenance jsonb)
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

  -- provenance: an object; its line entries each name one line of the import, once; no "reviewer"
  if jsonb_typeof(p_provenance) is distinct from 'object' then
    raise exception 'create_rate_import: provenance must be a JSON object ({} when there is none)' using errcode = 'check_violation';
  end if;
  if p_provenance ? 'reviewer' then
    raise exception 'create_rate_import: provenance may not carry "reviewer" — the reviewer''s fields are written by activate_rate_import'
      using errcode = 'check_violation';
  end if;
  if p_provenance ? 'lines' then
    if jsonb_typeof(p_provenance -> 'lines') is distinct from 'array' then
      raise exception 'create_rate_import: provenance lines must be a JSON array of line entries' using errcode = 'check_violation';
    end if;
    if exists (select 1 from jsonb_array_elements(p_provenance -> 'lines') p
                where jsonb_typeof(p -> 'line_id') is distinct from 'string' or jsonb_typeof(p -> 'tariff_id') is distinct from 'string') then
      raise exception 'create_rate_import: every provenance line needs a line_id and a tariff_id (strings)' using errcode = 'check_violation';
    end if;
    with lines as (select t ->> 'id' as tid, l ->> 'id' as lid
                     from jsonb_array_elements(v_tariffs) t cross join lateral jsonb_array_elements(t -> 'lines') l),
         prov as (select p ->> 'tariff_id' as tid, p ->> 'line_id' as lid from jsonb_array_elements(p_provenance -> 'lines') p)
    select prov.lid, prov.tid into v_line, v_lfrom
      from prov
     where not exists (select 1 from lines where lines.tid = prov.tid and lines.lid = prov.lid)
     limit 1;
    if found then
      raise exception 'create_rate_import: provenance line % of tariff % names no line of the import', v_line, v_lfrom using errcode = 'check_violation';
    end if;
    if exists (select 1 from jsonb_array_elements(p_provenance -> 'lines') p
                group by p ->> 'tariff_id', p ->> 'line_id' having count(*) > 1) then
      raise exception 'create_rate_import: provenance names a line more than once' using errcode = 'check_violation';
    end if;
  end if;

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
     and i.provenance = p_provenance
   order by i.created_at
   limit 1;
  if v_id is not null then
    return v_id;
  end if;

  insert into public.rate_imports (tenant_id, file_sha256, file_name, mapping_id, mapping_version, status,
                                   issues, reconciliation, tariffs, diff, created_by, provenance)
  values (p_tenant_id, p_file_sha256, p_file_name, p_mapping_id, p_mapping_version,
          case when v_blocked then 'blocked' else 'ready' end,
          p_issues, p_reconciliation, v_tariffs, p_diff, p_created_by, p_provenance)
  returning id into v_id;
  return v_id;
end; $$;

-- 0036's signature keeps working: the same import without provenance (no default on p_provenance, so a
-- call by name with 12 arguments resolves to this one and one with 13 to the above — never ambiguous)
create or replace function public.create_rate_import(
  p_tenant_id uuid, p_file_sha256 text, p_file_name text,
  p_mapping_id text, p_mapping_version int, p_mapping_spec jsonb, p_mapping_fingerprint text,
  p_issues jsonb, p_reconciliation jsonb, p_tariffs jsonb, p_diff jsonb, p_created_by text)
returns uuid language sql security invoker set search_path = public as $$
  select public.create_rate_import(p_tenant_id, p_file_sha256, p_file_name, p_mapping_id, p_mapping_version, p_mapping_spec,
    p_mapping_fingerprint, p_issues, p_reconciliation, p_tariffs, p_diff, p_created_by, '{}'::jsonb)
$$;

-- ── 3. activate_rate_import: the reviewer's act ───────────────────────────────────────────────────
-- 0036's rules, plus: the INGEST_UFN fill and its attribution, and each snapshot's own lines' provenance
-- (header). Messages keep the fragments apps/web/src/lib/flash.ts matches.
create or replace function public.activate_rate_import(p_import_id uuid, p_acknowledged_warning_codes text[], p_reviewer_valid_to date default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid      uuid := auth.uid();
  v_tenant   uuid := public.auth_tenant_id();
  v_now      timestamptz := clock_timestamp();
  v_email    text;
  v_imp      public.rate_imports;
  v_blocking text[];
  v_warn     text[];
  v_missing  text[];
  v_t        jsonb;
  v_tid      text;
  v_ver      text;
  v_from     date;
  v_to       date;
  v_line     text;
  v_ldate    text;
  v_fill     jsonb;
  -- the checked tariffs, in import order, before anything is written
  v_tariffs  jsonb[] := '{}';
  v_froms    date[] := '{}';
  v_tos      date[] := '{}';
  v_fills    jsonb[] := '{}';   -- per tariff: the line ids the reviewer's date filled, or null (its end is the sheet's)
  v_i        int;
  v_new      uuid;
  v_hash     text;
  v_sprov    jsonb;
  v_ids      text[] := '{}';
  v_fromby   jsonb := '{}';    -- tariff id → its new valid_from
  v_import_from date;          -- the earliest valid_from of the import's tariffs
  v_prov     jsonb := '{}';
  v_snaps    jsonb := '[]';
  v_sup      jsonb := '[]';
  v_result   jsonb;
begin
  if v_uid is null then
    raise exception 'activate_rate_import: only an authenticated reviewer can activate an import' using errcode = 'check_violation';
  end if;
  if v_tenant is null then
    raise exception 'activate_rate_import: caller has no tenant' using errcode = 'check_violation';
  end if;
  select * into v_imp from public.rate_imports i where i.id = p_import_id and i.tenant_id = v_tenant for update;
  if not found then
    raise exception 'activate_rate_import: % is not an import of the caller''s tenant', p_import_id using errcode = 'check_violation';
  end if;
  -- idempotent: the first activation stands, and is returned as it was
  if v_imp.status in ('activated', 'superseded') then
    return v_imp.activation;
  end if;
  if v_imp.status not in ('ready', 'blocked') then
    raise exception 'activate_rate_import: % is %, not activatable', p_import_id, v_imp.status using errcode = 'check_violation';
  end if;

  -- blocking issues: the reviewer's end date resolves INGEST_UFN and nothing else
  v_blocking := array(select distinct i ->> 'code' from jsonb_array_elements(v_imp.issues) i
                       where i ->> 'severity' is distinct from 'warn' order by 1);
  if p_reviewer_valid_to is not null then
    if not ('INGEST_UFN' = any (v_blocking)) then
      raise exception 'activate_rate_import: a reviewer end date resolves INGEST_UFN only; % has no INGEST_UFN to resolve', p_import_id
        using errcode = 'check_violation';
    end if;
    v_blocking := array_remove(v_blocking, 'INGEST_UFN');
  end if;
  if cardinality(v_blocking) > 0 then
    raise exception 'activate_rate_import: % is blocked by %', p_import_id, array_to_string(v_blocking, ', ')
      || case when 'INGEST_UFN' = any (v_blocking) then ' (INGEST_UFN needs the reviewer''s end date)' else '' end
      using errcode = 'check_violation';
  end if;
  v_warn := array(select distinct i ->> 'code' from jsonb_array_elements(v_imp.issues) i where i ->> 'severity' = 'warn' order by 1);
  v_missing := array(select unnest(v_warn) except select unnest(coalesce(p_acknowledged_warning_codes, '{}')) order by 1);
  if cardinality(v_missing) > 0 then
    raise exception 'activate_rate_import: % has warnings the reviewer has not acknowledged: %', p_import_id, array_to_string(v_missing, ', ')
      using errcode = 'check_violation';
  end if;
  if jsonb_array_length(v_imp.tariffs) = 0 then
    raise exception 'activate_rate_import: % carries no tariffs', p_import_id using errcode = 'check_violation';
  end if;
  -- the diff was computed against the active snapshots of the import's time — those of its tariff ids and
  -- of its mapping, which is what this activation supersedes; a newer one of either makes it stale
  if exists (select 1 from public.tariff_snapshots s
              where s.tenant_id = v_tenant and s.status = 'active' and s.activated_at > v_imp.created_at
                and (s.tariff_id in (select t ->> 'id' from jsonb_array_elements(v_imp.tariffs) t)
                     or s.import_id in (select i.id from public.rate_imports i where i.tenant_id = v_tenant and i.mapping_id = v_imp.mapping_id))) then
    raise exception 'activate_rate_import: a tariff of % (or of its mapping %) was activated again after this import was created — re-run the import so its diff is current',
      p_import_id, v_imp.mapping_id using errcode = 'QA409';
  end if;

  -- ── every tariff is checked (and an open-ended one filled) before anything is written ──
  for v_t in select e.value from jsonb_array_elements(v_imp.tariffs) with ordinality e order by e.ordinality loop
    v_tid := v_t ->> 'id';
    v_ver := v_t ->> 'version';
    v_from := (v_t ->> 'valid_from')::date;
    v_fill := null;
    if v_t ->> 'valid_to' is null then
      -- INGEST_UFN: the reviewer's date ends the tariff and every line of it that has no end
      if p_reviewer_valid_to is null then
        raise exception 'activate_rate_import: tariff % states no end date (INGEST_UFN) — the reviewer must give one', v_tid using errcode = 'check_violation';
      end if;
      if p_reviewer_valid_to < v_from then
        raise exception 'activate_rate_import: the reviewer end date % is before tariff %''s valid_from % — the tariff would end before it starts',
          p_reviewer_valid_to, v_tid, v_from using errcode = 'check_violation';
      end if;
      if p_reviewer_valid_to > v_from + 400 then
        raise exception 'activate_rate_import: the reviewer end date % is more than 400 days after tariff %''s valid_from %', p_reviewer_valid_to, v_tid, v_from
          using errcode = 'check_violation';
      end if;
      select l ->> 'id', l ->> 'valid_to' into v_line, v_ldate
        from jsonb_array_elements(v_t -> 'lines') l
       where (l ->> 'valid_to')::date > p_reviewer_valid_to
       limit 1;
      if found then
        raise exception 'activate_rate_import: line % of tariff % ends (%) after the reviewer end date % — the line would outlast its tariff',
          v_line, v_tid, v_ldate, p_reviewer_valid_to using errcode = 'check_violation';
      end if;
      select l ->> 'id', coalesce(l ->> 'valid_from', v_t ->> 'valid_from') into v_line, v_ldate
        from jsonb_array_elements(v_t -> 'lines') l
       where l ->> 'valid_to' is null and coalesce(l ->> 'valid_from', v_t ->> 'valid_from')::date > p_reviewer_valid_to
       limit 1;
      if found then
        raise exception 'activate_rate_import: line % of tariff % starts (%) after the reviewer end date % — the line would end before it starts',
          v_line, v_tid, v_ldate, p_reviewer_valid_to using errcode = 'check_violation';
      end if;
      v_fill := (select coalesce(jsonb_agg(l ->> 'id' order by e.ord), '[]'::jsonb)
                   from jsonb_array_elements(v_t -> 'lines') with ordinality e(l, ord) where l ->> 'valid_to' is null);
      v_t := jsonb_set(v_t, '{valid_to}', to_jsonb(p_reviewer_valid_to::text));
      v_t := jsonb_set(v_t, '{lines}', (select jsonb_agg(case when l ->> 'valid_to' is null
                                                              then l || jsonb_build_object('valid_to', p_reviewer_valid_to::text) else l end order by e.ord)
                                          from jsonb_array_elements(v_t -> 'lines') with ordinality e(l, ord)));
    end if;
    v_to := (v_t ->> 'valid_to')::date;
    if v_to < v_from then
      raise exception 'activate_rate_import: tariff % would end (%) before it starts (%)', v_tid, v_to, v_from using errcode = 'check_violation';
    end if;
    if exists (select 1 from public.tariff_snapshots s where s.tenant_id = v_tenant and s.tariff_id = v_tid and s.version = v_ver) then
      raise exception 'activate_rate_import: tariff % version % was already activated — a new snapshot needs a new version', v_tid, v_ver
        using errcode = 'check_violation';
    end if;
    v_tariffs := v_tariffs || v_t;
    v_froms := v_froms || v_from;
    v_tos := v_tos || v_to;
    v_fills := v_fills || v_fill;
    v_ids := v_ids || v_tid;
    v_fromby := v_fromby || jsonb_build_object(v_tid, v_from);
  end loop;
  v_import_from := (select min(f) from unnest(v_froms) f);
  if p_reviewer_valid_to is not null and not exists (select 1 from unnest(v_fills) f where f is not null) then
    raise exception 'activate_rate_import: no tariff of % is open-ended, so a reviewer end date would fill nothing — re-run the import', p_import_id
      using errcode = 'check_violation';
  end if;
  -- the provenance's line entries, by tariff id (one pass: an import holds up to 50 × 5000 lines)
  if jsonb_typeof(v_imp.provenance -> 'lines') = 'array' then
    v_prov := (select coalesce(jsonb_object_agg(g.tid, g.lines), '{}'::jsonb)
                 from (select p ->> 'tariff_id' as tid, jsonb_agg(p order by e.ord) as lines
                         from jsonb_array_elements(v_imp.provenance -> 'lines') with ordinality e(p, ord) group by 1) g);
  end if;

  -- ── the writes ──
  v_email := (select u.email from auth.users u where u.id = v_uid);
  perform set_config('quoteagent.allow_rate_activation', 'on', true);
  -- supersede, in one step, every active snapshot of the tenant that has one of the import's tariff ids
  -- (from that tariff's new valid_from) or came from an import of the same mapping id, any version — the
  -- supplier's previous sheet: a tariff dropped from the new sheet or renamed is retired, from the new
  -- import's earliest valid_from, rather than left live
  with sup as (
    update public.tariff_snapshots s
       set status = 'superseded', superseded_at = v_now, superseded_by_import = v_imp.id,
           superseded_from = coalesce((v_fromby ->> s.tariff_id)::date, v_import_from)
     where s.tenant_id = v_tenant and s.status = 'active'
       and (s.tariff_id = any (v_ids)
            or s.import_id in (select i.id from public.rate_imports i where i.tenant_id = v_tenant and i.mapping_id = v_imp.mapping_id))
    returning s.id, s.tariff_id, s.version, s.import_id, s.superseded_from)
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', sup.id, 'tariff_id', sup.tariff_id, 'version', sup.version, 'import_id', sup.import_id, 'superseded_from', sup.superseded_from,
           'cause', case when sup.tariff_id = any (v_ids) then 'same tariff id' else 'not in the new sheet of mapping ' || v_imp.mapping_id end)
         order by sup.tariff_id), '[]'::jsonb)
    into v_sup from sup;
  for v_i in 1 .. cardinality(v_tariffs) loop
    v_t := v_tariffs[v_i];
    v_tid := v_t ->> 'id';
    v_ver := v_t ->> 'version';
    v_from := v_froms[v_i];
    v_to := v_tos[v_i];
    v_new := gen_random_uuid();
    v_sprov := case when jsonb_typeof(v_imp.provenance -> 'lines') = 'array'
                    then jsonb_set(v_imp.provenance, '{lines}', coalesce(v_prov -> v_tid, '[]'::jsonb))
                    else v_imp.provenance end;
    if v_fills[v_i] is not null then
      v_sprov := v_sprov || jsonb_build_object('reviewer', jsonb_build_object(
        'valid_to', p_reviewer_valid_to, 'by', v_uid, 'by_email', v_email, 'at', v_now, 'lines', v_fills[v_i]));
    end if;
    insert into public.tariff_snapshots (id, tenant_id, import_id, tariff_id, version, modes, tariff, valid_from, valid_to,
                                         status, activated_by, activated_by_email, activated_at, provenance, reviewer_valid_to)
    values (v_new, v_tenant, v_imp.id, v_tid, v_ver,
            array(select distinct l ->> 'mode' from jsonb_array_elements(v_t -> 'lines') l order by 1),
            v_t, v_from, v_to, 'active', v_uid, v_email, v_now, v_sprov,
            case when v_fills[v_i] is not null then p_reviewer_valid_to end)
    returning content_hash into v_hash;
    v_snaps := v_snaps || jsonb_build_object('id', v_new, 'tariff_id', v_tid, 'version', v_ver, 'content_hash', v_hash,
                                             'valid_from', v_from, 'valid_to', v_to,
                                             'reviewer_valid_to', case when v_fills[v_i] is not null then p_reviewer_valid_to end);
  end loop;

  -- an earlier import none of whose snapshots is active any more is superseded
  update public.rate_imports i
     set status = 'superseded', superseded_at = v_now
   where i.tenant_id = v_tenant and i.status = 'activated' and i.id <> v_imp.id
     and not exists (select 1 from public.tariff_snapshots s where s.import_id = i.id and s.status = 'active');

  v_result := jsonb_build_object(
    'import_id', v_imp.id, 'status', 'activated',
    'activated_by', v_uid, 'activated_by_email', v_email, 'activated_at', v_now,
    'file_sha256', v_imp.file_sha256, 'mapping_id', v_imp.mapping_id, 'mapping_version', v_imp.mapping_version,
    'diff_hash', v_imp.diff_hash, 'acknowledged_warning_codes', to_jsonb(v_warn), 'reviewer_valid_to', p_reviewer_valid_to,
    'snapshots', v_snaps, 'superseded', v_sup);
  update public.rate_imports
     set status = 'activated', activated_by = v_uid, activated_by_email = v_email, activated_at = v_now,
         acknowledged_warning_codes = v_warn, reviewer_valid_to = p_reviewer_valid_to, activation = v_result
   where id = v_imp.id;
  -- the first reviewer to activate an import made with this mapping version confirms it
  update public.rate_mappings m
     set confirmed_by = v_uid, confirmed_by_email = v_email, confirmed_at = v_now
   where m.tenant_id = v_tenant and m.mapping_id = v_imp.mapping_id and m.version = v_imp.mapping_version and m.confirmed_by is null;
  perform set_config('quoteagent.allow_rate_activation', 'off', true);

  insert into public.audit_log (tenant_id, request_id, event, actor_id, actor_type, actor_uid, actor_email, detail)
  values (v_tenant, null, 'rate_import_activated', v_uid, 'user', v_uid, v_email, v_result);
  return v_result;
end; $$;

-- ── grants (lint: hardening_function_privileges.sql) ──────────────────────────────────────────────
revoke all on function public.create_rate_import(uuid, text, text, text, int, jsonb, text, jsonb, jsonb, jsonb, jsonb, text, jsonb) from public, anon, authenticated;
grant execute on function public.create_rate_import(uuid, text, text, text, int, jsonb, text, jsonb, jsonb, jsonb, jsonb, text, jsonb) to service_role;
revoke all on function public.create_rate_import(uuid, text, text, text, int, jsonb, text, jsonb, jsonb, jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function public.create_rate_import(uuid, text, text, text, int, jsonb, text, jsonb, jsonb, jsonb, jsonb, text) to service_role;
revoke all on function public.activate_rate_import(uuid, text[], date) from public, anon, service_role;
grant execute on function public.activate_rate_import(uuid, text[], date) to authenticated;
