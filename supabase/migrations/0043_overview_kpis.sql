-- 0043 — dashboard Stage 3 (spec docs/superpowers/specs/2026-11-29-dashboard-adaptive-design.md item 7): the Overview
-- home reads its figures through ONE role-checked, tenant-scoped read RPC that returns aggregates — counts, medians and
-- the AI spend — never a request's sender address field, body, quote total or any other amount; and the company gets a
-- time zone (owner decision 2026-11-29) that sets the Overview's days. Apply after 0042
-- (docs/setup/dashboard-stage3-deploy.md).
--
--   company_settings.time_zone  the company's IANA time zone. New companies: 'UTC' (the column default — a worldwide
--     product has no better guess); the seeded Linkport (a Dutch forwarder) is moved to 'Europe/Amsterdam' here, as a new
--     settings version written by no session, and the seed sets it on a fresh stack. One rule, in company_time_zone_ok and
--     apps/web src/lib/settings.ts (a test compares the two patterns): a name of the IANA shape — 'UTC' or Area/Location
--     (/Sub) with capitalised parts — that pg_timezone_names lists. It is the thirteenth key of the settings document:
--     company_settings_doc returns it, company_settings_problems requires and checks it (0040's check for the other
--     twelve is kept, renamed company_settings_problems_0040, and called for them), update_company_settings stores it
--     (restated from 0040 but for that line); so the owner changes it like any setting — a new version, a history row,
--     an audit row naming it — and every write path refuses an unknown zone. The worker does not read it.
--
--   overview_kpis(p_days) → jsonb
--     Caller: a signed-in member of a tenant, any role (owner | reviewer | viewer — reading is every role's right, 0040).
--     No session → QA401; no company role → QA403. The tenant is the caller's own (auth_tenant_id): the function takes
--     no tenant or request id, so another tenant's rows cannot be named. p_days: 7, 30 or 90 — anything else (null
--     included) → 22023. It then runs overview_kpis_at(the caller's tenant, p_days, now()).
--   overview_kpis_at(p_tenant, p_days, p_now) → jsonb  (internal: no API role — it takes any tenant; the proof calls it
--     with a fixed "now" to pin the time-zone cases)
--     Time: days are the company's calendar days in its time zone (company_settings.time_zone; UTC when it has no
--     settings row). The period is today (local) and the p_days − 1 days before it: [from 00:00 local, now]. The previous
--     period is like for like — the same local wall-clock span ending p_days days before now: [from − p_days days,
--     now − p_days days) — and its requests count only what had happened by its end: a draft ready, an approval or an
--     escalation after it does not count (so a request still maturing now is never compared with one that had longer).
--     The facts it counts, all already stored:
--       received        quote_requests.created_at (when QuoteAgent stored the request)
--       draft ready     the request's first audit_log 'quote' row (persist_run_outcome writes it in the transaction that
--                       moves the request to awaiting_review; a request is quoted at most once — a re-run only follows an
--                       escalation or a run error, requeue_request 0040)
--       approved        the request's first audit_log transition into 'sending' by a user (actor_type 'user':
--                       approve_request; the trigger's system rows are not approvals)
--       escalated       an audit_log 'escalate' row (for the previous period: before its end and no draft by then)
--       sent            the status 'sent' (drafts.sent_at is set in the same step by finalize_send)
--       AI spend        audit_log.est_cost_usd from 0 to 1,000,000 (a negative, NaN or infinite cost is left out),
--                       summed by the row's local day (placeholder prices: ASSUMPTIONS E3)
--     Requests are a cohort: a request counts in the period it was received in — with its CURRENT status in this period,
--     with its status at the period's end in the previous one — and its times are measured from its own receipt; a
--     negative time (a draft recorded before its request) is left out of the median.
--     Returns (every value picked by name; the proof allowlists every key):
--       period              days, tz (the zone used), from / to (local dates), as_of, previous_from / previous_to
--       coverage            first_request_at, first_spend_at — the tenant's first recorded request and valid spend row, so
--                           the dashboard can tell a previous period with no data from one that was not recorded yet
--       requests            total, previous, by_day (every local day of the period: day, received, quoted, escalated, other)
--       outcomes            quoted (= awaiting_review + sending + sent), awaiting_review, sending, sent, escalated, error,
--                           in_progress (received / processing), previous_quoted, previous_escalated
--       awaiting            now (awaiting review, not archived — not bound to the period), oldest_ready_at (the earliest
--                           draft-ready time of them all, their receipt when none is recorded), items: the 6 that have
--                           waited longest since their draft was ready (id, subject — the email's, untrusted, at most 160
--                           characters — received_at, ready_at, mode, flagged)
--       time_to_quote       median_seconds (received → draft ready), n, previous_median_seconds, previous_n
--       time_to_approval    the same, draft ready → approved
--       escalation_reasons  [{ reason, n }] of the period's escalated requests, most first (reason null: none recorded)
--       injections          flagged, previous
--       spend               total_usd, runs, previous_usd, previous_runs, month (YYYY-MM, local), month_to_date_usd,
--                           by_day (every local day: day, usd, runs), caps (daily_usd, monthly_usd from
--                           company_settings.llm_caps — stored, not enforced yet; null when none is stored)
--       modes               [{ mode, n }] of the period's quotes (quotes.mode; null for a v1 rate-card quote), most first
--     Never returned: a sender address field, a body, an extraction, a quote total or line, a currency, a model name,
--     tokens, an actor (a subject is the email's own text and may contain anything a sender wrote — members already read
--     it through RLS). Medians are percentile_cont(0.5), rounded to 0.1 s; USD sums are exact, rounded to 6 decimals.
--   SECURITY DEFINER (it counts rows the browser reads only row by row) with a pinned search_path; STABLE; authenticated only.
--
--   Indexes (the period and the one before it, by tenant and time — never the whole audit log):
--     quote_requests_tenant_created  (tenant_id, created_at)          the cohort, the first request
--     quote_requests_awaiting        (tenant_id, created_at) where awaiting review and not archived
--     audit_log_overview_facts       (tenant_id, created_at) include (request_id, event) where a 'quote' or 'escalate'
--                                    row or a user's transition into sending
--     audit_log_overview_spend       (tenant_id, created_at) include (est_cost_usd) where a cost is recorded
-- Proof: supabase/tests/dash_overview_kpis.sql (with a mutation run per guard), dash_overview_perf.sql (50,000 requests,
-- each period well under 300 ms), p3a_company_settings.sql (the time zone); matrix: hardening_function_privileges.sql.
-- ASSUMPTIONS Q13–Q17.

-- ── 1. the company's time zone ────────────────────────────────────────────────────────────────────────────────────────
alter table public.company_settings add column if not exists time_zone text not null default 'UTC';

-- The one rule: an IANA-shaped name the database's zone list holds (apps/web settings.ts TIME_ZONE_NAME is this pattern).
create or replace function public.company_time_zone_ok(p_zone text)
returns boolean
language sql
stable
set search_path = public
as $$
  select coalesce(p_zone ~ '^(UTC|[A-Z][A-Za-z_]+(/[A-Z][A-Za-z0-9_+-]*){1,2})$'
                  and exists (select 1 from pg_timezone_names z where z.name = p_zone), false)
$$;

-- 0040's check, kept for the twelve settings it knows; the document check below calls it and adds the time zone.
do $$
begin
  if to_regprocedure('public.company_settings_problems_0040(jsonb)') is null then
    alter function public.company_settings_problems(jsonb) rename to company_settings_problems_0040;
  end if;
end $$;

create or replace function public.company_settings_problems(p jsonb)
returns text[]
language plpgsql
stable
set search_path = public
as $$
declare v text[];
begin
  if p is null or jsonb_typeof(p) is distinct from 'object' then
    return array['the settings must be one JSON object'];
  end if;
  v := public.company_settings_problems_0040(p - 'time_zone');
  if not p ? 'time_zone' then
    v := v || 'missing setting "time_zone"'::text;
  elsif not coalesce(jsonb_typeof(p -> 'time_zone') = 'string' and public.company_time_zone_ok(p ->> 'time_zone'), false) then
    v := v || 'time_zone must be an IANA time zone the database knows, such as Europe/Amsterdam or UTC'::text;
  end if;
  return v;
end;
$$;

-- The settings document: the thirteen settings, as update_company_settings takes them and the history keeps them.
create or replace function public.company_settings_doc(s public.company_settings)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select jsonb_build_object(
    'quote_currency', s.quote_currency, 'reply_languages', to_jsonb(s.reply_languages), 'terms_ref', s.terms_ref,
    'show_carriers', s.show_carriers, 'carrier_labels', s.carrier_labels, 'quote_validity_days', s.quote_validity_days, 'margin_rules', s.margin_rules,
    'fx_source', s.fx_source, 'fuel_sources', s.fuel_sources, 'llm_caps', s.llm_caps, 'llm_enabled', s.llm_enabled,
    'retention', s.retention, 'time_zone', s.time_zone)
$$;

-- update_company_settings: verbatim from 0040, plus the time zone.
create or replace function public.update_company_settings(p_settings jsonb, p_expected_version int)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid      uuid := auth.uid();
  v_tenant   uuid := public.auth_tenant_id();
  v_role     public.tenant_role := public.auth_role();
  v_problems text[];
  v_old      public.company_settings;
  v_new      public.company_settings;
  v_olddoc   jsonb;
  v_newdoc   jsonb;
  v_changed  text[];
begin
  if v_uid is null then
    raise exception 'update_company_settings: only a signed-in owner can change the company settings' using errcode = 'check_violation';
  end if;
  if v_tenant is null then
    raise exception 'update_company_settings: caller has no tenant' using errcode = 'check_violation';
  end if;
  if v_role is distinct from 'owner' then
    raise exception 'update_company_settings: the % role cannot change the company settings — only the owner can', coalesce(v_role::text, 'unknown')
      using errcode = 'QA403';
  end if;
  if p_expected_version is null then
    raise exception 'update_company_settings: the version the owner edited is required' using errcode = 'check_violation';
  end if;
  v_problems := public.company_settings_problems(p_settings);
  if cardinality(v_problems) > 0 then
    raise exception 'update_company_settings: the settings are invalid: %', array_to_string(v_problems[1:10], '; ')
      || case when cardinality(v_problems) > 10 then format(' (and %s more)', cardinality(v_problems) - 10) else '' end
      using errcode = 'check_violation';
  end if;
  select * into v_old from public.company_settings s where s.tenant_id = v_tenant for update;
  if not found then
    raise exception 'update_company_settings: this company has no settings row yet — the operator creates it (docs/setup/p3a-deploy.md)'
      using errcode = 'check_violation';
  end if;
  if v_old.version <> p_expected_version then
    raise exception 'update_company_settings: the settings changed since you opened them (version % is current, you edited version %) — reload and edit again',
      v_old.version, p_expected_version using errcode = 'QA409';
  end if;
  v_olddoc := public.company_settings_doc(v_old);
  if v_olddoc = p_settings then
    -- nothing changed: no new version, no audit row
    return jsonb_build_object('version', v_old.version, 'changed', '[]'::jsonb, 'settings', v_olddoc);
  end if;

  update public.company_settings s
     set quote_currency      = p_settings ->> 'quote_currency',
         reply_languages     = array(select e from jsonb_array_elements_text(p_settings -> 'reply_languages') with ordinality x(e, ord) order by ord),
         terms_ref           = p_settings ->> 'terms_ref',
         show_carriers       = p_settings -> 'show_carriers',
         carrier_labels      = p_settings -> 'carrier_labels',
         quote_validity_days = (p_settings ->> 'quote_validity_days')::int,
         margin_rules        = p_settings -> 'margin_rules',
         fx_source           = p_settings ->> 'fx_source',
         fuel_sources        = p_settings -> 'fuel_sources',
         llm_caps            = p_settings -> 'llm_caps',
         llm_enabled         = (p_settings ->> 'llm_enabled')::boolean,
         retention           = p_settings -> 'retention',
         time_zone           = p_settings ->> 'time_zone',
         version             = v_old.version + 1
   where s.tenant_id = v_tenant
  returning * into v_new;
  v_newdoc := public.company_settings_doc(v_new);
  v_changed := array(select k from jsonb_object_keys(v_newdoc) k where v_newdoc -> k is distinct from v_olddoc -> k order by 1);

  insert into public.audit_log (tenant_id, request_id, event, actor_id, actor_type, actor_uid, actor_email, detail)
  values (v_tenant, null, 'company_settings_updated', v_uid, 'user', v_uid, v_new.updated_by_email,
          jsonb_build_object('version_from', v_old.version, 'version_to', v_new.version, 'changed', to_jsonb(v_changed)));
  return jsonb_build_object('version', v_new.version, 'changed', to_jsonb(v_changed), 'settings', v_newdoc);
end; $$;

-- The seeded Linkport is a Dutch forwarder: a new settings version in Europe/Amsterdam (no session: recorded as the system).
update public.company_settings s set time_zone = 'Europe/Amsterdam', version = s.version + 1
 where s.tenant_id = '11111111-1111-4111-8111-111111111111' and s.time_zone = 'UTC';

-- ── 2. the Overview's indexes ─────────────────────────────────────────────────────────────────────────────────────────
create index if not exists quote_requests_tenant_created on public.quote_requests (tenant_id, created_at);
create index if not exists quote_requests_awaiting on public.quote_requests (tenant_id, created_at, id)
  where status = 'awaiting_review' and archived_at is null;
create index if not exists audit_log_overview_facts on public.audit_log (tenant_id, created_at) include (request_id, event)
  where event in ('quote', 'escalate') or (event = 'transition' and actor_type = 'user' and detail ->> 'to' = 'sending');
create index if not exists audit_log_overview_spend on public.audit_log (tenant_id, created_at) include (est_cost_usd)
  where est_cost_usd is not null;

-- ── 3. the Overview's body (internal) ─────────────────────────────────────────────────────────────────────────────────
create or replace function public.overview_kpis_at(p_tenant uuid, p_days int, p_now timestamptz)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_tenant  uuid := p_tenant;
  v_tz      text := coalesce((select s.time_zone from public.company_settings s where s.tenant_id = p_tenant), 'UTC');
  v_now     timestamptz := p_now;
  v_today   date;
  v_from    date;
  v_start   timestamptz;  -- the period: [v_start, v_end) — today's local end bounds it, so its total is the sum of its days
  v_end     timestamptz;
  v_pstart  timestamptz;  -- the previous period, like for like: [v_pstart, v_pend)
  v_pend    timestamptz;
  v_mstart  timestamptz;  -- this local calendar month
  v_daily   jsonb;
  v_monthly jsonb;
  v_req     jsonb;
  v_spend   jsonb;
  v_wait    jsonb;
  v_rec     record;
  v_ready   timestamptz;
  v_items   jsonb[] := '{}';
begin
  v_today  := (v_now at time zone v_tz)::date;
  v_from   := v_today - (p_days - 1);
  v_start  := v_from::timestamp at time zone v_tz;
  v_end    := (v_today + 1)::timestamp at time zone v_tz;
  v_pstart := (v_from - p_days)::timestamp at time zone v_tz;
  v_pend   := ((v_now at time zone v_tz) - make_interval(days => p_days)) at time zone v_tz;
  v_mstart := date_trunc('month', v_now at time zone v_tz) at time zone v_tz;

  -- ── the requests of the period and the one before it, with the facts they are timed by ──
  with r as (
    select q.id, q.created_at, q.status, q.escalation_reason, q.injection_flag,
           q.created_at >= v_start as cur, (q.created_at at time zone v_tz)::date as day
      from public.quote_requests q
     where q.tenant_id = v_tenant and ((q.created_at >= v_start and q.created_at < v_end) or (q.created_at >= v_pstart and q.created_at < v_pend))
  ), f as (
    select a.request_id,
           min(a.created_at) filter (where a.event = 'quote') as ready_at,
           min(a.created_at) filter (where a.event = 'transition') as approved_at,
           bool_or(a.event = 'escalate' and a.created_at < v_pend) as escalated_early
      from public.audit_log a
     where a.tenant_id = v_tenant and a.created_at >= v_pstart
       and (a.event in ('quote', 'escalate') or (a.event = 'transition' and a.actor_type = 'user' and a.detail ->> 'to' = 'sending'))
     group by a.request_id
  ), rf as (
    -- the previous period's requests count only what had happened by its end (like for like)
    select r.*,
           case when r.cur or f.ready_at < v_pend then extract(epoch from f.ready_at - r.created_at)::float8 end as to_quote,
           case when r.cur or f.approved_at < v_pend then extract(epoch from f.approved_at - f.ready_at)::float8 end as to_approval,
           r.status in ('awaiting_review', 'sending', 'sent') as quoted,
           coalesce(f.ready_at < v_pend, false) as quoted_by_end,
           coalesce(f.escalated_early, false) and not coalesce(f.ready_at < v_pend, false) as escalated_by_end
      from r left join f on f.request_id = r.id
  ), t as (
    -- every scalar figure in one pass over the cohort; a negative time (bad data) is left out
    select count(*) filter (where rf.cur) as total,
           count(*) filter (where not rf.cur) as previous,
           count(*) filter (where rf.cur and rf.quoted) as quoted,
           count(*) filter (where rf.cur and rf.status = 'awaiting_review') as awaiting_review,
           count(*) filter (where rf.cur and rf.status = 'sending') as sending,
           count(*) filter (where rf.cur and rf.status = 'sent') as sent,
           count(*) filter (where rf.cur and rf.status = 'escalated') as escalated,
           count(*) filter (where rf.cur and rf.status = 'error') as error,
           count(*) filter (where rf.cur and rf.status in ('received', 'processing')) as in_progress,
           count(*) filter (where not rf.cur and rf.quoted_by_end) as previous_quoted,
           count(*) filter (where not rf.cur and rf.escalated_by_end) as previous_escalated,
           percentile_cont(0.5) within group (order by rf.to_quote) filter (where rf.cur and rf.to_quote >= 0) as q_med,
           count(*) filter (where rf.cur and rf.to_quote >= 0) as q_n,
           percentile_cont(0.5) within group (order by rf.to_quote) filter (where not rf.cur and rf.to_quote >= 0) as q_pmed,
           count(*) filter (where not rf.cur and rf.to_quote >= 0) as q_pn,
           percentile_cont(0.5) within group (order by rf.to_approval) filter (where rf.cur and rf.to_approval >= 0) as a_med,
           count(*) filter (where rf.cur and rf.to_approval >= 0) as a_n,
           percentile_cont(0.5) within group (order by rf.to_approval) filter (where not rf.cur and rf.to_approval >= 0) as a_pmed,
           count(*) filter (where not rf.cur and rf.to_approval >= 0) as a_pn,
           count(*) filter (where rf.cur and rf.injection_flag) as flagged,
           count(*) filter (where not rf.cur and rf.injection_flag and (rf.quoted_by_end or rf.escalated_by_end)) as previous_flagged
      from rf
  ), per_day as (
    select rf.day, count(*) as received,
           count(*) filter (where rf.quoted) as quoted,
           count(*) filter (where rf.status = 'escalated') as escalated
      from rf where rf.cur group by rf.day
  )
  select jsonb_build_object(
    'requests', jsonb_build_object(
      'total', t.total, 'previous', t.previous,
      'by_day', (select jsonb_agg(jsonb_build_object(
                   'day', d.day, 'received', coalesce(p.received, 0), 'quoted', coalesce(p.quoted, 0),
                   'escalated', coalesce(p.escalated, 0), 'other', coalesce(p.received - p.quoted - p.escalated, 0)) order by d.day)
                   from (select g::date as day from generate_series(v_from::timestamp, v_today::timestamp, interval '1 day') g) d
                   left join per_day p on p.day = d.day)),
    'outcomes', jsonb_build_object(
      'quoted', t.quoted, 'awaiting_review', t.awaiting_review, 'sending', t.sending, 'sent', t.sent, 'escalated', t.escalated,
      'error', t.error, 'in_progress', t.in_progress, 'previous_quoted', t.previous_quoted, 'previous_escalated', t.previous_escalated),
    'time_to_quote', jsonb_build_object(
      'median_seconds', round(t.q_med::numeric, 1), 'n', t.q_n, 'previous_median_seconds', round(t.q_pmed::numeric, 1), 'previous_n', t.q_pn),
    'time_to_approval', jsonb_build_object(
      'median_seconds', round(t.a_med::numeric, 1), 'n', t.a_n, 'previous_median_seconds', round(t.a_pmed::numeric, 1), 'previous_n', t.a_pn),
    'escalation_reasons', (select coalesce(jsonb_agg(jsonb_build_object('reason', x.reason, 'n', x.n) order by x.n desc, x.reason nulls last), '[]'::jsonb)
                             from (select rf.escalation_reason as reason, count(*) as n from rf
                                    where rf.cur and rf.status = 'escalated' group by rf.escalation_reason) x),
    'injections', jsonb_build_object('flagged', t.flagged, 'previous', t.previous_flagged),
    'modes', (select coalesce(jsonb_agg(jsonb_build_object('mode', x.mode, 'n', x.n) order by x.n desc, x.mode nulls last), '[]'::jsonb)
                from (select k.mode, count(*) as n from rf join public.quotes k on k.request_id = rf.id and k.tenant_id = v_tenant
                       where rf.cur group by k.mode) x))
    from t
    into v_req;

  -- ── AI spend: the valid cost rows of the period, the one before it and this month, by the local day they were written ──
  select case when jsonb_typeof(s.llm_caps -> 'daily_usd') = 'number' and (s.llm_caps ->> 'daily_usd')::numeric > 0 then s.llm_caps -> 'daily_usd' end,
         case when jsonb_typeof(s.llm_caps -> 'monthly_usd') = 'number' and (s.llm_caps ->> 'monthly_usd')::numeric > 0 then s.llm_caps -> 'monthly_usd' end
    into v_daily, v_monthly
    from public.company_settings s where s.tenant_id = v_tenant;

  with s as (
    select a.created_at, (a.created_at at time zone v_tz)::date as day, a.est_cost_usd as usd
      from public.audit_log a
     where a.tenant_id = v_tenant and a.est_cost_usd is not null and a.created_at >= least(v_pstart, v_mstart) and a.created_at < v_end
       and a.est_cost_usd between 0 and 1000000
  ), t as (
    select round(coalesce(sum(s.usd) filter (where s.created_at >= v_start), 0), 6) as total_usd,
           count(*) filter (where s.created_at >= v_start) as runs,
           round(coalesce(sum(s.usd) filter (where s.created_at >= v_pstart and s.created_at < v_pend), 0), 6) as previous_usd,
           count(*) filter (where s.created_at >= v_pstart and s.created_at < v_pend) as previous_runs,
           round(coalesce(sum(s.usd) filter (where s.created_at >= v_mstart), 0), 6) as month_to_date_usd
      from s
  ), per_day as (
    select s.day, sum(s.usd) as usd, count(*) as runs from s where s.created_at >= v_start group by s.day
  )
  select jsonb_build_object(
    'total_usd', t.total_usd, 'runs', t.runs, 'previous_usd', t.previous_usd, 'previous_runs', t.previous_runs,
    'month', to_char(v_now at time zone v_tz, 'YYYY-MM'), 'month_to_date_usd', t.month_to_date_usd,
    'by_day', (select jsonb_agg(jsonb_build_object('day', d.day, 'usd', round(coalesce(p.usd, 0), 6), 'runs', coalesce(p.runs, 0)) order by d.day)
                 from (select g::date as day from generate_series(v_from::timestamp, v_today::timestamp, interval '1 day') g) d
                 left join per_day p on p.day = d.day),
    'caps', jsonb_build_object('daily_usd', v_daily, 'monthly_usd', v_monthly))
    from t
    into v_spend;

  -- ── awaiting review now (not bound to the period): the count, the oldest ready time, the six longest waiting ──
  -- The six that have waited longest since their draft was ready (their receipt when none is recorded): the queue is walked
  -- in received order, each request's ready time looked up by its own index (audit_log_run_by_request), and the walk stops
  -- once six are held and the next request was received after the sixth's ready time — no later-received request can have
  -- waited longer (ready ≥ received). The first of the six is the oldest ready time of the whole queue.
  for v_rec in
    select q.id, left(q.subject, 160) as subject, q.created_at, q.injection_flag
      from public.quote_requests q
     where q.tenant_id = v_tenant and q.status = 'awaiting_review' and q.archived_at is null
     order by q.created_at, q.id
  loop
    exit when cardinality(v_items) >= 6 and v_rec.created_at > (v_items[6] ->> 'waiting_since')::timestamptz;
    v_ready := (select min(a.created_at) from public.audit_log a
                 where a.request_id = v_rec.id and a.tenant_id = v_tenant and a.event in ('quote', 'escalate') and a.event = 'quote');
    v_items := array(select e from unnest(v_items || jsonb_build_object(
                         'id', v_rec.id, 'subject', v_rec.subject, 'received_at', v_rec.created_at, 'ready_at', v_ready,
                         'flagged', v_rec.injection_flag, 'waiting_since', coalesce(v_ready, v_rec.created_at))) e
                      order by (e ->> 'waiting_since')::timestamptz, e ->> 'id'
                      limit 6);
  end loop;
  select jsonb_build_object(
    'now', (select count(*) from public.quote_requests q
             where q.tenant_id = v_tenant and q.status = 'awaiting_review' and q.archived_at is null),
    'oldest_ready_at', v_items[1] -> 'waiting_since',
    'items', coalesce((
      select jsonb_agg((u.e - 'waiting_since') || jsonb_build_object('mode', k.mode) order by u.ord)
        from unnest(v_items) with ordinality u(e, ord)
        left join public.quotes k on k.request_id = (u.e ->> 'id')::uuid and k.tenant_id = v_tenant), '[]'::jsonb))
    into v_wait;

  return jsonb_build_object(
    'period', jsonb_build_object('days', p_days, 'tz', v_tz, 'from', v_from, 'to', v_today, 'as_of', v_now,
                                 'previous_from', v_pstart, 'previous_to', v_pend),
    'coverage', jsonb_build_object(
      'first_request_at', (select min(q.created_at) from public.quote_requests q where q.tenant_id = v_tenant),
      'first_spend_at',   (select min(a.created_at) from public.audit_log a where a.tenant_id = v_tenant and a.est_cost_usd between 0 and 1000000)),
    'requests', v_req -> 'requests',
    'outcomes', v_req -> 'outcomes',
    'awaiting', v_wait,
    'time_to_quote', v_req -> 'time_to_quote',
    'time_to_approval', v_req -> 'time_to_approval',
    'escalation_reasons', v_req -> 'escalation_reasons',
    'injections', v_req -> 'injections',
    'spend', v_spend,
    'modes', v_req -> 'modes');
end;
$$;

-- ── 4. the browser's read: the guards, then the body for the caller's own tenant, now ──────────────────────────────
create or replace function public.overview_kpis(p_days int)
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
begin
  if v_uid is null then
    raise exception 'overview_kpis: sign in to read the overview' using errcode = 'QA401';
  end if;
  if v_tenant is null or v_role is null then
    raise exception 'overview_kpis: your account has no company role' using errcode = 'QA403';
  end if;
  if p_days is null or p_days not in (7, 30, 90) then
    raise exception 'overview_kpis: the period is 7, 30 or 90 days (got %)', coalesce(p_days::text, 'none') using errcode = '22023';
  end if;
  return public.overview_kpis_at(v_tenant, p_days, now());
end;
$$;

-- ── 5. access ─────────────────────────────────────────────────────────────────────────────────────────────────────────
revoke all on function public.company_time_zone_ok(text) from public, anon, authenticated, service_role;
revoke all on function public.company_settings_problems_0040(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.company_settings_problems(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.company_settings_doc(public.company_settings) from public, anon, authenticated, service_role;
revoke all on function public.update_company_settings(jsonb, int) from public, anon, service_role;
grant execute on function public.update_company_settings(jsonb, int) to authenticated;
revoke all on function public.overview_kpis_at(uuid, int, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.overview_kpis(int) from public, anon, service_role;
grant execute on function public.overview_kpis(int) to authenticated;
