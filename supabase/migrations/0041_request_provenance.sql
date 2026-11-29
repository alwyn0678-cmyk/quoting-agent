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
--       model_calls  model steps of the request's CURRENT run, counted from its usage row (audit_log.model names each
--                    step "<model> (extract)" / "<model> (draft)", pipeline/run.ts usageOf): the latest quote/escalate
--                    row written at or after the run's claim (quote_requests.claimed_at — set by claim_request, cleared
--                    by a requeue). null when no run is current or it wrote no row (an earlier run's row never counts).
--       options      per PRESENTED option, in presentation order: option id, position, carrier, and each line that
--                    comes from a rate line (margin lines — engine-generated, no rate line — are left out): charge
--                    code, description, category, equipment, its leg's mode/origin/destination, rate line id, charge
--                    id, source reference (only in a recognised structured format with no amount in it — else null with
--                    source_withheld = true: provenance_source_ref below), tariff id + version + content hash; and the
--                    option's FX conversions as
--                    RATES only (from, to, base, rate_from, rate_to, source, as_of), de-duplicated.
--       snapshots    the activation record (tariff_snapshots, 0036) of every tariff version those lines name, when
--                    it came through a rate import: validity, status, who activated it and when, the import's file.
--     Never returned: buy, sell, rate (a line's unit price), qty, totals, margin rule ids, FX input/output amounts,
--     fuel/weight-break receipts (which carry money), unpresented candidates, the trace's exclusions, an unpriceable
--     result's detail (it can state limits and amounts). Every value is picked by name with jsonb_build_object —
--     nothing is copied wholesale from the stored result.
--   SECURITY DEFINER (quote_internals has no grant for the browser) with set search_path; STABLE; authenticated only.
--
--   provenance_source_ref(text) → text  (internal: no API role)
--     A line's source reference is tenant file text: a sheet, lane or carrier name could carry an amount. It is passed
--     through only when it has one of the two shapes this codebase writes — the static tariffs' "<file>.xlsx!<lane>!
--     <carrier>[!<more>]" (packages/agents mock-world/build.ts) and the importer's "sha256:<64 hex> · <sheet>!<cell> ·
--     <mapping>@<version>" (packages/rates interpret/assemble.ts) — AND names no amount: no currency code next to a
--     figure, no currency symbol, no grouped amount (1.234,56 / 1,234.56), no price word next to a figure. Anything else
--     is withheld (fail closed). apps/web src/lib/provenance.ts mirrors the rule for display (tested to agree).
--
--   index audit_log_run_by_request: the usage-row lookup above, in order, without a sort.
-- Proof: supabase/tests/dash_request_provenance.sql; matrix: hardening_function_privileges.sql.

create index if not exists audit_log_run_by_request on public.audit_log (request_id, created_at desc, seq desc)
  where event in ('quote', 'escalate');

create or replace function public.provenance_source_ref(p_ref text)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_ref is null then null
    when not (p_ref ~ '^[A-Za-z0-9][A-Za-z0-9._ -]{0,100}\.(xlsx|xlsm|xls|csv)(![^!·]{1,80}){1,4}$'
              or p_ref ~ '^sha256:[0-9a-f]{64} · [^!·]{1,80}![A-Z]{1,3}[0-9]{1,7} · [A-Za-z0-9][A-Za-z0-9._:/-]{0,119}@[0-9]{1,6}$') then null
    when p_ref ~* '(^|[^a-z])(eur|usd|gbp|cny|rmb|sgd|zar|brl|hkd|inr|jpy|chf|aud|cad|nzd|sek|nok|dkk|pln|aed|try|mxn|krw)\s*[0-9]'
      or p_ref ~* '[0-9]\s*(eur|usd|gbp|cny|rmb|sgd|zar|brl|hkd|inr|jpy|chf|aud|cad|nzd|sek|nok|dkk|pln|aed|try|mxn|krw)([^a-z]|$)'
      or p_ref ~ '[€$£¥₹]'
      or p_ref ~ '[0-9]{1,3}([.,][0-9]{3})+[.,][0-9]{1,2}([^0-9]|$)'
      or p_ref ~* '(rate|price|cost|buy|sell|margin|tarif|preis|kosten|prijs|pay|paid)[^0-9a-z]{0,3}[0-9]' then null
    else p_ref
  end
$$;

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
  v_run_at timestamptz;
begin
  if v_uid is null then
    raise exception 'request_provenance: sign in to read a receipt' using errcode = 'QA401';
  end if;
  if v_tenant is null or v_role is null then
    raise exception 'request_provenance: your account has no company role' using errcode = 'QA403';
  end if;
  select q.claimed_at into v_run_at from public.quote_requests q where q.id = p_request_id and q.tenant_id = v_tenant;
  if not found then
    raise exception 'request_provenance: no request % in your company', p_request_id using errcode = 'QA404';
  end if;

  select i.pricing_result into v_p
    from public.quote_internals i
   where i.request_id = p_request_id and i.tenant_id = v_tenant;

  -- the current run's usage row (written at or after its claim): its model column names one entry per model step
  if v_run_at is not null then
    select (select count(*) from regexp_matches(coalesce(a.model, ''), '\((extract|draft)\)', 'g'))::int into v_calls
      from public.audit_log a
     where a.request_id = p_request_id and a.tenant_id = v_tenant and a.event in ('quote', 'escalate') and a.created_at >= v_run_at
     order by a.created_at desc, a.seq desc
     limit 1;
  end if;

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
                         'source_ref',     public.provenance_source_ref(l -> 'receipt' ->> 'source_ref'),
                         'source_withheld', (l -> 'receipt' ->> 'source_ref') is not null
                                            and public.provenance_source_ref(l -> 'receipt' ->> 'source_ref') is null,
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

revoke all on function public.provenance_source_ref(text) from public, anon, authenticated, service_role;
revoke all on function public.request_provenance(uuid) from public, anon, service_role;
grant execute on function public.request_provenance(uuid) to authenticated;
