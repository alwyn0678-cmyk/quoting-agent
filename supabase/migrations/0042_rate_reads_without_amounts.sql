-- 0042 — dashboard Stage 2 (spec docs/superpowers/specs/2026-11-29-dashboard-adaptive-design.md items 5–6; owner decision
-- 2026-11-29): the rate pages read rate imports, their diffs, lane coverage and tariff snapshots through FOUR role-checked,
-- tenant-scoped read RPCs that return no amount — and the browser loses its direct reads of the tables that hold amounts.
-- Apply after 0041 (docs/setup/dashboard-stage2-deploy.md).
--
--   rate_import_list(p_older_ts, p_older_id, p_newer_ts, p_newer_id, p_limit) → jsonb array
--     One keyset page of the caller's imports: newest first (older than the cursor), or — given only the newer cursor —
--     oldest first (the caller reverses it); p_limit (1–200, default 50) + 1 rows, the extra one saying "more". Per
--     import: id, status, file name, mapping id + version, created_at, activated_at, the database's issue counts
--     (blocking = severity not exactly 'warn', fail closed; warnings), the diff's five counts, the tariff and line counts
--     and the validity span (valid_to null when a tariff is open-ended).
--   rate_import_report(p_import_id, p_bucket, p_offset, p_limit, p_lanes) → jsonb
--     Everything the review needs, for one import of the caller's tenant (QA404 otherwise):
--       import          its identity, status and the reviewer's acts (who activated / rejected and when, the acknowledged
--                       codes, the reviewer's end date, the rejection reason as typed, superseded_at) — no hash
--       issues          per issue, in order (the first 2000): code, severity ('warn' exactly, else 'block'), its cell — the
--                       MESSAGE IS NEVER RETURNED (the interpreter quotes cell text into it: a note's "GRI USD 300/TEU", a
--                       rate jump's old → new); issue_total; blocking_codes / warning_codes over EVERY issue (what
--                       activate_rate_import checks)
--       reconciliation  per table: sheet, table, data rows, mapped / skipped / rejected, lines, the skip reasons and reject
--                       codes with their counts, balanced; the totals
--       rows            the mapped source rows: per (sheet, table, row) the rate lines it produced, from each line's own
--                       cell in the provenance (the table from the interpreter's line id "…:t<table>r<row>c<col>")
--       tariffs         per candidate tariff: id, version, validity, modes, line and charge counts
--       carriers        per (mode, carrier): its charge codes (first appearance), the codes included in the freight
--                       ("incl.") and its first / last source row
--       diff_counts, rows_total, diff_rows
--                       the diff rows sorted by the largest |Δ%| (none last), then CHANGED, ADDED, REMOVED, VALIDITY_ONLY,
--                       then the lane — one page (p_offset, p_limit 0–1000) of the bucket's rows_total. Per row: bucket, lane
--                       (mode, carrier, origin, destination, equipment, charge), old / new validity, the source cell (the new
--                       side's; the old line's receipt cell for a removed one) and the previous cell, and per change:
--                         amount fields (rate, min, max, break …, band …)  Δ% and direction — computed HERE from the stored
--                             old/new as (new − old) ÷ |old| × 100, rounded to ONE decimal, half away from zero (numeric
--                             round); never the producer's stored delta_pct. None, with the reason, when the field was added
--                             or removed, the row's currency changed, a value is not a decimal, or the old value is zero
--                             (no_base — and no direction: a zero base is itself an amount)
--                         terms (basis, currency, category, percent_of)     was / now, when they are codes
--                         structures (fuel, zone_rates)                     named, values withheld (they hold amounts)
--                         anything else                                     kind 'other', unnamed
--       coverage        per lane: mode, carrier, origin, destination, equipment before / after, status
--       supersedes      what activating it retires (before) or retired and wrote (after): snapshot metadata with a role —
--                       'replaces' (same tariff id) / 'retires' (the mapping's other active snapshots, from retired_from =
--                       the import's earliest valid_from) before activation; 'written' / 'replaced' / 'retired' after —
--                       at most 500 (truncated says more)
--   rate_snapshot_list(p_limit) → jsonb   { snapshots: the caller's snapshots, active first then newest (p_limit 1–1000,
--                       default 500): id, import, tariff id, version, modes, validity, status, who activated it and when,
--                       superseded from / by, the reviewer's end date, line count, the import's file name; truncated }
--   rate_imports_pending() → int         the caller's imports awaiting a decision (ready or blocked)
--
--   Stage 2 review (folded in before 0042 was applied anywhere):
--   * the list reads a stored summary per import — rate_import_summaries (tariff and line counts, validity span, issue
--     counts, the diff's counts), written by a trigger when the import is inserted (create_rate_import's insert) and
--     backfilled here — never a tariff's lines, the issues or the diff (proof: 60 imports × 5,000 lines well under
--     300 ms, dash_rate_list_perf.sql);
--   * rate_import_report(p_import_id, p_bucket, p_offset, p_limit, p_lanes): the diff pages through the server — a
--     bucket (all | changed | added | removed | validity; anything else 22023), offset and limit — with the per-bucket
--     row counts (row_counts) and the bucket's total (rows_total), so every row of every bucket is reachable; lane
--     coverage is capped at p_lanes (0–2000, default 60) with coverage_total;
--   * no hash over an amount-bearing document reaches a member: the report has no diff_hash; activate_rate_import (from
--     0040, verbatim but for this) keeps the full activation record — diff hash, each snapshot's content and canonical
--     hash — on the import row (which members can no longer read) and returns, and writes to audit_log, the hash-free
--     copy (rate_activation_public), naming the import; reject_rate_import's audit row names the import without the
--     diff hash; request_provenance (from 0041, verbatim but for this) returns a line's tariff id and version without its
--     content_hash, and each snapshot's id. Audit rows written before 0042 keep what they recorded (append-only).
--
--   Never returned: an amount (a diff side's "2950 USD", a change's old/new/delta, a tariff's charges, an issue message,
--   a mapping spec's constants), the stored tariff / provenance / mapping jsonb, the content or canonical hashes. A cell is
--   returned only as "<sheet>!<cell>" — bare, or taken from the importer's receipt "sha256:… · <sheet>!<cell> ·
--   <mapping>@<v>" — and only when the sheet name states no amount (rate_safe_text: no currency code next to a figure, no
--   currency symbol, no grouped amount, no price word next to a figure — 0041's heuristic); otherwise withheld (null, with a
--   flag). A skip reason is filtered the same way. Identifiers (ids, versions, carrier and place codes, file and mapping
--   names) pass as 0041's receipts pass them. Every value is picked by name — nothing is copied wholesale.
--   Caller: a signed-in member of the tenant, any role (owner | reviewer | viewer — reading is every role's right, 0040).
--   No session → QA401; no company role → QA403. SECURITY DEFINER (the tables have no browser grant any more), STABLE,
--   pinned search_path, authenticated only.
--
--   Helpers, definer-internal (no API role): rate_safe_text, rate_cell_ref, rate_count, rate_diff_change, rate_diff_row,
--   rate_snapshot_json, rate_activation_public, rate_import_summary_row, rate_import_summarise (the summary trigger). The 0037 computed columns (import_blocking_count, import_warning_count, import_tariff_heads) are
--   kept for these RPCs and lose their browser grant.
--
--   Narrowed: authenticated loses SELECT on rate_mappings (its spec holds a constant's rate), rate_imports (issues, diff,
--   tariffs, provenance) and tariff_snapshots (the tariff). The RLS read policies stay (inert without the grant; a defence
--   if one is ever re-added). Unchanged: create_rate_import / get_mapping_active_snapshots / get_tariff_snapshots
--   (service_role — the CLI, the worker, the ingest path keep SELECT), activate_rate_import / reject_rate_import /
--   request_provenance (SECURITY DEFINER, so they read as their owner).
-- Proof: supabase/tests/dash_rate_reads.sql (with a mutation run per guard), dash_rate_list_perf.sql,
-- dash_request_provenance.sql; matrices: hardening_table_privileges.sql, hardening_function_privileges.sql;
-- p2a_rate_rls.sql and p2a_rate_import_read.sql updated. ASSUMPTIONS Q1, Q6–Q12.

-- ── 1. helpers ───────────────────────────────────────────────────────────────────────────────────────────────────────
-- Free text from a sheet or a mapping, or null when it may state an amount (the 0041 provenance_source_ref heuristic).
create or replace function public.rate_safe_text(p_text text)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_text is null or length(p_text) = 0 or length(p_text) > 200 or p_text ~ '[[:cntrl:]]' then null
    when p_text ~* '(^|[^a-z])(eur|usd|gbp|cny|rmb|sgd|zar|brl|hkd|inr|jpy|chf|aud|cad|nzd|sek|nok|dkk|pln|aed|try|mxn|krw)\s*[0-9]'
      or p_text ~* '[0-9]\s*(eur|usd|gbp|cny|rmb|sgd|zar|brl|hkd|inr|jpy|chf|aud|cad|nzd|sek|nok|dkk|pln|aed|try|mxn|krw)([^a-z]|$)'
      or p_text ~ '[€$£¥₹]'
      or p_text ~ '[0-9]{1,3}([.,][0-9]{3})+[.,][0-9]{1,2}([^0-9]|$)'
      or p_text ~* '(rate|price|cost|buy|sell|margin|tarif|preis|kosten|prijs|pay|paid)[^0-9a-z]{0,3}[0-9]' then null
    else p_text
  end
$$;

-- A source cell as "<sheet>!<cell>", from a bare reference or the importer's receipt; null otherwise or when the sheet
-- name may state an amount.
create or replace function public.rate_cell_ref(p_ref text)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare v_cell text;
begin
  if p_ref ~ '^[^!·]{1,80}![A-Z]{1,3}[0-9]{1,7}(:[A-Z]{1,3}[0-9]{1,7})?$' then
    v_cell := p_ref;
  elsif p_ref ~ '^sha256:[0-9a-f]{64} · [^!·]{1,80}![A-Z]{1,3}[0-9]{1,7} · [A-Za-z0-9][A-Za-z0-9._:/-]{0,119}@[0-9]{1,6}$' then
    v_cell := substring(p_ref from '^sha256:[0-9a-f]{64} · ([^!·]{1,80}![A-Z]{1,3}[0-9]{1,7}) · ');
  else
    return null;
  end if;
  if public.rate_safe_text(split_part(v_cell, '!', 1)) is null then
    return null;
  end if;
  return v_cell;
end;
$$;

-- A non-negative integer count from jsonb, or null.
create or replace function public.rate_count(p jsonb)
returns int
language plpgsql
immutable
set search_path = public
as $$
begin
  if jsonb_typeof(p) = 'number' and (p::text)::numeric >= 0 and (p::text)::numeric % 1 = 0 and (p::text)::numeric < 2147483647 then
    return (p::text)::int;
  end if;
  return null;
end;
$$;

-- One change of a diff row, as the browser may see it (see the header): never its old/new amounts or its delta.
create or replace function public.rate_diff_change(p_change jsonb, p_currency_changed boolean)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_field text := p_change ->> 'field';
  v_old   text := p_change ->> 'old';
  v_new   text := p_change ->> 'new';
  v_num   text := '^-?[0-9]{1,20}(\.[0-9]{1,12})?$';
  v_o     numeric;
  v_n     numeric;
  v_kind  text;
  v_label text;
  v_pct   text;
  v_dir   text;
  v_na    text;
  v_was   text;
  v_now   text;
begin
  if jsonb_typeof(p_change) is distinct from 'object' then
    return null;
  end if;
  if v_field ~ '^(rate|min|max)$'
     or v_field ~ '^break [0-9]{1,9}(\.[0-9]{1,6})? kg$'
     or v_field ~ '^band [0-9]{1,9}(\.[0-9]{1,6})?–([0-9]{1,9}(\.[0-9]{1,6})?)? kg [A-Z_]{1,40}$' then
    v_kind := 'amount';
    v_label := v_field;
    if v_old is null then
      v_na := 'added';
    elsif v_new is null then
      v_na := 'removed';
    elsif p_currency_changed then
      v_na := 'currency_changed';
    elsif v_old !~ v_num or v_new !~ v_num then
      v_na := 'not_numeric';
    else
      v_o := v_old::numeric;
      v_n := v_new::numeric;
      if v_o = 0 then
        v_na := 'no_base';
      else
        v_dir := case sign(v_n - v_o) when 1 then 'up' when -1 then 'down' else 'same' end;
        v_pct := round((v_n - v_o) * 100 / abs(v_o), 1)::text;
      end if;
    end if;
  elsif v_field in ('basis', 'category') then
    v_kind := 'term';
    v_label := v_field;
    v_was := case when v_old ~ '^[A-Z][A-Z0-9_]{0,39}$' then v_old end;
    v_now := case when v_new ~ '^[A-Z][A-Z0-9_]{0,39}$' then v_new end;
  elsif v_field = 'currency' then
    v_kind := 'term';
    v_label := v_field;
    v_was := case when v_old ~ '^[A-Z]{3}$' then v_old end;
    v_now := case when v_new ~ '^[A-Z]{3}$' then v_new end;
  elsif v_field = 'percent_of' then
    v_kind := 'term';
    v_label := v_field;
    v_was := case when v_old ~ '^[A-Z0-9_]{1,24}(,[A-Z0-9_]{1,24}){0,9}$' then v_old end;
    v_now := case when v_new ~ '^[A-Z0-9_]{1,24}(,[A-Z0-9_]{1,24}){0,9}$' then v_new end;
  elsif v_field in ('fuel', 'zone_rates') then
    v_kind := 'structure';
    v_label := v_field;
  else
    v_kind := 'other';
  end if;
  return jsonb_build_object('field', v_label, 'kind', v_kind, 'delta_pct', v_pct, 'direction', v_dir, 'na', v_na, 'was', v_was, 'now', v_now);
end;
$$;

-- One diff row (packages/rates DiffRow), as the browser may see it; null when it is not a row.
create or replace function public.rate_diff_row(p_row jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_bucket  text := case when p_row ->> 'bucket' in ('ADDED', 'REMOVED', 'CHANGED', 'VALIDITY_ONLY') then p_row ->> 'bucket' end;
  v_parts   text[];
  v_mode    text;
  v_carrier text;
  v_origin  text;
  v_dest    text;
  v_equip   text;
  v_charge  text;
  v_changes jsonb := '[]'::jsonb;
  v_cur     boolean;
  v_side    jsonb;
  v_src_raw text;
  v_src     text;
  v_prev    text;
  v_max     numeric;
  v_date    text := '^\d{4}-\d{2}-\d{2}$';
begin
  if jsonb_typeof(p_row) is distinct from 'object' or v_bucket is null then
    return null;
  end if;
  if jsonb_typeof(p_row -> 'key') = 'object' then
    v_parts := array[p_row -> 'key' ->> 'mode', p_row -> 'key' ->> 'carrier', p_row -> 'key' ->> 'origin', p_row -> 'key' ->> 'destination',
                     p_row -> 'key' ->> 'equipment', p_row -> 'key' ->> 'charge'];
  else
    v_parts := string_to_array(p_row ->> 'key_text', ' · ');
    if cardinality(v_parts) is distinct from 7 then
      v_parts := array[null, null, null, null, null, null];
    end if;
  end if;
  v_mode    := case when v_parts[1] ~ '^[A-Z]{2,8}$' then v_parts[1] end;
  v_carrier := case when length(v_parts[2]) between 1 and 120 and v_parts[2] !~ '[[:cntrl:]]' then v_parts[2] end;
  v_origin  := case when v_parts[3] ~ '^[A-Za-z0-9:_ -]{1,40}$' then v_parts[3] end;
  v_dest    := case when v_parts[4] ~ '^[A-Za-z0-9:_ -]{1,40}$' then v_parts[4] end;
  v_equip   := case when v_parts[5] ~ '^[A-Z0-9]{2,6}$' then v_parts[5] end;
  v_charge  := case when v_parts[6] ~ '^[A-Za-z0-9_]{1,24}$' then v_parts[6] end;

  if jsonb_typeof(p_row -> 'changes') = 'array' then
    v_cur := exists (select 1 from jsonb_array_elements(p_row -> 'changes') c where c ->> 'field' = 'currency');
    select coalesce(jsonb_agg(public.rate_diff_change(c, v_cur) order by o), '[]'::jsonb) into v_changes
      from jsonb_array_elements(p_row -> 'changes') with ordinality x(c, o)
     where jsonb_typeof(c) = 'object';
  end if;
  select max(abs((c ->> 'delta_pct')::numeric)) into v_max from jsonb_array_elements(v_changes) c where c ->> 'delta_pct' is not null;

  v_side := case when v_bucket = 'REMOVED' then p_row -> 'old' else p_row -> 'new' end;
  v_src_raw := case when jsonb_typeof(v_side) = 'object' then v_side ->> 'source' end;
  v_src := public.rate_cell_ref(v_src_raw);
  v_prev := case when v_bucket in ('CHANGED', 'VALIDITY_ONLY') and jsonb_typeof(p_row -> 'old') = 'object' then public.rate_cell_ref(p_row -> 'old' ->> 'source') end;

  return jsonb_build_object(
    'bucket', v_bucket, 'mode', v_mode, 'carrier', v_carrier, 'origin', v_origin, 'destination', v_dest, 'equipment', v_equip, 'charge', v_charge,
    'old_valid', case when jsonb_typeof(p_row -> 'old') = 'object' then jsonb_build_object(
                   'from', case when p_row -> 'old' ->> 'valid_from' ~ v_date then p_row -> 'old' ->> 'valid_from' end,
                   'to',   case when p_row -> 'old' ->> 'valid_to'   ~ v_date then p_row -> 'old' ->> 'valid_to' end) end,
    'new_valid', case when jsonb_typeof(p_row -> 'new') = 'object' then jsonb_build_object(
                   'from', case when p_row -> 'new' ->> 'valid_from' ~ v_date then p_row -> 'new' ->> 'valid_from' end,
                   'to',   case when p_row -> 'new' ->> 'valid_to'   ~ v_date then p_row -> 'new' ->> 'valid_to' end) end,
    'source_cell', v_src,
    'source_withheld', v_src_raw is not null and v_src is null,
    'prev_cell', v_prev,
    'changes', v_changes,
    'max_abs_delta_pct', v_max::text);
end;
$$;

-- A snapshot's metadata — never its tariff, provenance or hashes.
create or replace function public.rate_snapshot_json(s public.tariff_snapshots, p_file_name text, p_role text)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select jsonb_strip_nulls(jsonb_build_object('role', p_role)) || jsonb_build_object(
    'id', s.id, 'import_id', s.import_id, 'tariff_id', s.tariff_id, 'version', s.version, 'modes', to_jsonb(s.modes),
    'valid_from', s.valid_from, 'valid_to', s.valid_to, 'status', s.status,
    'activated_by_email', s.activated_by_email, 'activated_at', s.activated_at,
    'superseded_from', s.superseded_from, 'superseded_by_import', s.superseded_by_import, 'reviewer_valid_to', s.reviewer_valid_to,
    'lines', case when jsonb_typeof(s.tariff -> 'lines') = 'array' then jsonb_array_length(s.tariff -> 'lines') else 0 end,
    'file_name', p_file_name)
$$;

-- The hash-free copy of an activation record: no diff hash, no snapshot content or canonical hash (the import row keeps
-- the full record). It names the import, its snapshots and what it superseded.
create or replace function public.rate_activation_public(a jsonb)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select case when jsonb_typeof(a) = 'object' then
    (a - 'diff_hash') || jsonb_build_object('snapshots', coalesce(
      (select jsonb_agg(x.s - 'content_hash' - 'canonical_hash' order by x.o)
         from jsonb_array_elements(case when jsonb_typeof(a -> 'snapshots') = 'array' then a -> 'snapshots' else '[]'::jsonb end) with ordinality x(s, o)),
      '[]'::jsonb))
  else a end
$$;

-- ── 1b. the list's stored summary: one row per import, written when the import is inserted ─────────────────────────
create table if not exists public.rate_import_summaries (
  import_id   uuid primary key references public.rate_imports(id) on delete cascade,
  tenant_id   uuid not null references public.tenants(id),
  tariffs     int  not null,
  lines       int  not null,
  valid_from  date,
  -- null when a tariff is open-ended (INGEST_UFN) or there is none
  valid_to    date,
  blocking    int  not null,
  warnings    int  not null,
  -- the diff's five counts, or null when they are not readable
  diff_counts jsonb
);
create index if not exists rate_import_summaries_by_tenant on public.rate_import_summaries (tenant_id);
alter table public.rate_import_summaries enable row level security;
revoke all on table public.rate_import_summaries from public, anon, authenticated, service_role;

create or replace function public.rate_import_summary_row(r public.rate_imports)
returns public.rate_import_summaries
language sql
immutable
set search_path = public
as $$
  select row(
    r.id, r.tenant_id,
    jsonb_array_length(h.heads),
    (select coalesce(sum((x ->> 'lines')::int), 0) from jsonb_array_elements(h.heads) x)::int,
    (select min((x ->> 'valid_from')::date) from jsonb_array_elements(h.heads) x where x ->> 'valid_from' ~ '^\d{4}-\d{2}-\d{2}$'),
    case when jsonb_array_length(h.heads) = 0 or exists (select 1 from jsonb_array_elements(h.heads) x where x ->> 'valid_to' is null) then null
         else (select max((x ->> 'valid_to')::date) from jsonb_array_elements(h.heads) x where x ->> 'valid_to' ~ '^\d{4}-\d{2}-\d{2}$') end,
    public.import_blocking_count(r),
    public.import_warning_count(r),
    case when jsonb_typeof(r.diff -> 'counts') = 'object'
              and (select bool_and(public.rate_count(r.diff -> 'counts' -> k) is not null)
                     from unnest(array['ADDED', 'REMOVED', 'CHANGED', 'VALIDITY_ONLY', 'UNCHANGED']) k)
         then jsonb_build_object(
           'ADDED', public.rate_count(r.diff -> 'counts' -> 'ADDED'), 'REMOVED', public.rate_count(r.diff -> 'counts' -> 'REMOVED'),
           'CHANGED', public.rate_count(r.diff -> 'counts' -> 'CHANGED'), 'VALIDITY_ONLY', public.rate_count(r.diff -> 'counts' -> 'VALIDITY_ONLY'),
           'UNCHANGED', public.rate_count(r.diff -> 'counts' -> 'UNCHANGED')) end
  )::public.rate_import_summaries
    from (select public.import_tariff_heads(r) as heads) h
$$;

-- An import's issues, tariffs and diff never change after it is stored (the freeze trigger, 0036), so its summary is
-- written once, when it is inserted.
create or replace function public.rate_import_summarise()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.rate_import_summaries select (public.rate_import_summary_row(new)).* on conflict (import_id) do nothing;
  return null;
end;
$$;
drop trigger if exists rate_imports_summarise on public.rate_imports;
create trigger rate_imports_summarise after insert on public.rate_imports
  for each row execute function public.rate_import_summarise();

insert into public.rate_import_summaries
select (public.rate_import_summary_row(r)).* from public.rate_imports r
on conflict (import_id) do nothing;

-- ── 2. rate_import_list ──────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.rate_import_list(
  p_older_ts timestamptz default null, p_older_id uuid default null,
  p_newer_ts timestamptz default null, p_newer_id uuid default null,
  p_limit int default 50)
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
  v_limit  int := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_asc    boolean := p_newer_ts is not null and p_newer_id is not null and p_older_ts is null;
  v_out    jsonb;
begin
  if v_uid is null then
    raise exception 'rate_import_list: sign in to read rate imports' using errcode = 'QA401';
  end if;
  if v_tenant is null or v_role is null then
    raise exception 'rate_import_list: your account has no company role' using errcode = 'QA403';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'status', r.status, 'file_name', r.file_name, 'mapping_id', r.mapping_id, 'mapping_version', r.mapping_version,
           'created_at', r.created_at, 'activated_at', r.activated_at,
           'blocking', m.blocking, 'warnings', m.warnings, 'diff_counts', m.diff_counts,
           'tariffs', coalesce(m.tariffs, 0), 'lines', coalesce(m.lines, 0), 'valid_from', m.valid_from, 'valid_to', m.valid_to)
         order by case when v_asc then r.created_at end, case when v_asc then r.id end,
                  r.created_at desc, r.id desc), '[]'::jsonb)
    into v_out
    from (select i.id from public.rate_imports i
           where i.tenant_id = v_tenant
             and (p_older_ts is null or (i.created_at, i.id) < (p_older_ts, coalesce(p_older_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
             and (not v_asc or (i.created_at, i.id) > (p_newer_ts, p_newer_id))
           order by case when v_asc then i.created_at end, case when v_asc then i.id end, i.created_at desc, i.id desc
           limit v_limit + 1) k
    join public.rate_imports r on r.id = k.id
    left join public.rate_import_summaries m on m.import_id = r.id;
  return v_out;
end;
$$;

-- ── 3. rate_import_report ────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.rate_import_report(p_import_id uuid, p_bucket text default 'all', p_offset int default 0,
                                                     p_limit int default 300, p_lanes int default 60)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_tenant  uuid := public.auth_tenant_id();
  v_role    public.tenant_role := public.auth_role();
  v_limit   int := least(greatest(coalesce(p_limit, 300), 0), 1000);
  v_offset  int := least(greatest(coalesce(p_offset, 0), 0), 10000000);
  v_lanes   int := least(greatest(coalesce(p_lanes, 60), 0), 2000);
  v_bucket  text;
  v_rcounts jsonb;
  v_ctotal  int;
  v_imp     public.rate_imports;
  v_issues  jsonb;
  v_codes   jsonb;
  v_recon   jsonb;
  v_rows    jsonb;
  v_heads   jsonb;
  v_tariffs jsonb;
  v_carrier jsonb;
  v_diff    jsonb;
  v_counts  jsonb;
  v_drows   jsonb;
  v_total   int;
  v_cover   jsonb;
  v_pending boolean;
  v_snaps   jsonb;
  v_n       int;
  v_lines   jsonb;
  v_prov    jsonb;
begin
  if v_uid is null then
    raise exception 'rate_import_report: sign in to read a rate import' using errcode = 'QA401';
  end if;
  if v_tenant is null or v_role is null then
    raise exception 'rate_import_report: your account has no company role' using errcode = 'QA403';
  end if;
  select * into v_imp from public.rate_imports i where i.id = p_import_id and i.tenant_id = v_tenant;
  if not found then
    raise exception 'rate_import_report: no rate import % in your company', p_import_id using errcode = 'QA404';
  end if;
  v_bucket := case lower(coalesce(p_bucket, 'all')) when 'all' then null when 'changed' then 'CHANGED' when 'added' then 'ADDED'
                                                   when 'removed' then 'REMOVED' when 'validity' then 'VALIDITY_ONLY' else '?' end;
  if v_bucket = '?' then
    raise exception 'rate_import_report: unknown bucket % (all, changed, added, removed or validity)', p_bucket using errcode = '22023';
  end if;

  -- issues: code, severity, cell — never the message
  select coalesce(jsonb_agg(jsonb_build_object(
           'code', case when i ->> 'code' ~ '^[A-Z][A-Z0-9_]{1,63}$' then i ->> 'code' else 'INGEST_UNREADABLE' end,
           'severity', case when i ->> 'severity' = 'warn' then 'warn' else 'block' end,
           'cell', public.rate_cell_ref(i ->> 'cell'),
           'cell_withheld', (i ->> 'cell') is not null and public.rate_cell_ref(i ->> 'cell') is null) order by o), '[]'::jsonb)
    into v_issues
    from (select i, o from jsonb_array_elements(case when jsonb_typeof(v_imp.issues) = 'array' then v_imp.issues else '[]'::jsonb end)
                           with ordinality x(i, o)
           where jsonb_typeof(i) = 'object' order by o limit 2000) s;
  with iss as (
    select case when i ->> 'code' ~ '^[A-Z][A-Z0-9_]{1,63}$' then i ->> 'code' else 'INGEST_UNREADABLE' end as code,
           i ->> 'severity' = 'warn' as warn
      from jsonb_array_elements(case when jsonb_typeof(v_imp.issues) = 'array' then v_imp.issues else '[]'::jsonb end) i
  )
  select jsonb_build_object(
           'issue_total', (select count(*) from iss),
           'blocking_codes', coalesce((select jsonb_agg(code order by code collate "C") from (select distinct code from iss where not coalesce(warn, false)) d), '[]'::jsonb),
           'warning_codes', coalesce((select jsonb_agg(code order by code collate "C") from (select distinct code from iss where warn and code <> 'INGEST_UNREADABLE') d), '[]'::jsonb))
    into v_codes;

  -- reconciliation: the counts, the skip reasons (filtered) and the reject codes
  select jsonb_build_object(
    'tables', coalesce((
      select jsonb_agg(jsonb_build_object(
               'sheet', public.rate_safe_text(t ->> 'sheet'),
               'table', public.rate_count(t -> 'table'),
               'data_rows', public.rate_count(t -> 'data_rows'), 'mapped', public.rate_count(t -> 'mapped'),
               'skipped', public.rate_count(t -> 'skipped'), 'rejected', public.rate_count(t -> 'rejected'), 'lines', public.rate_count(t -> 'lines'),
               'skipped_by_reason', coalesce((select jsonb_agg(jsonb_build_array(coalesce(public.rate_safe_text(e.key), '(reason withheld)'), public.rate_count(e.value)) order by e.key)
                                               from jsonb_each(case when jsonb_typeof(t -> 'skipped_by_reason') = 'object' then t -> 'skipped_by_reason' else '{}'::jsonb end) e), '[]'::jsonb),
               'rejected_by_code', coalesce((select jsonb_agg(jsonb_build_array(e.key, public.rate_count(e.value)) order by e.key)
                                              from jsonb_each(case when jsonb_typeof(t -> 'rejected_by_code') = 'object' then t -> 'rejected_by_code' else '{}'::jsonb end) e
                                             where e.key ~ '^[A-Z][A-Z0-9_]{1,63}$'), '[]'::jsonb),
               'balanced', case when jsonb_typeof(t -> 'balanced') = 'boolean' then t -> 'balanced' end) order by o)
        from jsonb_array_elements(case when jsonb_typeof(v_imp.reconciliation -> 'tables') = 'array' then v_imp.reconciliation -> 'tables' else '[]'::jsonb end)
             with ordinality x(t, o)
       where jsonb_typeof(t) = 'object'), '[]'::jsonb),
    'counts', jsonb_build_object(
      'source_rows', public.rate_count(coalesce(v_imp.reconciliation -> 'source_rows', v_imp.reconciliation -> 'data_rows')),
      'mapped',   public.rate_count(coalesce(v_imp.reconciliation -> 'totals' -> 'mapped',   v_imp.reconciliation -> 'mapped')),
      'skipped',  public.rate_count(coalesce(v_imp.reconciliation -> 'totals' -> 'skipped',  v_imp.reconciliation -> 'skipped')),
      'rejected', public.rate_count(coalesce(v_imp.reconciliation -> 'totals' -> 'rejected', v_imp.reconciliation -> 'rejected')),
      'lines',    public.rate_count(coalesce(v_imp.reconciliation -> 'totals' -> 'lines',    v_imp.reconciliation -> 'lines'))))
    into v_recon;

  -- the mapped source rows, from each line's own cell (at most 5000 distinct rows)
  v_prov := case when jsonb_typeof(v_imp.provenance -> 'lines') = 'array' then v_imp.provenance -> 'lines' else '[]'::jsonb end;
  select coalesce(jsonb_agg(jsonb_build_object('sheet', sheet, 'table', tbl, 'row', rn, 'lines', n) order by sheet, tbl nulls last, rn), '[]'::jsonb)
    into v_rows
    from (select split_part(c.cell, '!', 1) as sheet,
                 (substring(l ->> 'line_id' from ':t([0-9]{1,4})r[0-9]{1,7}c[0-9]{1,5}$'))::int as tbl,
                 (substring(c.cell from '![A-Z]{1,3}([0-9]{1,7})$'))::int as rn,
                 count(*)::int as n
            from jsonb_array_elements(v_prov) l, lateral (select public.rate_cell_ref(l ->> 'cell') as cell) c
           where jsonb_typeof(l) = 'object' and c.cell ~ '![A-Z]{1,3}[0-9]{1,7}$'
           group by 1, 2, 3
           order by 1, 2 nulls last, 3
           limit 5000) r;

  -- the candidate tariffs, with their charge counts
  v_heads := public.import_tariff_heads(v_imp);
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', h ->> 'id', 'version', h ->> 'version', 'valid_from', h ->> 'valid_from', 'valid_to', h ->> 'valid_to',
           'modes', h -> 'modes', 'lines', (h ->> 'lines')::int,
           'charges', coalesce((select sum(case when jsonb_typeof(l -> 'charges') = 'array' then jsonb_array_length(l -> 'charges') else 0 end)
                                  from jsonb_array_elements(case when jsonb_typeof(t -> 'lines') = 'array' then t -> 'lines' else '[]'::jsonb end) l), 0)::int)
         order by o), '[]'::jsonb)
    into v_tariffs
    from jsonb_array_elements(v_heads) with ordinality x(h, o)
    left join lateral (select t from jsonb_array_elements(case when jsonb_typeof(v_imp.tariffs) = 'array' then v_imp.tariffs else '[]'::jsonb end) t
                        where t ->> 'id' = h ->> 'id' limit 1) tt on true;

  -- per carrier: charge codes (first appearance), included codes, first and last source row
  with ls as (
    select l, (t_o * 1000000 + l_o) as pos
      from jsonb_array_elements(case when jsonb_typeof(v_imp.tariffs) = 'array' then v_imp.tariffs else '[]'::jsonb end) with ordinality a(t, t_o),
           jsonb_array_elements(case when jsonb_typeof(t -> 'lines') = 'array' then t -> 'lines' else '[]'::jsonb end) with ordinality b(l, l_o)
     where jsonb_typeof(l) = 'object'
  ), carriers as (
    select l ->> 'mode' as mode, l ->> 'carrier' as carrier, min(pos) as pos from ls
     where l ->> 'mode' ~ '^[A-Z]{2,8}$' and length(l ->> 'carrier') between 1 and 120 and (l ->> 'carrier') !~ '[[:cntrl:]]'
     group by 1, 2
  ), charges as (
    select l ->> 'mode' as mode, l ->> 'carrier' as carrier, c ->> 'code' as code, min(pos * 100 + c_o) as pos
      from ls, jsonb_array_elements(case when jsonb_typeof(l -> 'charges') = 'array' then l -> 'charges' else '[]'::jsonb end) with ordinality y(c, c_o)
     where c ->> 'code' ~ '^[A-Za-z0-9_]{1,24}$'
     group by 1, 2, 3
  ), prov as (
    select l ->> 'mode' as mode, l ->> 'carrier' as carrier,
           (substring(public.rate_cell_ref(p ->> 'cell') from '![A-Z]{1,3}([0-9]{1,7})$'))::int as rn,
           case when jsonb_typeof(p -> 'included') = 'array' then p -> 'included' else '[]'::jsonb end as included
      from ls join jsonb_array_elements(v_prov) p on p ->> 'line_id' = ls.l ->> 'id'
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'mode', k.mode, 'carrier', k.carrier,
           'charges', coalesce((select jsonb_agg(ch.code order by ch.pos) from charges ch where ch.mode = k.mode and ch.carrier = k.carrier), '[]'::jsonb),
           'included', coalesce((select jsonb_agg(distinct inc order by inc) from prov p, jsonb_array_elements_text(p.included) inc
                                  where p.mode = k.mode and p.carrier = k.carrier and inc ~ '^[A-Za-z0-9_]{1,24}$'), '[]'::jsonb),
           'first_row', (select min(p.rn) from prov p where p.mode = k.mode and p.carrier = k.carrier),
           'last_row', (select max(p.rn) from prov p where p.mode = k.mode and p.carrier = k.carrier))
         order by k.pos), '[]'::jsonb)
    into v_carrier
    from carriers k;

  -- the diff: counts, rows (server Δ%, sorted, bounded), coverage
  v_diff := case when jsonb_typeof(v_imp.diff) = 'object' then v_imp.diff else '{}'::jsonb end;
  v_counts := case when jsonb_typeof(v_diff -> 'counts') = 'object'
                        and (select bool_and(public.rate_count(v_diff -> 'counts' -> k) is not null)
                               from unnest(array['ADDED', 'REMOVED', 'CHANGED', 'VALIDITY_ONLY', 'UNCHANGED']) k)
                   then jsonb_build_object(
                     'ADDED', public.rate_count(v_diff -> 'counts' -> 'ADDED'), 'REMOVED', public.rate_count(v_diff -> 'counts' -> 'REMOVED'),
                     'CHANGED', public.rate_count(v_diff -> 'counts' -> 'CHANGED'), 'VALIDITY_ONLY', public.rate_count(v_diff -> 'counts' -> 'VALIDITY_ONLY'),
                     'UNCHANGED', public.rate_count(v_diff -> 'counts' -> 'UNCHANGED')) end;
  with r as (
    select public.rate_diff_row(x) as d
      from jsonb_array_elements(case when jsonb_typeof(v_diff -> 'rows') = 'array' then v_diff -> 'rows' else '[]'::jsonb end) x
  ), s as (
    select d, row_number() over (order by (d ->> 'max_abs_delta_pct')::numeric desc nulls last,
                                          array_position(array['CHANGED', 'ADDED', 'REMOVED', 'VALIDITY_ONLY'], d ->> 'bucket'),
                                          concat_ws(' · ', d ->> 'mode', d ->> 'carrier', d ->> 'origin', d ->> 'destination', coalesce(d ->> 'equipment', '–'), d ->> 'charge')) as rn
      from r where d is not null and (v_bucket is null or d ->> 'bucket' = v_bucket)
  )
  select count(*)::int, coalesce(jsonb_agg(d order by rn) filter (where rn > v_offset and rn <= v_offset + v_limit), '[]'::jsonb) into v_total, v_drows from s;
  -- the rows each bucket holds (the chips' counts, and what paging can reach)
  select jsonb_build_object(
           'ADDED', count(*) filter (where x ->> 'bucket' = 'ADDED'), 'REMOVED', count(*) filter (where x ->> 'bucket' = 'REMOVED'),
           'CHANGED', count(*) filter (where x ->> 'bucket' = 'CHANGED'), 'VALIDITY_ONLY', count(*) filter (where x ->> 'bucket' = 'VALIDITY_ONLY'))
    into v_rcounts
    from jsonb_array_elements(case when jsonb_typeof(v_diff -> 'rows') = 'array' then v_diff -> 'rows' else '[]'::jsonb end) x
   where jsonb_typeof(x) = 'object';
  select coalesce(jsonb_agg(jsonb_build_object(
           'mode', c ->> 'mode', 'carrier', c ->> 'carrier', 'origin', c ->> 'origin', 'destination', c ->> 'destination',
           'before', coalesce((select jsonb_agg(e order by o) from jsonb_array_elements_text(c -> 'before') with ordinality y(e, o) where e ~ '^([A-Z0-9]{2,6}|\*)$'), '[]'::jsonb),
           'after',  coalesce((select jsonb_agg(e order by o) from jsonb_array_elements_text(c -> 'after')  with ordinality y(e, o) where e ~ '^([A-Z0-9]{2,6}|\*)$'), '[]'::jsonb),
           'status', c ->> 'status') order by o) filter (where n <= v_lanes), '[]'::jsonb), count(*)::int
    into v_cover, v_ctotal
    from (select c, o, row_number() over (order by o) as n
            from jsonb_array_elements(case when jsonb_typeof(v_diff -> 'coverage') = 'array' then v_diff -> 'coverage' else '[]'::jsonb end) with ordinality x(c, o)
           where jsonb_typeof(c) = 'object' and c ->> 'mode' ~ '^[A-Z]{2,8}$' and length(c ->> 'carrier') between 1 and 120
             and c ->> 'origin' ~ '^[A-Za-z0-9:_ -]{1,40}$' and c ->> 'destination' ~ '^[A-Za-z0-9:_ -]{1,40}$'
             and c ->> 'status' in ('kept', 'added', 'dropped', 'changed')
             and jsonb_typeof(c -> 'before') = 'array' and jsonb_typeof(c -> 'after') = 'array') cv;

  -- what an activation supersedes (0038's rule) — or, once activated, what it superseded and wrote
  v_pending := v_imp.status in ('draft', 'blocked', 'ready');
  if v_pending then
    select coalesce(jsonb_agg(public.rate_snapshot_json(s, ri.file_name,
             case when exists (select 1 from jsonb_array_elements(v_heads) h where h ->> 'id' = s.tariff_id) then 'replaces' else 'retires' end)
             order by s.tariff_id, s.version), '[]'::jsonb), count(*)
      into v_snaps, v_n
      from (select s.id from public.tariff_snapshots s
             where s.tenant_id = v_tenant and s.status = 'active'
               and (s.tariff_id in (select h ->> 'id' from jsonb_array_elements(v_heads) h)
                    or s.import_id in (select mp.id from public.rate_imports mp where mp.tenant_id = v_tenant and mp.mapping_id = v_imp.mapping_id))
             order by s.tariff_id, s.version
             limit 501) k
      join public.tariff_snapshots s on s.id = k.id
      left join public.rate_imports ri on ri.tenant_id = s.tenant_id and ri.id = s.import_id;
  elsif v_imp.status in ('activated', 'superseded') then
    select coalesce(jsonb_agg(public.rate_snapshot_json(s, ri.file_name,
             case when s.import_id = v_imp.id then 'written'
                  when exists (select 1 from jsonb_array_elements(v_heads) h where h ->> 'id' = s.tariff_id) then 'replaced' else 'retired' end)
             order by s.tariff_id, s.version), '[]'::jsonb), count(*)
      into v_snaps, v_n
      from (select s.id from public.tariff_snapshots s
             where s.tenant_id = v_tenant and (s.import_id = v_imp.id or s.superseded_by_import = v_imp.id)
             order by s.tariff_id, s.version
             limit 501) k
      join public.tariff_snapshots s on s.id = k.id
      left join public.rate_imports ri on ri.tenant_id = s.tenant_id and ri.id = s.import_id;
  else
    v_snaps := '[]'::jsonb;
    v_n := 0;
  end if;
  if v_n > 500 then
    v_snaps := v_snaps - 500;
  end if;

  return jsonb_build_object(
    'import', jsonb_build_object(
      'id', v_imp.id, 'status', v_imp.status, 'file_name', v_imp.file_name, 'file_sha256', v_imp.file_sha256,
      'mapping_id', v_imp.mapping_id, 'mapping_version', v_imp.mapping_version, 'created_at', v_imp.created_at, 'created_by', v_imp.created_by,
      'acknowledged_warning_codes', (select jsonb_agg(c order by c) from unnest(v_imp.acknowledged_warning_codes) c where c ~ '^[A-Z][A-Z0-9_]{1,63}$'),
      'reviewer_valid_to', v_imp.reviewer_valid_to, 'activated_by_email', v_imp.activated_by_email, 'activated_at', v_imp.activated_at,
      'rejected_by_email', v_imp.rejected_by_email, 'rejected_at', v_imp.rejected_at, 'rejection_reason', v_imp.rejection_reason,
      'superseded_at', v_imp.superseded_at),
    'issues', v_issues,
    'issue_total', v_codes -> 'issue_total',
    'blocking_codes', v_codes -> 'blocking_codes',
    'warning_codes', v_codes -> 'warning_codes',
    'reconciliation', v_recon,
    'rows', v_rows,
    'tariffs', v_tariffs,
    'carriers', v_carrier,
    'diff_counts', v_counts,
    'row_counts', v_rcounts,
    'rows_total', v_total,
    'diff_rows', v_drows,
    'coverage', v_cover,
    'coverage_total', v_ctotal,
    'supersedes', jsonb_build_object(
      'snapshots', v_snaps,
      'retired_from', case when v_pending then (select min(h ->> 'valid_from') from jsonb_array_elements(v_heads) h) end,
      'truncated', v_n > 500));
end;
$$;

-- ── 4. rate_snapshot_list ────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.rate_snapshot_list(p_limit int default 500)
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
  v_limit  int := least(greatest(coalesce(p_limit, 500), 1), 1000);
  v_snaps  jsonb;
  v_n      int;
begin
  if v_uid is null then
    raise exception 'rate_snapshot_list: sign in to read tariff snapshots' using errcode = 'QA401';
  end if;
  if v_tenant is null or v_role is null then
    raise exception 'rate_snapshot_list: your account has no company role' using errcode = 'QA403';
  end if;
  select coalesce(jsonb_agg(public.rate_snapshot_json(s, ri.file_name, null) order by s.status, s.activated_at desc, s.tariff_id), '[]'::jsonb), count(*)
    into v_snaps, v_n
    from (select s.id from public.tariff_snapshots s
           where s.tenant_id = v_tenant
           order by s.status, s.activated_at desc, s.tariff_id
           limit v_limit + 1) k
    join public.tariff_snapshots s on s.id = k.id
    left join public.rate_imports ri on ri.tenant_id = s.tenant_id and ri.id = s.import_id;
  if v_n > v_limit then
    v_snaps := v_snaps - v_limit;
  end if;
  return jsonb_build_object('snapshots', v_snaps, 'truncated', v_n > v_limit);
end;
$$;

-- ── 5. rate_imports_pending ──────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.rate_imports_pending()
returns int
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_tenant uuid := public.auth_tenant_id();
  v_role   public.tenant_role := public.auth_role();
begin
  if v_uid is null then
    raise exception 'rate_imports_pending: sign in to read rate imports' using errcode = 'QA401';
  end if;
  if v_tenant is null or v_role is null then
    raise exception 'rate_imports_pending: your account has no company role' using errcode = 'QA403';
  end if;
  return (select count(*)::int from public.rate_imports i where i.tenant_id = v_tenant and i.status in ('ready', 'blocked'));
end;
$$;

-- ── 5b. the reviewer's acts, restated from 0040: the audit row and the return value are the hash-free copy ─────────────
create or replace function public.activate_rate_import(p_import_id uuid, p_acknowledged_warning_codes text[], p_reviewer_valid_to date default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid      uuid := auth.uid();
  v_tenant   uuid := public.auth_tenant_id();
  v_role     public.tenant_role := public.auth_role();
  v_now      timestamptz := clock_timestamp();
  v_email    text;
  v_mapping  text;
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
  v_chash    text;
  -- the checked tariffs, in import order, before anything is written
  v_tariffs  jsonb[] := '{}';
  v_froms    date[] := '{}';
  v_tos      date[] := '{}';
  v_fills    jsonb[] := '{}';   -- per tariff: the line ids the reviewer's date filled, or null (its end is the sheet's)
  v_chashes  text[] := '{}';    -- per tariff: its canonical_hash, or null when the reviewer's date filled it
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
  -- 0040: activating is a reviewer's or the owner's act; a viewer only reads
  if v_role is distinct from 'reviewer' and v_role is distinct from 'owner' then
    raise exception 'activate_rate_import: the % role cannot activate an import — activating needs the reviewer or owner role', coalesce(v_role::text, 'unknown')
      using errcode = 'QA403';
  end if;
  -- one activation of a mapping at a time (review L3): the lock is taken before the import's state is read
  -- and held until the transaction ends, so a second activation of the mapping waits and then sees the first
  select i.mapping_id into v_mapping from public.rate_imports i where i.id = p_import_id and i.tenant_id = v_tenant;
  if not found then
    raise exception 'activate_rate_import: % is not an import of the caller''s tenant', p_import_id using errcode = 'check_violation';
  end if;
  perform pg_advisory_xact_lock(public.rate_activation_lock_key(v_tenant, v_mapping));
  select * into v_imp from public.rate_imports i where i.id = p_import_id and i.tenant_id = v_tenant for update;
  -- idempotent: the first activation stands, and is returned as it was
  if v_imp.status in ('activated', 'superseded') then
    return public.rate_activation_public(v_imp.activation);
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
  -- the diff was computed against the mapping's active set named in its base (an import of 0038 has none:
  -- an empty set); this activation supersedes the set as it is now, so a changed one makes the diff stale
  if public.rate_mapping_active_set(v_tenant, v_imp.mapping_id) is distinct from coalesce(v_imp.diff_base -> 'snapshots', '[]'::jsonb) then
    raise exception 'activate_rate_import: the active snapshots of mapping % changed after import % was created, so its diff base is stale — re-run the import so its diff is current',
      v_imp.mapping_id, p_import_id using errcode = 'QA409';
  end if;
  -- … and it supersedes the active snapshot of each of its tariff ids, whatever the mapping: one activated
  -- again, through another mapping, after the import was created makes the diff stale too
  if exists (select 1 from public.tariff_snapshots s
              where s.tenant_id = v_tenant and s.status = 'active' and s.activated_at > v_imp.created_at
                and s.tariff_id in (select t ->> 'id' from jsonb_array_elements(v_imp.tariffs) t)) then
    raise exception 'activate_rate_import: a tariff of % was activated again after this import was created, through another mapping than % — re-run the import so its diff is current',
      p_import_id, v_imp.mapping_id using errcode = 'QA409';
  end if;

  -- ── every tariff is checked (and an open-ended one filled) before anything is written ──
  for v_t in select e.value from jsonb_array_elements(v_imp.tariffs) with ordinality e order by e.ordinality loop
    v_tid := v_t ->> 'id';
    v_ver := v_t ->> 'version';
    v_from := (v_t ->> 'valid_from')::date;
    v_fill := null;
    -- the receipt hash travels on the snapshot row, not in the tariff (loadTariff refuses unknown keys)
    v_chash := case when jsonb_typeof(v_t -> 'canonical_hash') = 'string' then v_t ->> 'canonical_hash' end;
    v_t := v_t - 'canonical_hash';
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
      -- the filled tariff is not the one the producer hashed (it had no end): no canonical_hash (ASSUMPTIONS N19)
      v_chash := null;
    elsif v_chash is null then
      raise exception 'activate_rate_import: tariff % of % carries no canonical_hash (loadTariff''s content hash, which quote receipts name) — re-run the import',
        v_tid, p_import_id using errcode = 'check_violation';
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
    v_chashes := v_chashes || v_chash;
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
                                         status, activated_by, activated_by_email, activated_at, provenance, reviewer_valid_to, canonical_hash)
    values (v_new, v_tenant, v_imp.id, v_tid, v_ver,
            array(select distinct l ->> 'mode' from jsonb_array_elements(v_t -> 'lines') l order by 1),
            v_t, v_from, v_to, 'active', v_uid, v_email, v_now, v_sprov,
            case when v_fills[v_i] is not null then p_reviewer_valid_to end, v_chashes[v_i])
    returning content_hash into v_hash;
    v_snaps := v_snaps || jsonb_build_object('id', v_new, 'tariff_id', v_tid, 'version', v_ver, 'content_hash', v_hash,
                                             'canonical_hash', v_chashes[v_i], 'valid_from', v_from, 'valid_to', v_to,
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

  -- 0042: the full record (with the diff hash and each snapshot's hashes) stays on the import row; the audit row and the
  -- caller get the hash-free copy, naming the import
  insert into public.audit_log (tenant_id, request_id, event, actor_id, actor_type, actor_uid, actor_email, detail)
  values (v_tenant, null, 'rate_import_activated', v_uid, 'user', v_uid, v_email, public.rate_activation_public(v_result));
  return public.rate_activation_public(v_result);
end; $$;

create or replace function public.reject_rate_import(p_import_id uuid, p_reason text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid    uuid := auth.uid();
  v_tenant uuid := public.auth_tenant_id();
  v_role   public.tenant_role := public.auth_role();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_imp    public.rate_imports;
  v_email  text;
begin
  if v_uid is null then
    raise exception 'reject_rate_import: only an authenticated reviewer can reject an import' using errcode = 'check_violation';
  end if;
  if v_tenant is null then
    raise exception 'reject_rate_import: caller has no tenant' using errcode = 'check_violation';
  end if;
  -- 0040: rejecting is a reviewer's or the owner's act; a viewer only reads
  if v_role is distinct from 'reviewer' and v_role is distinct from 'owner' then
    raise exception 'reject_rate_import: the % role cannot reject an import — rejecting needs the reviewer or owner role', coalesce(v_role::text, 'unknown')
      using errcode = 'QA403';
  end if;
  if length(v_reason) = 0 or length(v_reason) > 1000 then
    raise exception 'reject_rate_import: a rejection needs a reason (1–1000 characters)' using errcode = 'check_violation';
  end if;
  select * into v_imp from public.rate_imports i where i.id = p_import_id and i.tenant_id = v_tenant for update;
  if not found then
    raise exception 'reject_rate_import: % is not an import of the caller''s tenant', p_import_id using errcode = 'check_violation';
  end if;
  if v_imp.status = 'rejected' then
    return v_imp.id;
  end if;
  if v_imp.status not in ('draft', 'blocked', 'ready') then
    raise exception 'reject_rate_import: % is % — an activated import is superseded by a newer one, never rejected', p_import_id, v_imp.status
      using errcode = 'check_violation';
  end if;
  v_email := (select u.email from auth.users u where u.id = v_uid);
  update public.rate_imports
     set status = 'rejected', rejected_by = v_uid, rejected_by_email = v_email, rejected_at = clock_timestamp(), rejection_reason = v_reason
   where id = v_imp.id;
  insert into public.audit_log (tenant_id, request_id, event, actor_id, actor_type, actor_uid, actor_email, detail)
  values (v_tenant, null, 'rate_import_rejected', v_uid, 'user', v_uid, v_email,
          jsonb_build_object('import_id', v_imp.id, 'reason', v_reason, 'file_sha256', v_imp.file_sha256,
                             'mapping_id', v_imp.mapping_id, 'mapping_version', v_imp.mapping_version));
  return v_imp.id;
end; $$;

-- ── 5c. request_provenance, restated from 0041: no content_hash on a line; each snapshot carries its id ──────────────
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
                         'tariff_version', l -> 'receipt' ->> 'tariff_version')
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
             'id',                 s.id,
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

-- ── 6. access: the browser reads rate data only through the RPCs above ───────────────────────────────────────────────
revoke select on table public.rate_mappings, public.rate_imports, public.tariff_snapshots from authenticated;
revoke all on function public.import_blocking_count(public.rate_imports) from public, anon, authenticated, service_role;
revoke all on function public.import_warning_count(public.rate_imports) from public, anon, authenticated, service_role;
revoke all on function public.import_tariff_heads(public.rate_imports) from public, anon, authenticated, service_role;

revoke all on function public.rate_safe_text(text) from public, anon, authenticated, service_role;
revoke all on function public.rate_cell_ref(text) from public, anon, authenticated, service_role;
revoke all on function public.rate_count(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.rate_diff_change(jsonb, boolean) from public, anon, authenticated, service_role;
revoke all on function public.rate_diff_row(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.rate_snapshot_json(public.tariff_snapshots, text, text) from public, anon, authenticated, service_role;
revoke all on function public.rate_activation_public(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.rate_import_summary_row(public.rate_imports) from public, anon, authenticated, service_role;
revoke all on function public.rate_import_summarise() from public, anon, authenticated, service_role;
-- the restated functions keep their grants (create or replace); stated again for the record
revoke all on function public.activate_rate_import(uuid, text[], date) from public, anon, service_role;
grant execute on function public.activate_rate_import(uuid, text[], date) to authenticated;
revoke all on function public.reject_rate_import(uuid, text) from public, anon, service_role;
grant execute on function public.reject_rate_import(uuid, text) to authenticated;
revoke all on function public.request_provenance(uuid) from public, anon, service_role;
grant execute on function public.request_provenance(uuid) to authenticated;

revoke all on function public.rate_import_list(timestamptz, uuid, timestamptz, uuid, int) from public, anon, service_role;
revoke all on function public.rate_import_report(uuid, text, int, int, int) from public, anon, service_role;
revoke all on function public.rate_snapshot_list(int) from public, anon, service_role;
revoke all on function public.rate_imports_pending() from public, anon, service_role;
grant execute on function public.rate_import_list(timestamptz, uuid, timestamptz, uuid, int) to authenticated;
grant execute on function public.rate_import_report(uuid, text, int, int, int) to authenticated;
grant execute on function public.rate_snapshot_list(int) to authenticated;
grant execute on function public.rate_imports_pending() to authenticated;
