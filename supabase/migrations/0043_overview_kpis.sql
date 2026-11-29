-- 0043 — dashboard Stage 3 (spec docs/superpowers/specs/2026-11-29-dashboard-adaptive-design.md item 7): the Overview
-- home reads its figures through ONE role-checked, tenant-scoped read RPC that returns aggregates — counts, medians and
-- the AI spend — never a request's sender, body, quote total or any other amount. Apply after 0042
-- (docs/setup/dashboard-stage3-deploy.md).
--
--   overview_kpis(p_days) → jsonb
--     Caller: a signed-in member of a tenant, any role (owner | reviewer | viewer — reading is every role's right, 0040).
--     No session → QA401; no company role → QA403. The tenant is the caller's own (auth_tenant_id): the function takes
--     no tenant or request id, so another tenant's rows cannot be named. p_days: 7, 30 or 90 — anything else (null
--     included) → 22023.
--     Time: days are UTC. company_settings stores no time zone; when one is stored this is where it applies. The period
--     is today (UTC) and the p_days − 1 days before it: [from 00:00 UTC, now]. The previous period is like for like —
--     the same elapsed span ending p_days days before now: [from − p_days days, now − p_days days).
--     The facts it counts, all already stored:
--       received        quote_requests.created_at (when QuoteAgent stored the request)
--       draft ready     the request's first audit_log 'quote' row (persist_run_outcome writes it in the transaction that
--                       moves the request to awaiting_review; a request is quoted at most once — a re-run only follows an
--                       escalation or a run error, requeue_request 0040)
--       approved        the request's first audit_log transition into 'sending' by a user (actor_type 'user':
--                       approve_request; the trigger's system rows are not approvals)
--       sent            the status 'sent' (drafts.sent_at is set in the same step by finalize_send)
--       AI spend        audit_log.est_cost_usd, summed by the row's created_at (placeholder prices: ASSUMPTIONS E3)
--     Requests are a cohort: a request counts in the period it was received in, with its CURRENT status, and its times
--     are measured from its own receipt.
--     Returns (every value picked by name; the proof allowlists every key):
--       period              days, tz ('UTC'), from / to (dates), as_of, previous_from / previous_to (instants)
--       coverage            first_request_at, first_spend_at — the tenant's first recorded request and spend row, so the
--                           dashboard can tell a previous period with no data from one that was not recorded yet
--       requests            total, previous, by_day (every day of the period: day, received, quoted, escalated, other)
--       outcomes            quoted (= awaiting_review + sending + sent), awaiting_review, sending, sent, escalated, error,
--                           in_progress (received / processing), previous_quoted, previous_escalated
--       awaiting            now (awaiting review, not archived — not bound to the period), items: the 6 oldest (id,
--                           subject — the email's, untrusted, at most 160 characters — received_at, ready_at, mode, flagged)
--       time_to_quote       median_seconds (received → draft ready), n, previous_median_seconds, previous_n
--       time_to_approval    the same, draft ready → approved
--       escalation_reasons  [{ reason, n }] of the period's escalated requests, most first (reason null: none recorded)
--       injections          flagged, previous
--       spend               total_usd, runs, previous_usd, previous_runs, month (YYYY-MM, UTC), month_to_date_usd,
--                           by_day (every day: day, usd, runs), caps (daily_usd, monthly_usd from company_settings.llm_caps
--                           — stored, not enforced yet; null when none is stored)
--       modes               [{ mode, n }] of the period's quotes (quotes.mode; null for a v1 rate-card quote), most first
--     Never returned: a sender address, a body, an extraction, a quote total or line, a currency, a model name, tokens,
--     an actor. Medians are percentile_cont(0.5), rounded to 0.1 s; USD sums are exact, rounded to 6 decimals.
--   SECURITY DEFINER (it counts rows the browser reads only row by row) with a pinned search_path; STABLE; authenticated only.
--
--   Indexes (the period and the one before it, by tenant and time — never the whole audit log):
--     quote_requests_tenant_created  (tenant_id, created_at)          the cohort, the first request
--     quote_requests_awaiting        (tenant_id, created_at) where awaiting review and not archived
--     audit_log_overview_facts       (tenant_id, created_at) include (request_id, event) where a 'quote' row or a
--                                    user's transition into sending
--     audit_log_overview_spend       (tenant_id, created_at) include (est_cost_usd) where a cost is recorded
-- Proof: supabase/tests/dash_overview_kpis.sql (with a mutation run per guard), dash_overview_perf.sql (50,000 requests,
-- each period well under 300 ms); matrix: hardening_function_privileges.sql. ASSUMPTIONS Q13–Q17.

create index if not exists quote_requests_tenant_created on public.quote_requests (tenant_id, created_at);
create index if not exists quote_requests_awaiting on public.quote_requests (tenant_id, created_at)
  where status = 'awaiting_review' and archived_at is null;
create index if not exists audit_log_overview_facts on public.audit_log (tenant_id, created_at) include (request_id, event)
  where event = 'quote' or (event = 'transition' and actor_type = 'user' and detail ->> 'to' = 'sending');
create index if not exists audit_log_overview_spend on public.audit_log (tenant_id, created_at) include (est_cost_usd)
  where est_cost_usd is not null;

create or replace function public.overview_kpis(p_days int)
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
  v_now     timestamptz := now();
  v_today   date;
  v_from    date;
  v_start   timestamptz;  -- the period: [v_start, v_end) — today's end bounds it, so its total is the sum of its days
  v_end     timestamptz;
  v_pstart  timestamptz;  -- the previous period, like for like: [v_pstart, v_pend)
  v_pend    timestamptz;
  v_mstart  timestamptz;  -- this calendar month (UTC)
  v_daily   jsonb;
  v_monthly jsonb;
  v_req     jsonb;
  v_spend   jsonb;
  v_wait    jsonb;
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

  v_today  := (v_now at time zone 'UTC')::date;
  v_from   := v_today - (p_days - 1);
  v_start  := v_from::timestamp at time zone 'UTC';
  v_end    := (v_today + 1)::timestamp at time zone 'UTC';
  v_pstart := v_start - make_interval(days => p_days);
  v_pend   := v_now - make_interval(days => p_days);
  v_mstart := date_trunc('month', v_now at time zone 'UTC') at time zone 'UTC';

  -- ── the requests of the period and the one before it, with the facts they are timed by ──
  with r as (
    select q.id, q.created_at, q.status, q.escalation_reason, q.injection_flag,
           q.created_at >= v_start as cur, (q.created_at at time zone 'UTC')::date as day
      from public.quote_requests q
     where q.tenant_id = v_tenant and ((q.created_at >= v_start and q.created_at < v_end) or (q.created_at >= v_pstart and q.created_at < v_pend))
  ), f as (
    select a.request_id,
           min(a.created_at) filter (where a.event = 'quote') as ready_at,
           min(a.created_at) filter (where a.event = 'transition') as approved_at
      from public.audit_log a
     where a.tenant_id = v_tenant and a.created_at >= v_pstart
       and (a.event = 'quote' or (a.event = 'transition' and a.actor_type = 'user' and a.detail ->> 'to' = 'sending'))
     group by a.request_id
  ), rf as (
    select r.*, f.ready_at, f.approved_at,
           extract(epoch from f.ready_at - r.created_at)::float8 as to_quote,
           extract(epoch from f.approved_at - f.ready_at)::float8 as to_approval,
           r.status in ('awaiting_review', 'sending', 'sent') as quoted
      from r left join f on f.request_id = r.id
  ), t as (
    -- every scalar figure in one pass over the cohort
    select count(*) filter (where rf.cur) as total,
           count(*) filter (where not rf.cur) as previous,
           count(*) filter (where rf.cur and rf.quoted) as quoted,
           count(*) filter (where rf.cur and rf.status = 'awaiting_review') as awaiting_review,
           count(*) filter (where rf.cur and rf.status = 'sending') as sending,
           count(*) filter (where rf.cur and rf.status = 'sent') as sent,
           count(*) filter (where rf.cur and rf.status = 'escalated') as escalated,
           count(*) filter (where rf.cur and rf.status = 'error') as error,
           count(*) filter (where rf.cur and rf.status in ('received', 'processing')) as in_progress,
           count(*) filter (where not rf.cur and rf.quoted) as previous_quoted,
           count(*) filter (where not rf.cur and rf.status = 'escalated') as previous_escalated,
           percentile_cont(0.5) within group (order by rf.to_quote) filter (where rf.cur and rf.to_quote is not null) as q_med,
           count(*) filter (where rf.cur and rf.to_quote is not null) as q_n,
           percentile_cont(0.5) within group (order by rf.to_quote) filter (where not rf.cur and rf.to_quote is not null) as q_pmed,
           count(*) filter (where not rf.cur and rf.to_quote is not null) as q_pn,
           percentile_cont(0.5) within group (order by rf.to_approval) filter (where rf.cur and rf.to_approval is not null) as a_med,
           count(*) filter (where rf.cur and rf.to_approval is not null) as a_n,
           percentile_cont(0.5) within group (order by rf.to_approval) filter (where not rf.cur and rf.to_approval is not null) as a_pmed,
           count(*) filter (where not rf.cur and rf.to_approval is not null) as a_pn,
           count(*) filter (where rf.cur and rf.injection_flag) as flagged,
           count(*) filter (where not rf.cur and rf.injection_flag) as previous_flagged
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

  -- ── AI spend: the cost rows of the period, the one before it and this month, by the day they were written ──
  select case when jsonb_typeof(s.llm_caps -> 'daily_usd') = 'number' and (s.llm_caps ->> 'daily_usd')::numeric > 0 then s.llm_caps -> 'daily_usd' end,
         case when jsonb_typeof(s.llm_caps -> 'monthly_usd') = 'number' and (s.llm_caps ->> 'monthly_usd')::numeric > 0 then s.llm_caps -> 'monthly_usd' end
    into v_daily, v_monthly
    from public.company_settings s where s.tenant_id = v_tenant;

  with s as (
    select a.created_at, (a.created_at at time zone 'UTC')::date as day, a.est_cost_usd as usd
      from public.audit_log a
     where a.tenant_id = v_tenant and a.est_cost_usd is not null and a.created_at >= least(v_pstart, v_mstart) and a.created_at < v_end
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
    'month', to_char(v_now at time zone 'UTC', 'YYYY-MM'), 'month_to_date_usd', t.month_to_date_usd,
    'by_day', (select jsonb_agg(jsonb_build_object('day', d.day, 'usd', round(coalesce(p.usd, 0), 6), 'runs', coalesce(p.runs, 0)) order by d.day)
                 from (select g::date as day from generate_series(v_from::timestamp, v_today::timestamp, interval '1 day') g) d
                 left join per_day p on p.day = d.day),
    'caps', jsonb_build_object('daily_usd', v_daily, 'monthly_usd', v_monthly))
    from t
    into v_spend;

  -- ── awaiting review now (not bound to the period): the count and the oldest six ──
  select jsonb_build_object(
    'now', (select count(*) from public.quote_requests q
             where q.tenant_id = v_tenant and q.status = 'awaiting_review' and q.archived_at is null),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('id', w.id, 'subject', w.subject, 'received_at', w.created_at, 'ready_at', w.ready_at,
                                          'mode', w.mode, 'flagged', w.injection_flag) order by w.created_at, w.id)
        from (select q.id, left(q.subject, 160) as subject, q.created_at, q.injection_flag, k.mode,
                     (select min(a.created_at) from public.audit_log a
                       where a.request_id = q.id and a.tenant_id = v_tenant and a.event in ('quote', 'escalate') and a.event = 'quote') as ready_at
                from public.quote_requests q
                left join public.quotes k on k.request_id = q.id and k.tenant_id = v_tenant
               where q.tenant_id = v_tenant and q.status = 'awaiting_review' and q.archived_at is null
               order by q.created_at, q.id
               limit 6) w), '[]'::jsonb))
    into v_wait;

  return jsonb_build_object(
    'period', jsonb_build_object('days', p_days, 'tz', 'UTC', 'from', v_from, 'to', v_today, 'as_of', v_now,
                                 'previous_from', v_pstart, 'previous_to', v_pend),
    'coverage', jsonb_build_object(
      'first_request_at', (select min(q.created_at) from public.quote_requests q where q.tenant_id = v_tenant),
      'first_spend_at',   (select min(a.created_at) from public.audit_log a where a.tenant_id = v_tenant and a.est_cost_usd is not null)),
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

revoke all on function public.overview_kpis(int) from public, anon, service_role;
grant execute on function public.overview_kpis(int) to authenticated;
