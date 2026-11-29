-- 0041 — dashboard Stage 1 (spec docs/superpowers/specs/2026-11-29-dashboard-adaptive-design.md items 3–4): the
-- review screen's receipt drawer and run timeline read provenance from quote_internals — the cost-confidential
-- pricing result (service_role only, 0021) — through ONE read RPC that returns provenance and counts, never money.
--
--   request_provenance(p_request_id) → jsonb
--     Caller: a signed-in member of the request's tenant, any role (owner | reviewer | viewer — reading is every
--     role's right, 0040). No session, no tenant, or a request outside the caller's tenant → refused (QA401 /
--     QA403 / QA404; another tenant's request is indistinguishable from one that does not exist).
--     Returns:
--       run          the pricing result's kind, as-of and pricing date, and counts: candidates, presented options,
--                    lines and FX conversions the guard re-derived (every candidate's lines + adjustments). null when
--                    no pricing result is stored (the run stopped before pricing, a v1 row, or not run yet).
--       model_calls  model steps of the request's latest run, counted from its usage row (audit_log.model names each
--                    step "<model> (extract)" / "<model> (draft)", pipeline/run.ts usageOf); null without a row.
--       options      per PRESENTED option, in presentation order: option id, position, carrier, and each line that
--                    comes from a rate line (margin lines — engine-generated, no rate line — are left out): charge
--                    code, description, category, equipment, its leg's mode/origin/destination, rate line id, charge
--                    id, source reference, tariff id + version + content hash; and the option's FX conversions as
--                    RATES only (from, to, base, rate_from, rate_to, source, as_of), de-duplicated.
--       snapshots    the activation record (tariff_snapshots, 0036) of every tariff version those lines name, when
--                    it came through a rate import: validity, status, who activated it and when, the import's file.
--     Never returned: buy, sell, rate (a line's unit price), qty, totals, margin rule ids, FX input/output amounts,
--     fuel/weight-break receipts (which carry money), unpresented candidates, the trace's exclusions. Every value is
--     picked by name with jsonb_build_object — nothing is copied wholesale from the stored result.
--   SECURITY DEFINER (quote_internals has no grant for the browser) with set search_path; STABLE; authenticated only.
-- Proof: supabase/tests/dash_request_provenance.sql; matrix: hardening_function_privileges.sql.

create or replace function public.request_provenance(p_request_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_tenant uuid := public.auth_tenant_id();
  v_role   public.tenant_role := public.auth_role();
  v_p      jsonb;
  v_run    jsonb := null;
  v_calls  int := null;
  v_opts   jsonb := '[]'::jsonb;
  v_snaps  jsonb := '[]'::jsonb;
begin
  if v_uid is null then
    raise exception 'request_provenance: sign in to read a receipt' using errcode = 'QA401';
  end if;
  if v_tenant is null or v_role is null then
    raise exception 'request_provenance: your account has no company role' using errcode = 'QA403';
  end if;
  if not exists (select 1 from public.quote_requests q where q.id = p_request_id and q.tenant_id = v_tenant) then
    raise exception 'request_provenance: no request % in your company', p_request_id using errcode = 'QA404';
  end if;

  select i.pricing_result into v_p
    from public.quote_internals i
   where i.request_id = p_request_id and i.tenant_id = v_tenant;

  -- the latest run's usage row: its model column names one entry per model step
  select (select count(*) from regexp_matches(coalesce(a.model, ''), '\((extract|draft)\)', 'g'))::int into v_calls
    from public.audit_log a
   where a.request_id = p_request_id and a.tenant_id = v_tenant and a.event in ('quote', 'escalate')
   order by a.created_at desc, a.seq desc
   limit 1;

  if v_p is not null and jsonb_typeof(v_p) = 'object' and v_p ->> 'kind' in ('priced', 'unpriceable') then
    v_run := jsonb_build_object(
      'kind',          v_p ->> 'kind',
      'as_of',         v_p -> 'trace' ->> 'as_of',
      'pricing_date',  v_p -> 'trace' ->> 'pricing_date',
      'candidates',    case when jsonb_typeof(v_p -> 'candidates') = 'array' then jsonb_array_length(v_p -> 'candidates') else 0 end,
      'presented',     case when jsonb_typeof(v_p -> 'presented') = 'array' then jsonb_array_length(v_p -> 'presented') else 0 end,
      'lines_checked', coalesce((
          select sum(case when jsonb_typeof(c -> 'adjustments') = 'array' then jsonb_array_length(c -> 'adjustments') else 0 end
                     + coalesce((select sum(case when jsonb_typeof(g -> 'lines') = 'array' then jsonb_array_length(g -> 'lines') else 0 end)
                                   from jsonb_array_elements(case when jsonb_typeof(c -> 'legs') = 'array' then c -> 'legs' else '[]'::jsonb end) g), 0))
            from jsonb_array_elements(case when jsonb_typeof(v_p -> 'candidates') = 'array' then v_p -> 'candidates' else '[]'::jsonb end) c), 0)::int,
      'fx_checked',    coalesce((
          select sum(case when jsonb_typeof(c -> 'fx_conversions') = 'array' then jsonb_array_length(c -> 'fx_conversions') else 0 end)
            from jsonb_array_elements(case when jsonb_typeof(v_p -> 'candidates') = 'array' then v_p -> 'candidates' else '[]'::jsonb end) c), 0)::int);
  end if;

  if v_p ->> 'kind' = 'priced' and jsonb_typeof(v_p -> 'presented') = 'array' and jsonb_typeof(v_p -> 'candidates') = 'array' then
    select coalesce(jsonb_agg(jsonb_build_object(
             'option_id', c ->> 'id',
             'n',         pr.ord,
             'carrier',   c ->> 'carrier',
             'lines', coalesce((
                select jsonb_agg(jsonb_build_object(
                         'code',           l ->> 'code',
                         'description',    l ->> 'description',
                         'category',       l ->> 'category',
                         'equipment',      l ->> 'equipment',
                         'mode',           g ->> 'mode',
                         'origin',         g ->> 'origin',
                         'destination',    g ->> 'destination',
                         'rate_line_id',   l -> 'receipt' ->> 'rate_line_id',
                         'charge_id',      l -> 'receipt' ->> 'charge_id',
                         'source_ref',     l -> 'receipt' ->> 'source_ref',
                         'tariff_id',      l -> 'receipt' ->> 'tariff_id',
                         'tariff_version', l -> 'receipt' ->> 'tariff_version',
                         'content_hash',   l -> 'receipt' ->> 'content_hash')
                       order by g_ord, l_ord)
                  from jsonb_array_elements(case when jsonb_typeof(c -> 'legs') = 'array' then c -> 'legs' else '[]'::jsonb end) with ordinality gl(g, g_ord),
                       jsonb_array_elements(case when jsonb_typeof(g -> 'lines') = 'array' then g -> 'lines' else '[]'::jsonb end) with ordinality ll(l, l_ord)
                 where l ->> 'category' is distinct from 'MARGIN' and l -> 'receipt' ->> 'rate_line_id' is not null), '[]'::jsonb),
             'fx', coalesce((
                select jsonb_agg(f order by f ->> 'from', f ->> 'to')
                  from (select distinct jsonb_build_object(
                                 'from',      x ->> 'from',
                                 'to',        x ->> 'to',
                                 'base',      x ->> 'base',
                                 'rate_from', x ->> 'rate_from',
                                 'rate_to',   x ->> 'rate_to',
                                 'source',    x ->> 'source',
                                 'as_of',     x ->> 'as_of') as f
                          from jsonb_array_elements(case when jsonb_typeof(c -> 'fx_conversions') = 'array' then c -> 'fx_conversions' else '[]'::jsonb end) x) d), '[]'::jsonb))
           order by pr.ord), '[]'::jsonb)
      into v_opts
      from jsonb_array_elements_text(v_p -> 'presented') with ordinality pr(id, ord)
      join jsonb_array_elements(v_p -> 'candidates') c on c ->> 'id' = pr.id;

    select coalesce(jsonb_agg(jsonb_build_object(
             'tariff_id',          s.tariff_id,
             'version',            s.version,
             'valid_from',         s.valid_from,
             'valid_to',           s.valid_to,
             'status',             s.status,
             'activated_by_email', s.activated_by_email,
             'activated_at',       s.activated_at,
             'file_name',          ri.file_name)
           order by s.tariff_id, s.version), '[]'::jsonb)
      into v_snaps
      from public.tariff_snapshots s
      left join public.rate_imports ri on ri.tenant_id = s.tenant_id and ri.id = s.import_id
     where s.tenant_id = v_tenant
       and (s.tariff_id, s.version) in (
         select distinct ln ->> 'tariff_id', ln ->> 'tariff_version'
           from jsonb_array_elements(v_opts) o, jsonb_array_elements(o -> 'lines') ln);
  end if;

  return jsonb_build_object('run', v_run, 'model_calls', v_calls, 'options', v_opts, 'snapshots', v_snaps);
end;
$$;

revoke all on function public.request_provenance(uuid) from public, anon, service_role;
grant execute on function public.request_provenance(uuid) to authenticated;
