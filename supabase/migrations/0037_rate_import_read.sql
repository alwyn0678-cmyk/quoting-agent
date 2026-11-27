-- 0037 — P2a C3: the dashboard Rates page's read path over rate_imports (computed columns, as 0031's
-- send_to / approval_fingerprint). The browser selects them with a row it can already see (RLS on
-- rate_imports, 0036), so they add no access — they keep the large jsonb out of the page:
--   import_blocking_count(rate_imports)  issues whose severity is not exactly 'warn' (the database's own
--                                        blocking rule, fail closed — ASSUMPTIONS N1)
--   import_warning_count(rate_imports)   issues with severity 'warn'
--   import_tariff_heads(rate_imports)    per candidate tariff, in import order: id, version, valid_from,
--                                        valid_to (null under INGEST_UFN), its distinct line modes and its
--                                        line count — what the reviewer needs to see which snapshots an
--                                        activation supersedes and which end dates it accepts, without
--                                        reading every rate line (≤ 50 tariffs × 5000 lines).
-- No write path, no new access: authenticated only (lint: hardening_function_privileges.sql).
-- Proof: supabase/tests/p2a_rate_import_read.sql.

create or replace function public.import_blocking_count(r public.rate_imports)
returns int
language sql
immutable
set search_path = public
as $$
  select count(*)::int
    from jsonb_array_elements(case when jsonb_typeof(r.issues) = 'array' then r.issues else '[]'::jsonb end) i
   where i ->> 'severity' is distinct from 'warn'
$$;

create or replace function public.import_warning_count(r public.rate_imports)
returns int
language sql
immutable
set search_path = public
as $$
  select count(*)::int
    from jsonb_array_elements(case when jsonb_typeof(r.issues) = 'array' then r.issues else '[]'::jsonb end) i
   where i ->> 'severity' = 'warn'
$$;

create or replace function public.import_tariff_heads(r public.rate_imports)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', e.t ->> 'id',
           'version', e.t ->> 'version',
           'valid_from', e.t ->> 'valid_from',
           'valid_to', e.t ->> 'valid_to',
           'modes', coalesce((select jsonb_agg(distinct l ->> 'mode' order by l ->> 'mode')
                                from jsonb_array_elements(case when jsonb_typeof(e.t -> 'lines') = 'array' then e.t -> 'lines' else '[]'::jsonb end) l), '[]'::jsonb),
           'lines', case when jsonb_typeof(e.t -> 'lines') = 'array' then jsonb_array_length(e.t -> 'lines') else 0 end)
         order by e.ord), '[]'::jsonb)
    from jsonb_array_elements(case when jsonb_typeof(r.tariffs) = 'array' then r.tariffs else '[]'::jsonb end) with ordinality e(t, ord)
$$;

revoke all on function public.import_blocking_count(public.rate_imports) from public, anon, service_role;
revoke all on function public.import_warning_count(public.rate_imports) from public, anon, service_role;
revoke all on function public.import_tariff_heads(public.rate_imports) from public, anon, service_role;
grant execute on function public.import_blocking_count(public.rate_imports) to authenticated;
grant execute on function public.import_warning_count(public.rate_imports) to authenticated;
grant execute on function public.import_tariff_heads(public.rate_imports) to authenticated;
