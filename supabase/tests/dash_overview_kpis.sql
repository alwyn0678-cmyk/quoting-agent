-- Dashboard Stage 3 (migration 0043): overview_kpis — the Overview home's one read path — and its internal body
-- overview_kpis_at(tenant, days, now), which the proof also calls with a fixed "now" to pin the time-zone cases.
-- Proves:
--   * only aggregates come back: every key at any depth is from the allowlist, no money / address-field / message key,
--     and none of the fixture's sender addresses, bodies or quote totals appears as a value (the awaiting list carries an
--     id, a subject, two timestamps, a mode and the flag — nothing else);
--   * the figures are right against a hand-built fixture, for the 7-day period: requests received (total, previous,
--     per day with quoted / escalated / other), the outcome split (quoted = awaiting review + sending + sent, escalated,
--     run error, in progress), the median time to quote (received → the first `quote` usage row) and to approval (that
--     row → the first reviewer transition into `sending`; a system transition is not an approval), the escalation
--     reasons, injections flagged, quotes by mode, awaiting review now (archived left out; not period-bound; oldest
--     READY first, and the oldest ready time over every waiting request), AI spend per day / in total / in the previous
--     period / this month, the stored caps, and coverage (the first request and the first spend row);
--   * the previous period is like for like: the same elapsed span, ending N days before now (a request after that point
--     but before the period's first midnight counts in neither), and its requests count only what had happened by its
--     end — a draft ready after it (the twin of a request still waiting now) is neither quoted nor timed; a request
--     escalated in it and quoted after it counts as escalated;
--   * bad data never breaks the read: a negative or NaN cost row is left out of the spend and the coverage, a draft
--     "ready" before its request was received is left out of the median;
--   * the company's time zone sets the days (company_settings.time_zone): 23:30 UTC in winter is the next day in
--     Europe/Amsterdam; the spring-forward and fall-back days of 2026 bucket by local midnight; the period's first local
--     midnight bounds it; the month to date is the local month; period.tz names the zone;
--   * the 30- and 90-day periods: their day series have 30 and 90 days, the first being today − 29 / today − 89;
--   * tenant scope and roles: a viewer reads the same as a reviewer; another tenant's member reads their own figures
--     only (none of this tenant's rows, ids or subjects; their own coverage); a user with no company (QA403), no session
--     (QA401) and anon (no EXECUTE) are refused; any period other than 7, 30 or 90 days is refused (22023);
--   * overview_kpis: SECURITY DEFINER, STABLE, pinned search_path, authenticated-only; overview_kpis_at: no API role;
--     the indexes 0043 adds exist;
--   * every guard has teeth: each is mutated away in turn (the function rebuilt from its own definition without it) and
--     the check above it must then fail — 14 runs.
-- Failures are collected and raised together. Rolls back.
begin;

create temp table ov_failures (msg text) on commit drop;
create temp table ov_out (k text primary key, v jsonb) on commit drop;
create temp table mut_orig (fn regprocedure primary key, def text) on commit drop;
create temp table mut_runs (guard text primary key, caught boolean) on commit drop;
grant insert, select, update, delete on ov_failures, ov_out, mut_runs to authenticated, anon, service_role;

-- A UTC instant `p_days_ago` days before today (UTC) at `p_time` (the fixture is laid on whole UTC days, so it holds at
-- any hour; tenants A and B keep the default time zone, UTC).
create function pg_temp.at(p_days_ago int, p_time text) returns timestamptz language sql stable as $f$
  select (((now() at time zone 'UTC')::date - p_days_ago)::text || ' ' || p_time)::timestamp at time zone 'UTC'
$f$;
create function pg_temp.day(p_days_ago int) returns text language sql stable as $f$
  select ((now() at time zone 'UTC')::date - p_days_ago)::text
$f$;

insert into public.tenants (id, name) values
  ('0e430000-0000-4000-8000-0000000000a1', 'Overview Tenant'),
  ('0e430000-0000-4000-8000-0000000000b1', 'Overview Other Tenant'),
  ('0e430000-0000-4000-8000-0000000000d1', 'Overview Amsterdam Tenant');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000', '1e430000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'ov-reviewer@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000', '1e430000-0000-4000-8000-0000000000a2', 'authenticated', 'authenticated', 'ov-viewer@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000', '1e430000-0000-4000-8000-0000000000b1', 'authenticated', 'authenticated', 'ov-other@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000', '1e430000-0000-4000-8000-0000000000c1', 'authenticated', 'authenticated', 'ov-nobody@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000', '1e430000-0000-4000-8000-0000000000d1', 'authenticated', 'authenticated', 'ov-amsterdam@test.local', now(), now());
insert into public.profiles (user_id, tenant_id, role) values
  ('1e430000-0000-4000-8000-0000000000a1', '0e430000-0000-4000-8000-0000000000a1', 'reviewer'),
  ('1e430000-0000-4000-8000-0000000000a2', '0e430000-0000-4000-8000-0000000000a1', 'viewer'),
  ('1e430000-0000-4000-8000-0000000000b1', '0e430000-0000-4000-8000-0000000000b1', 'reviewer'),
  ('1e430000-0000-4000-8000-0000000000d1', '0e430000-0000-4000-8000-0000000000d1', 'viewer');
-- tenant A stores its spend caps (and the default time zone, UTC); tenant B has no settings row; tenant D is in Amsterdam
insert into public.company_settings (tenant_id, llm_caps) values
  ('0e430000-0000-4000-8000-0000000000a1', '{"per_call_usd": 0.5, "daily_usd": 2.5, "monthly_usd": 40}');
insert into public.company_settings (tenant_id, time_zone) values ('0e430000-0000-4000-8000-0000000000d1', 'Europe/Amsterdam');

-- ── the fixture (tenant A) ──
-- current 7-day period (today − 6 … now): R1–R10; previous period (today − 13 … today − 7 at this hour): P1–P5;
-- G1 sits after the previous period's end and before the current period's first midnight (counts in neither);
-- O1 is 20 days back (in the 30- and 90-day periods only). Every sender address, body and quote total is a canary.
-- P4 is the twin of a request still waiting now: received in the previous period, its draft ready only after that period
-- ended. P5 was escalated in the previous period and re-run, then quoted after it.
insert into public.quote_requests (id, tenant_id, source, from_email, subject, body, status, escalation_reason, injection_flag, archived_at, created_at) values
  ('0c430000-0000-4000-8000-0000000000a1', '0e430000-0000-4000-8000-0000000000a1', 'sample', 'canary-r1@example.com', 'R1 FCL Shanghai', 'canary body 1', 'awaiting_review', null, false, null, pg_temp.at(5, '12:00')),
  ('0c430000-0000-4000-8000-0000000000a2', '0e430000-0000-4000-8000-0000000000a1', 'sample', 'canary-r2@example.com', 'R2 air Amsterdam', 'canary body 2', 'awaiting_review', null, false, null, pg_temp.at(4, '12:00')),
  ('0c430000-0000-4000-8000-0000000000a3', '0e430000-0000-4000-8000-0000000000a1', 'sample', 'canary-r3@example.com', 'R3 groupage Venlo', 'canary body 3', 'awaiting_review', null, true, null, pg_temp.at(4, '13:00')),
  ('0c430000-0000-4000-8000-0000000000a4', '0e430000-0000-4000-8000-0000000000a1', 'sample', 'canary-r4@example.com', 'R4 paint', 'canary body 4', 'escalated', 'out_of_scope_cargo', false, null, pg_temp.at(3, '12:00')),
  ('0c430000-0000-4000-8000-0000000000a5', '0e430000-0000-4000-8000-0000000000a1', 'sample', 'canary-r5@example.com', 'R5 batteries', 'canary body 5', 'escalated', 'out_of_scope_cargo', false, null, pg_temp.at(3, '12:30')),
  ('0c430000-0000-4000-8000-0000000000a6', '0e430000-0000-4000-8000-0000000000a1', 'sample', 'canary-r6@example.com', 'R6 unclear', 'canary body 6', 'escalated', 'low_confidence', true, null, pg_temp.at(2, '12:00')),
  ('0c430000-0000-4000-8000-0000000000a7', '0e430000-0000-4000-8000-0000000000a1', 'sample', 'canary-r7@example.com', 'R7 errored', 'canary body 7', 'error', null, false, null, pg_temp.at(1, '12:00')),
  ('0c430000-0000-4000-8000-0000000000a8', '0e430000-0000-4000-8000-0000000000a1', 'sample', 'canary-r8@example.com', 'R8 just in', 'canary body 8', 'received', null, false, null, now()),
  ('0c430000-0000-4000-8000-0000000000a9', '0e430000-0000-4000-8000-0000000000a1', 'sample', 'canary-r9@example.com', 'R9 archived', 'canary body 9', 'awaiting_review', null, false, now(), pg_temp.at(2, '12:00')),
  ('0c430000-0000-4000-8000-0000000000aa', '0e430000-0000-4000-8000-0000000000a1', 'sample', 'canary-r10@example.com', 'R10 re-run', 'canary body 10', 'awaiting_review', null, false, null, pg_temp.at(1, '12:00')),
  ('0c430000-0000-4000-8000-0000000000b1', '0e430000-0000-4000-8000-0000000000a1', 'sample', 'canary-p1@example.com', 'P1 last week', 'canary body p1', 'awaiting_review', null, false, null, pg_temp.at(9, '12:00')),
  ('0c430000-0000-4000-8000-0000000000b2', '0e430000-0000-4000-8000-0000000000a1', 'sample', 'canary-p2@example.com', 'P2 oldest waiting', 'canary body p2', 'awaiting_review', null, false, null, pg_temp.at(10, '12:00')),
  ('0c430000-0000-4000-8000-0000000000b3', '0e430000-0000-4000-8000-0000000000a1', 'sample', 'canary-p3@example.com', 'P3 missing field', 'canary body p3', 'escalated', 'missing_required_field', true, null, pg_temp.at(11, '12:00')),
  ('0c430000-0000-4000-8000-0000000000b4', '0e430000-0000-4000-8000-0000000000a1', 'sample', 'canary-p4@example.com', 'P4 ready late', 'canary body p4', 'awaiting_review', null, false, null, pg_temp.at(8, '12:00')),
  ('0c430000-0000-4000-8000-0000000000b5', '0e430000-0000-4000-8000-0000000000a1', 'sample', 'canary-p5@example.com', 'P5 re-run late', 'canary body p5', 'awaiting_review', null, false, null, pg_temp.at(9, '13:00')),
  ('0c430000-0000-4000-8000-0000000000c1', '0e430000-0000-4000-8000-0000000000a1', 'sample', 'canary-g1@example.com', 'G1 between periods', 'canary body g1', 'received', null, false, null, pg_temp.at(7, '23:59:59')),
  ('0c430000-0000-4000-8000-0000000000d1', '0e430000-0000-4000-8000-0000000000a1', 'sample', 'canary-o1@example.com', 'O1 three weeks back', 'canary body o1', 'escalated', 'ambiguous_request', false, null, pg_temp.at(20, '12:00'));
-- tenant B: one quoted (its spend is a canary amount), one escalated, one whose draft is recorded "ready" before the
-- request was received (bad data: left out of the median)
insert into public.quote_requests (id, tenant_id, source, from_email, subject, body, status, escalation_reason, injection_flag, created_at) values
  ('0c430000-0000-4000-8000-0000000000e1', '0e430000-0000-4000-8000-0000000000b1', 'sample', 'canary-b1@example.com', 'B1 other tenant', 'canary body b1', 'awaiting_review', null, true, pg_temp.at(2, '12:00')),
  ('0c430000-0000-4000-8000-0000000000e2', '0e430000-0000-4000-8000-0000000000b1', 'sample', 'canary-b2@example.com', 'B2 other tenant', 'canary body b2', 'escalated', 'rate_expired', false, pg_temp.at(3, '12:00')),
  ('0c430000-0000-4000-8000-0000000000e3', '0e430000-0000-4000-8000-0000000000b1', 'sample', 'canary-b3@example.com', 'B3 clock skew', 'canary body b3', 'awaiting_review', null, false, pg_temp.at(2, '13:00'));

-- the quotes (v2: mode, a canary total) — before any approval freezes them
insert into public.quotes (request_id, tenant_id, quote_version, mode, currency, total_minor, option_count, validity_through, breakdown_snapshot)
select id, tenant_id, 2, mode, 'EUR', 777001, 1, current_date + 14, '{}'::jsonb
  from (values
    ('0c430000-0000-4000-8000-0000000000a1'::uuid, '0e430000-0000-4000-8000-0000000000a1'::uuid, 'FCL'),
    ('0c430000-0000-4000-8000-0000000000a2', '0e430000-0000-4000-8000-0000000000a1', 'AIR'),
    ('0c430000-0000-4000-8000-0000000000a3', '0e430000-0000-4000-8000-0000000000a1', 'LTL'),
    ('0c430000-0000-4000-8000-0000000000a9', '0e430000-0000-4000-8000-0000000000a1', 'FCL'),
    ('0c430000-0000-4000-8000-0000000000aa', '0e430000-0000-4000-8000-0000000000a1', 'FCL'),
    ('0c430000-0000-4000-8000-0000000000b1', '0e430000-0000-4000-8000-0000000000a1', 'FCL'),
    ('0c430000-0000-4000-8000-0000000000b2', '0e430000-0000-4000-8000-0000000000a1', 'LCL'),
    ('0c430000-0000-4000-8000-0000000000b4', '0e430000-0000-4000-8000-0000000000a1', 'AIR'),
    ('0c430000-0000-4000-8000-0000000000b5', '0e430000-0000-4000-8000-0000000000a1', 'FCL'),
    ('0c430000-0000-4000-8000-0000000000e1', '0e430000-0000-4000-8000-0000000000b1', 'FCL'),
    ('0c430000-0000-4000-8000-0000000000e3', '0e430000-0000-4000-8000-0000000000b1', 'LCL')) x(id, tenant_id, mode);

-- R1 and P1 were sent, R2 is sending (the state machine's own settings; its trigger writes SYSTEM transitions at now(),
-- which are not approvals)
select set_config('quoteagent.allow_sending', 'on', true);
update public.quote_requests set status = 'sending' where id in ('0c430000-0000-4000-8000-0000000000a1', '0c430000-0000-4000-8000-0000000000a2', '0c430000-0000-4000-8000-0000000000b1');
select set_config('quoteagent.allow_sending', 'off', true);
select set_config('quoteagent.allow_sent', 'on', true);
update public.quote_requests set status = 'sent' where id in ('0c430000-0000-4000-8000-0000000000a1', '0c430000-0000-4000-8000-0000000000b1');
select set_config('quoteagent.allow_sent', 'off', true);

-- the recorded facts: usage rows (draft ready = the first 'quote' row; spend = est_cost_usd), reviewer approvals
insert into public.audit_log (tenant_id, request_id, event, model, est_cost_usd, actor_type, actor_id, detail, created_at)
select '0e430000-0000-4000-8000-0000000000a1', rid, ev, case when ev in ('quote', 'escalate') then 'm-x (extract), m-y (draft)' end, cost,
       case when actor is null then 'system' else 'user' end, actor,
       case when ev = 'transition' then jsonb_build_object('from', 'awaiting_review', 'to', 'sending', 'reason', null) end, ts
  from (values
    ('0c430000-0000-4000-8000-0000000000a1'::uuid, 'quote', 0.010000, null::uuid, pg_temp.at(5, '12:10')),
    ('0c430000-0000-4000-8000-0000000000a1', 'transition', null, '1e430000-0000-4000-8000-0000000000a1', pg_temp.at(5, '12:40')),
    ('0c430000-0000-4000-8000-0000000000a2', 'quote', 0.020000, null, pg_temp.at(4, '12:20')),
    ('0c430000-0000-4000-8000-0000000000a2', 'transition', null, '1e430000-0000-4000-8000-0000000000a1', pg_temp.at(4, '13:20')),
    ('0c430000-0000-4000-8000-0000000000a3', 'quote', 0.030000, null, pg_temp.at(4, '13:30')),
    ('0c430000-0000-4000-8000-0000000000a4', 'escalate', 0.006000, null, pg_temp.at(3, '12:05')),
    ('0c430000-0000-4000-8000-0000000000a5', 'escalate', 0.007000, null, pg_temp.at(3, '12:35')),
    ('0c430000-0000-4000-8000-0000000000a6', 'escalate', 0.008000, null, pg_temp.at(2, '12:05')),
    ('0c430000-0000-4000-8000-0000000000a9', 'quote', 0.040000, null, pg_temp.at(2, '12:40')),
    -- R10: escalated, re-run, quoted — its draft is ready at the 'quote' row; a SYSTEM move into sending is no approval
    ('0c430000-0000-4000-8000-0000000000aa', 'escalate', 0.005000, null, pg_temp.at(1, '12:05')),
    ('0c430000-0000-4000-8000-0000000000aa', 'quote', 0.050000, null, pg_temp.at(1, '13:05')),
    ('0c430000-0000-4000-8000-0000000000aa', 'transition', null, null, pg_temp.at(1, '13:30')),
    ('0c430000-0000-4000-8000-0000000000b1', 'quote', 0.100000, null, pg_temp.at(9, '12:05')),
    ('0c430000-0000-4000-8000-0000000000b1', 'transition', null, '1e430000-0000-4000-8000-0000000000a1', pg_temp.at(9, '12:15')),
    ('0c430000-0000-4000-8000-0000000000b2', 'quote', 0.200000, null, pg_temp.at(10, '12:15')),
    ('0c430000-0000-4000-8000-0000000000b3', 'escalate', 0.300000, null, pg_temp.at(11, '12:05')),
    -- P4: ready only after the previous period ended; P5: escalated in it, re-run and quoted after it
    ('0c430000-0000-4000-8000-0000000000b4', 'quote', null, null, pg_temp.at(6, '09:00')),
    ('0c430000-0000-4000-8000-0000000000b5', 'escalate', null, null, pg_temp.at(9, '13:05')),
    ('0c430000-0000-4000-8000-0000000000b5', 'quote', null, null, pg_temp.at(5, '10:00')),
    ('0c430000-0000-4000-8000-0000000000d1', 'escalate', 0.400000, null, pg_temp.at(20, '12:05'))) x(rid, ev, cost, actor, ts);
insert into public.audit_log (tenant_id, request_id, event, model, est_cost_usd, actor_type, created_at) values
  ('0e430000-0000-4000-8000-0000000000b1', '0c430000-0000-4000-8000-0000000000e1', 'quote', 'm-x (extract), m-y (draft)', 9.990000, 'system', pg_temp.at(2, '12:10')),
  ('0e430000-0000-4000-8000-0000000000b1', '0c430000-0000-4000-8000-0000000000e2', 'escalate', 'm-x (extract)', 7.770000, 'system', pg_temp.at(3, '12:10')),
  -- B3's draft "ready" half an hour before it was received; a negative and a NaN cost row (bad data, left out)
  ('0e430000-0000-4000-8000-0000000000b1', '0c430000-0000-4000-8000-0000000000e3', 'quote', 'm-x (extract), m-y (draft)', null, 'system', pg_temp.at(2, '12:30')),
  ('0e430000-0000-4000-8000-0000000000b1', null, 'quote', 'm-x (extract)', -5.000000, 'system', pg_temp.at(5, '12:00')),
  ('0e430000-0000-4000-8000-0000000000b1', null, 'quote', 'm-x (extract)', 'NaN'::numeric, 'system', pg_temp.at(5, '12:01'));

-- tenant D (Europe/Amsterdam): requests around 2026's spring-forward (29 Mar) and fall-back (25 Oct) days, and two spend
-- rows either side of local midnight on 1 April
insert into public.quote_requests (id, tenant_id, source, subject, status, created_at)
select gen_random_uuid(), '0e430000-0000-4000-8000-0000000000d1', 'sample', 'D ' || ts, 'received', ts::timestamptz
  from unnest(array['2026-03-23 23:30Z', '2026-03-28 22:30Z', '2026-03-28 23:30Z', '2026-03-29 00:30Z', '2026-03-29 01:30Z', '2026-03-29 21:30Z', '2026-03-29 22:30Z',
                    '2026-10-19 21:30Z', '2026-10-19 22:30Z', '2026-10-24 22:30Z', '2026-10-25 00:30Z', '2026-10-25 01:30Z', '2026-10-25 22:30Z', '2026-10-25 23:30Z']) ts;
insert into public.audit_log (tenant_id, event, model, est_cost_usd, actor_type, created_at) values
  ('0e430000-0000-4000-8000-0000000000d1', 'quote', 'm-x (extract)', 0.250000, 'system', '2026-03-31 21:45Z'),
  ('0e430000-0000-4000-8000-0000000000d1', 'quote', 'm-x (extract)', 0.125000, 'system', '2026-03-31 22:15Z');

-- ── the checks, as functions (the mutation section re-runs them against each mutant) ──
-- An expected refusal: null when `p_sql` raises `p_state`, else what happened.
create function pg_temp.refused(p_sql text, p_state text) returns text language plpgsql as $f$
begin
  execute p_sql;
  return format('%s was not refused (expected %s)', p_sql, p_state);
exception when others then
  if sqlstate = p_state then return null; end if;
  return format('%s raised %s %s (expected %s)', p_sql, sqlstate, sqlerrm, p_state);
end $f$;

-- Only aggregates: keys from the allowlist, no forbidden key at any depth, no canary value.
create function pg_temp.aggregates_only(v jsonb) returns text language plpgsql as $f$
declare
  v_keys text[];
  v_vals text[];
  v_forbidden text[] := array['from_email', 'email', 'body', 'total_minor', 'all_in_total', 'amount', 'currency', 'buy', 'sell', 'price',
                              'margin', 'breakdown_snapshot', 'extraction', 'outcome_detail', 'detail', 'model', 'actor_email', 'actor_id',
                              'input_tokens', 'output_tokens', 'tenant_id'];
  v_allowed text[] := array[
    'period', 'days', 'tz', 'from', 'to', 'as_of', 'previous_from', 'previous_to',
    'coverage', 'first_request_at', 'first_spend_at',
    'requests', 'total', 'previous', 'by_day', 'day', 'received', 'quoted', 'escalated', 'other',
    'outcomes', 'awaiting_review', 'sending', 'sent', 'error', 'in_progress', 'previous_quoted', 'previous_escalated',
    'awaiting', 'now', 'oldest_ready_at', 'items', 'id', 'subject', 'received_at', 'ready_at', 'mode', 'flagged',
    'time_to_quote', 'time_to_approval', 'median_seconds', 'n', 'previous_median_seconds', 'previous_n',
    'escalation_reasons', 'reason', 'injections',
    'spend', 'total_usd', 'runs', 'previous_usd', 'previous_runs', 'month', 'month_to_date_usd', 'usd', 'caps', 'daily_usd', 'monthly_usd',
    'modes'];
begin
  select array_agg(distinct k) into v_keys
    from jsonb_path_query(v, 'strict $.**') j, lateral jsonb_object_keys(case when jsonb_typeof(j) = 'object' then j else '{}'::jsonb end) k;
  select array_agg(distinct j #>> '{}') into v_vals
    from jsonb_path_query(v, 'strict $.**') j where jsonb_typeof(j) in ('string', 'number');
  if v_keys && v_forbidden then
    return format('the output names a forbidden key: %s', array(select unnest(v_keys) intersect select unnest(v_forbidden)));
  end if;
  if not (v_keys <@ v_allowed) then
    return format('the output has keys outside its allowlist: %s', array(select unnest(v_keys) except select unnest(v_allowed)));
  end if;
  if exists (select 1 from unnest(v_vals) x where x ~ '@|canary|777001') then
    return format('the output carries a sender address, a body or a quote total: %s', array(select x from unnest(v_vals) x where x ~ '@|canary|777001'));
  end if;
  return null;
end $f$;

-- The 7-day figures for tenant A, against the fixture (each part named, so a failure says which).
create function pg_temp.figures_a7(v jsonb) returns text language plpgsql as $f$
declare
  v_bad text[] := '{}';
  v_days jsonb;
  v_spend_days jsonb;
  v_mtd numeric;
begin
  select jsonb_agg(jsonb_build_object('day', pg_temp.day(o), 'received', r, 'quoted', q, 'escalated', e, 'other', x) order by o desc) into v_days
    from (values (6, 0, 0, 0, 0), (5, 1, 1, 0, 0), (4, 2, 2, 0, 0), (3, 2, 0, 2, 0), (2, 2, 1, 1, 0), (1, 2, 1, 0, 1), (0, 1, 0, 0, 1)) t(o, r, q, e, x);
  select jsonb_agg(jsonb_build_object('day', pg_temp.day(o), 'usd', u, 'runs', n) order by o desc) into v_spend_days
    from (values (6, 0, 0), (5, 0.01, 1), (4, 0.05, 2), (3, 0.013, 2), (2, 0.048, 2), (1, 0.055, 2), (0, 0, 0)) t(o, u, n);
  -- this calendar month (UTC), counted the slow way from the fixture rows themselves
  select coalesce(sum(est_cost_usd), 0) into v_mtd from public.audit_log
   where tenant_id = '0e430000-0000-4000-8000-0000000000a1' and est_cost_usd is not null
     and created_at >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';

  if (v -> 'period') - 'as_of' - 'previous_from' - 'previous_to' is distinct from
     jsonb_build_object('days', 7, 'tz', 'UTC', 'from', pg_temp.day(6), 'to', pg_temp.day(0)) then
    v_bad := v_bad || format('period %s', v -> 'period');
  end if;
  if (v -> 'period' ->> 'previous_from')::timestamptz is distinct from pg_temp.at(13, '00:00')
     or (v -> 'period' ->> 'previous_to')::timestamptz is distinct from now() - interval '7 days'
     or (v -> 'period' ->> 'as_of')::timestamptz is distinct from now() then
    v_bad := v_bad || format('the previous period (like for like) %s', v -> 'period');
  end if;
  if v -> 'requests' is distinct from jsonb_build_object('total', 10, 'previous', 5, 'by_day', v_days) then
    v_bad := v_bad || format('requests %s', v -> 'requests');
  end if;
  -- the previous period counts what had happened by its end: P1 and P2 quoted, P3 and P5 escalated, P4 neither yet
  if v -> 'outcomes' is distinct from '{"quoted":5,"awaiting_review":3,"sending":1,"sent":1,"escalated":3,"error":1,"in_progress":1,"previous_quoted":2,"previous_escalated":2}'::jsonb then
    v_bad := v_bad || format('outcomes %s', v -> 'outcomes');
  end if;
  if v -> 'time_to_quote' is distinct from '{"median_seconds":1800,"n":5,"previous_median_seconds":600,"previous_n":2}'::jsonb then
    v_bad := v_bad || format('time to quote %s (P4 and P5 were ready only after the previous period)', v -> 'time_to_quote');
  end if;
  if v -> 'time_to_approval' is distinct from '{"median_seconds":2700,"n":2,"previous_median_seconds":600,"previous_n":1}'::jsonb then
    v_bad := v_bad || format('time to approval %s', v -> 'time_to_approval');
  end if;
  if v -> 'escalation_reasons' is distinct from '[{"reason":"out_of_scope_cargo","n":2},{"reason":"low_confidence","n":1}]'::jsonb then
    v_bad := v_bad || format('escalation reasons %s', v -> 'escalation_reasons');
  end if;
  if v -> 'injections' is distinct from '{"flagged":2,"previous":1}'::jsonb then
    v_bad := v_bad || format('injections %s', v -> 'injections');
  end if;
  if v -> 'modes' is distinct from '[{"mode":"FCL","n":3},{"mode":"AIR","n":1},{"mode":"LTL","n":1}]'::jsonb then
    v_bad := v_bad || format('modes %s', v -> 'modes');
  end if;
  -- awaiting: oldest READY first (P5 was received before P4 but its draft was ready later); the oldest ready time is
  -- over every waiting request
  if v -> 'awaiting' is distinct from jsonb_build_object('now', 5, 'oldest_ready_at', pg_temp.at(10, '12:15'), 'items', jsonb_build_array(
       jsonb_build_object('id', '0c430000-0000-4000-8000-0000000000b2', 'subject', 'P2 oldest waiting', 'received_at', pg_temp.at(10, '12:00'), 'ready_at', pg_temp.at(10, '12:15'), 'mode', 'LCL', 'flagged', false),
       jsonb_build_object('id', '0c430000-0000-4000-8000-0000000000b4', 'subject', 'P4 ready late', 'received_at', pg_temp.at(8, '12:00'), 'ready_at', pg_temp.at(6, '09:00'), 'mode', 'AIR', 'flagged', false),
       jsonb_build_object('id', '0c430000-0000-4000-8000-0000000000b5', 'subject', 'P5 re-run late', 'received_at', pg_temp.at(9, '13:00'), 'ready_at', pg_temp.at(5, '10:00'), 'mode', 'FCL', 'flagged', false),
       jsonb_build_object('id', '0c430000-0000-4000-8000-0000000000a3', 'subject', 'R3 groupage Venlo', 'received_at', pg_temp.at(4, '13:00'), 'ready_at', pg_temp.at(4, '13:30'), 'mode', 'LTL', 'flagged', true),
       jsonb_build_object('id', '0c430000-0000-4000-8000-0000000000aa', 'subject', 'R10 re-run', 'received_at', pg_temp.at(1, '12:00'), 'ready_at', pg_temp.at(1, '13:05'), 'mode', 'FCL', 'flagged', false))) then
    v_bad := v_bad || format('awaiting %s', v -> 'awaiting');
  end if;
  if (v -> 'spend') - 'month' is distinct from jsonb_build_object('total_usd', 0.176, 'runs', 9, 'previous_usd', 0.6, 'previous_runs', 3,
       'month_to_date_usd', v_mtd, 'by_day', v_spend_days, 'caps', jsonb_build_object('daily_usd', 2.5, 'monthly_usd', 40))
     or v -> 'spend' ->> 'month' is distinct from to_char(now() at time zone 'UTC', 'YYYY-MM') then
    v_bad := v_bad || format('spend %s (month to date expected %s)', v -> 'spend', v_mtd);
  end if;
  if v -> 'coverage' is distinct from jsonb_build_object('first_request_at', pg_temp.at(20, '12:00'), 'first_spend_at', pg_temp.at(20, '12:05')) then
    v_bad := v_bad || format('coverage %s', v -> 'coverage');
  end if;
  if cardinality(v_bad) = 0 then return null; end if;
  return array_to_string(v_bad, E'\n    ');
end $f$;

-- The 7-day figures for tenant B: its own requests, the bad data left out, its own coverage.
create function pg_temp.figures_b7(v jsonb) returns text language plpgsql as $f$
declare v_bad text[] := '{}';
begin
  if (v -> 'requests' ->> 'total')::int <> 3 or (v -> 'awaiting' ->> 'now')::int <> 2 or (v -> 'injections' ->> 'flagged')::int <> 1
     or v -> 'escalation_reasons' is distinct from '[{"reason":"rate_expired","n":1}]'::jsonb then
    v_bad := v_bad || format('requests %s, awaiting %s, injections %s, reasons %s', v -> 'requests' ->> 'total', v -> 'awaiting' ->> 'now', v -> 'injections', v -> 'escalation_reasons');
  end if;
  -- the negative and the NaN cost rows are left out of the spend
  if (v -> 'spend' ->> 'total_usd')::numeric is distinct from 17.76 or (v -> 'spend' ->> 'runs')::int <> 2
     or v -> 'spend' -> 'caps' is distinct from '{"daily_usd":null,"monthly_usd":null}'::jsonb then
    v_bad := v_bad || format('spend %s', (v -> 'spend') - 'by_day');
  end if;
  -- B3's draft "ready" before its request was received is left out of the median
  if v -> 'time_to_quote' is distinct from '{"median_seconds":600,"n":1,"previous_median_seconds":null,"previous_n":0}'::jsonb then
    v_bad := v_bad || format('time to quote %s', v -> 'time_to_quote');
  end if;
  -- its own first request and first valid spend row (not tenant A's, not its own bad rows)
  if v -> 'coverage' is distinct from jsonb_build_object('first_request_at', pg_temp.at(3, '12:00'), 'first_spend_at', pg_temp.at(3, '12:10')) then
    v_bad := v_bad || format('coverage %s', v -> 'coverage');
  end if;
  if exists (select 1 from jsonb_path_query(v, 'strict $.**') j where jsonb_typeof(j) = 'string' and (j #>> '{}') ~ '^(R|P|G|O)[0-9]+ |^0c430000-0000-4000-8000-0000000000[a-d]') then
    v_bad := v_bad || 'it names one of tenant A''s requests'::text;
  end if;
  if cardinality(v_bad) = 0 then return null; end if;
  return array_to_string(v_bad, E'\n    ');
end $f$;

-- Tenant D (Europe/Amsterdam) at fixed instants: local-midnight buckets on both 2026 DST days, the period's first local
-- midnight, the local month.
create function pg_temp.figures_tz() returns text language plpgsql as $f$
declare
  v_bad text[] := '{}';
  spring jsonb := public.overview_kpis_at('0e430000-0000-4000-8000-0000000000d1', 7, '2026-03-30 12:00Z');
  autumn jsonb := public.overview_kpis_at('0e430000-0000-4000-8000-0000000000d1', 7, '2026-10-26 12:00Z');
  april  jsonb := public.overview_kpis_at('0e430000-0000-4000-8000-0000000000d1', 7, '2026-03-31 22:30Z');
begin
  -- spring forward (29 Mar, 23 hours): 23:30 UTC on the 23rd and the 28th are the 24th and the 29th in Amsterdam; 21:30 UTC
  -- on the 29th is still the 29th (CEST), 22:30 UTC the 30th
  if spring -> 'period' ->> 'tz' is distinct from 'Europe/Amsterdam' or spring -> 'period' ->> 'from' <> '2026-03-24' or spring -> 'period' ->> 'to' <> '2026-03-30'
     or (spring -> 'period' ->> 'previous_from')::timestamptz <> '2026-03-16 23:00Z' then
    v_bad := v_bad || format('spring period %s', spring -> 'period');
  end if;
  if (select jsonb_object_agg(d ->> 'day', (d ->> 'received')::int) from jsonb_array_elements(spring -> 'requests' -> 'by_day') d)
     is distinct from '{"2026-03-24":1,"2026-03-25":0,"2026-03-26":0,"2026-03-27":0,"2026-03-28":1,"2026-03-29":4,"2026-03-30":1}'::jsonb then
    v_bad := v_bad || format('spring days %s', spring -> 'requests' -> 'by_day');
  end if;
  -- fall back (25 Oct, 25 hours): 22:30 UTC on the 24th and 23:30 UTC on the 25th open local days; 22:30 UTC on the 19th is
  -- the period's first local hour (its first midnight is 22:00 UTC), 21:30 UTC is before it
  if (select jsonb_object_agg(d ->> 'day', (d ->> 'received')::int) from jsonb_array_elements(autumn -> 'requests' -> 'by_day') d)
     is distinct from '{"2026-10-20":1,"2026-10-21":0,"2026-10-22":0,"2026-10-23":0,"2026-10-24":0,"2026-10-25":4,"2026-10-26":1}'::jsonb
     or (autumn -> 'requests' ->> 'total')::int <> 6 then
    v_bad := v_bad || format('autumn days %s', autumn -> 'requests');
  end if;
  -- 22:30 UTC on 31 March is 00:30 on 1 April in Amsterdam: April's month to date holds only the row after local midnight
  if april -> 'spend' ->> 'month' is distinct from '2026-04' or (april -> 'spend' ->> 'month_to_date_usd')::numeric is distinct from 0.125 then
    v_bad := v_bad || format('local month %s', (april -> 'spend') - 'by_day');
  end if;
  if cardinality(v_bad) = 0 then return null; end if;
  return array_to_string(v_bad, E'\n    ');
end $f$;

-- ── 1. the reviewer and the viewer of tenant A ──
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e430000-0000-4000-8000-0000000000a1"}', true);
insert into ov_out values ('a7', public.overview_kpis(7));
insert into ov_out values ('a30', public.overview_kpis(30));
insert into ov_out values ('a90', public.overview_kpis(90));
select set_config('request.jwt.claims', '{"sub":"1e430000-0000-4000-8000-0000000000a2"}', true);
insert into ov_out values ('viewer7', public.overview_kpis(7));
-- ── 2. tenant B's reviewer reads B; tenant D's viewer reads D in its own zone ──
select set_config('request.jwt.claims', '{"sub":"1e430000-0000-4000-8000-0000000000b1"}', true);
insert into ov_out values ('b7', public.overview_kpis(7));
select set_config('request.jwt.claims', '{"sub":"1e430000-0000-4000-8000-0000000000d1"}', true);
insert into ov_out values ('d7', public.overview_kpis(7));
-- ── 3. refusals: an invalid period, no company, no session ──
select set_config('request.jwt.claims', '{"sub":"1e430000-0000-4000-8000-0000000000a1"}', true);
insert into ov_failures select format('period %s: %s', p, pg_temp.refused(format('select public.overview_kpis(%s)', p), '22023'))
  from unnest(array['0', '1', '14', '31', '365', '-7', 'null']) p where pg_temp.refused(format('select public.overview_kpis(%s)', p), '22023') is not null;
select set_config('request.jwt.claims', '{"sub":"1e430000-0000-4000-8000-0000000000c1"}', true);
insert into ov_failures select 'a user with no company: ' || pg_temp.refused('select public.overview_kpis(7)', 'QA403') where pg_temp.refused('select public.overview_kpis(7)', 'QA403') is not null;
select set_config('request.jwt.claims', '', true);
insert into ov_failures select 'no session: ' || pg_temp.refused('select public.overview_kpis(7)', 'QA401') where pg_temp.refused('select public.overview_kpis(7)', 'QA401') is not null;
reset role;
-- ── 4. anon cannot execute it (the public anon key); nobody but its owner runs the internal body ──
set local role anon;
do $$
begin
  perform public.overview_kpis(7);
  insert into ov_failures values ('anon executed overview_kpis');
exception when insufficient_privilege then null;
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e430000-0000-4000-8000-0000000000a1"}', true);
do $$
begin
  perform public.overview_kpis_at('0e430000-0000-4000-8000-0000000000b1', 7, now());
  insert into ov_failures values ('a signed-in user ran overview_kpis_at for another tenant');
exception when insufficient_privilege then null;
end $$;
reset role;

-- ── 5. what came back ──
do $$
declare
  a7 jsonb := (select v from ov_out where k = 'a7');
  v_msg text;
  v_k text;
begin
  for v_k in select o.k from ov_out o loop
    v_msg := pg_temp.aggregates_only((select o.v from ov_out o where o.k = v_k));
    if v_msg is not null then insert into ov_failures values (v_k || ': ' || v_msg); end if;
  end loop;
  v_msg := pg_temp.figures_a7(a7);
  if v_msg is not null then insert into ov_failures values (E'tenant A, 7 days:\n    ' || v_msg); end if;
  v_msg := pg_temp.figures_b7((select v from ov_out where k = 'b7'));
  if v_msg is not null then insert into ov_failures values (E'tenant B, 7 days:\n    ' || v_msg); end if;
  v_msg := pg_temp.figures_tz();
  if v_msg is not null then insert into ov_failures values (E'tenant D, Europe/Amsterdam:\n    ' || v_msg); end if;
  if (select v from ov_out where k = 'd7') -> 'period' ->> 'tz' is distinct from 'Europe/Amsterdam'
     or (select v from ov_out where k = 'd7') -> 'period' ->> 'to' is distinct from (now() at time zone 'Europe/Amsterdam')::date::text then
    insert into ov_failures values (format('tenant D through the RPC: %s', (select v from ov_out where k = 'd7') -> 'period'));
  end if;
  if (select v from ov_out where k = 'viewer7') is distinct from a7 then
    insert into ov_failures values ('the viewer did not read the same overview as the reviewer');
  end if;
  -- the 30- and 90-day periods: every day present, the window's own totals (G1, O1, P4, P5 inside now)
  if jsonb_array_length((select v from ov_out where k = 'a30') -> 'requests' -> 'by_day') <> 30
     or (select v from ov_out where k = 'a30') -> 'requests' -> 'by_day' -> 0 ->> 'day' <> pg_temp.day(29)
     or ((select v from ov_out where k = 'a30') -> 'requests' ->> 'total')::int <> 17
     or ((select v from ov_out where k = 'a30') -> 'requests' ->> 'previous')::int <> 0 then
    insert into ov_failures values (format('30 days: %s days from %s, %s received, %s previous', jsonb_array_length((select v from ov_out where k = 'a30') -> 'requests' -> 'by_day'),
      (select v from ov_out where k = 'a30') -> 'requests' -> 'by_day' -> 0 ->> 'day', (select v from ov_out where k = 'a30') -> 'requests' ->> 'total', (select v from ov_out where k = 'a30') -> 'requests' ->> 'previous'));
  end if;
  if jsonb_array_length((select v from ov_out where k = 'a90') -> 'requests' -> 'by_day') <> 90
     or (select v from ov_out where k = 'a90') -> 'requests' -> 'by_day' -> 0 ->> 'day' <> pg_temp.day(89)
     or jsonb_array_length((select v from ov_out where k = 'a90') -> 'spend' -> 'by_day') <> 90
     or ((select v from ov_out where k = 'a90') -> 'spend' ->> 'total_usd')::numeric <> 1.176 then
    insert into ov_failures values (format('90 days: %s days from %s, spend %s', jsonb_array_length((select v from ov_out where k = 'a90') -> 'requests' -> 'by_day'),
      (select v from ov_out where k = 'a90') -> 'requests' -> 'by_day' -> 0 ->> 'day', (select v from ov_out where k = 'a90') -> 'spend' ->> 'total_usd'));
  end if;
end $$;

-- ── 6. the functions and the indexes ──
do $$
begin
  if has_function_privilege('anon', 'public.overview_kpis(int)', 'EXECUTE')
     or has_function_privilege('service_role', 'public.overview_kpis(int)', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.overview_kpis(int)', 'EXECUTE') then
    insert into ov_failures values ('overview_kpis EXECUTE is not authenticated-only');
  end if;
  if has_function_privilege('anon', 'public.overview_kpis_at(uuid, int, timestamptz)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.overview_kpis_at(uuid, int, timestamptz)', 'EXECUTE')
     or has_function_privilege('service_role', 'public.overview_kpis_at(uuid, int, timestamptz)', 'EXECUTE') then
    insert into ov_failures values ('overview_kpis_at has an API role (it takes any tenant: only the guarded wrapper may run it)');
  end if;
  if not exists (select 1 from pg_proc p where p.oid = 'public.overview_kpis(int)'::regprocedure
                  and p.prosecdef and p.provolatile = 's' and p.proconfig @> array['search_path=public']) then
    insert into ov_failures values ('overview_kpis is not SECURITY DEFINER, STABLE, with a pinned search_path');
  end if;
  insert into ov_failures select format('index %s is missing', i)
    from unnest(array['quote_requests_tenant_created', 'quote_requests_awaiting', 'audit_log_overview_facts', 'audit_log_overview_spend']) i
   where not exists (select 1 from pg_indexes x where x.schemaname = 'public' and x.indexname = i);
end $$;

-- ── 7. every guard has teeth: mutate it away, re-run its check, and the check must fail ──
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
-- Run a check as a tenant's member (A's reviewer or B's).
create function pg_temp.as_member(p_sub text, p_check text) returns boolean language plpgsql as $f$
declare v_caught boolean;
begin
  set local role authenticated;
  perform set_config('request.jwt.claims', format('{"sub":"%s"}', p_sub), true);
  execute p_check into v_caught;
  reset role;
  return v_caught;
end $f$;

-- M1 the session guard (QA401)
select pg_temp.mutate('public.overview_kpis(int)', 'if v_uid is null then', 'if false then');
set local role authenticated;
select set_config('request.jwt.claims', '', true);
insert into mut_runs select 'session', pg_temp.refused('select public.overview_kpis(7)', 'QA401') is not null;
reset role;
select pg_temp.restore('public.overview_kpis(int)');

-- M2 the company-role guard (QA403)
select pg_temp.mutate('public.overview_kpis(int)', 'if v_tenant is null or v_role is null then', 'if false then');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e430000-0000-4000-8000-0000000000c1"}', true);
insert into mut_runs select 'role', pg_temp.refused('select public.overview_kpis(7)', 'QA403') is not null;
reset role;
select pg_temp.restore('public.overview_kpis(int)');

-- M3 the period guard (7, 30 or 90 only)
select pg_temp.mutate('public.overview_kpis(int)', 'if p_days is null or p_days not in (7, 30, 90) then', 'if false then');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e430000-0000-4000-8000-0000000000a1"}', true);
insert into mut_runs select 'period', pg_temp.refused('select public.overview_kpis(14)', '22023') is not null;
reset role;
select pg_temp.restore('public.overview_kpis(int)');

-- the body's guards (overview_kpis_at)
-- M4 the requests' tenant scope (B's requests would count as A's)
select pg_temp.mutate('public.overview_kpis_at(uuid, int, timestamptz)', 'where q.tenant_id = v_tenant and ((q.created_at', 'where true and ((q.created_at');
insert into mut_runs select 'requests tenant', pg_temp.as_member('1e430000-0000-4000-8000-0000000000a1', 'select pg_temp.figures_a7(public.overview_kpis(7)) is not null');
select pg_temp.restore('public.overview_kpis_at(uuid, int, timestamptz)');

-- M5 the spend's tenant scope (B's spend would count as A's)
select pg_temp.mutate('public.overview_kpis_at(uuid, int, timestamptz)', 'where a.tenant_id = v_tenant and a.est_cost_usd is not null and a.created_at', 'where a.est_cost_usd is not null and a.created_at');
insert into mut_runs select 'spend tenant', pg_temp.as_member('1e430000-0000-4000-8000-0000000000a1', 'select pg_temp.figures_a7(public.overview_kpis(7)) is not null');
select pg_temp.restore('public.overview_kpis_at(uuid, int, timestamptz)');

-- M6 an approval is a reviewer's (a system move into sending would count)
select pg_temp.mutate('public.overview_kpis_at(uuid, int, timestamptz)', 'a.actor_type = ''user''', 'true');
insert into mut_runs select 'approval actor', pg_temp.as_member('1e430000-0000-4000-8000-0000000000a1', 'select pg_temp.figures_a7(public.overview_kpis(7)) is not null');
select pg_temp.restore('public.overview_kpis_at(uuid, int, timestamptz)');

-- M7 the output allowlist (an awaiting item that also carried the sender's address)
select pg_temp.mutate('public.overview_kpis_at(uuid, int, timestamptz)', 'select q.id, left(q.subject, 160) as subject,', 'select q.id, q.from_email, left(q.subject, 160) as subject,');
select pg_temp.mutate('public.overview_kpis_at(uuid, int, timestamptz)', '''subject'', v_rec.subject,', '''subject'', v_rec.subject, ''from_email'', v_rec.from_email,');
insert into mut_runs select 'allowlist', pg_temp.as_member('1e430000-0000-4000-8000-0000000000a1', 'select pg_temp.aggregates_only(public.overview_kpis(7)) is not null');
select pg_temp.restore('public.overview_kpis_at(uuid, int, timestamptz)');

-- M8 awaiting review leaves archived requests out
select pg_temp.mutate('public.overview_kpis_at(uuid, int, timestamptz)', 'and q.status = ''awaiting_review'' and q.archived_at is null', 'and q.status = ''awaiting_review''');
insert into mut_runs select 'archived', pg_temp.as_member('1e430000-0000-4000-8000-0000000000a1', 'select pg_temp.figures_a7(public.overview_kpis(7)) is not null');
select pg_temp.restore('public.overview_kpis_at(uuid, int, timestamptz)');

-- M9 awaiting review's tenant scope (B's waiting requests would count as A's)
select pg_temp.mutate('public.overview_kpis_at(uuid, int, timestamptz)', 'where q.tenant_id = v_tenant and q.status = ''awaiting_review''', 'where q.status = ''awaiting_review''');
insert into mut_runs select 'awaiting tenant', pg_temp.as_member('1e430000-0000-4000-8000-0000000000a1', 'select pg_temp.figures_a7(public.overview_kpis(7)) is not null');
select pg_temp.restore('public.overview_kpis_at(uuid, int, timestamptz)');

-- M10 the previous period is like for like (ending N days before now, not at the period's first midnight)
select pg_temp.mutate('public.overview_kpis_at(uuid, int, timestamptz)', 'q.created_at < v_pend', 'q.created_at < v_start');
insert into mut_runs select 'like for like', pg_temp.as_member('1e430000-0000-4000-8000-0000000000a1', 'select pg_temp.figures_a7(public.overview_kpis(7)) is not null');
select pg_temp.restore('public.overview_kpis_at(uuid, int, timestamptz)');

-- M11 the coverage's first request is the tenant's own (B would read A's first request)
select pg_temp.mutate('public.overview_kpis_at(uuid, int, timestamptz)', 'from public.quote_requests q where q.tenant_id = v_tenant)', 'from public.quote_requests q where true)');
insert into mut_runs select 'coverage request tenant', pg_temp.as_member('1e430000-0000-4000-8000-0000000000b1', 'select pg_temp.figures_b7(public.overview_kpis(7)) is not null');
select pg_temp.restore('public.overview_kpis_at(uuid, int, timestamptz)');

-- M12 the coverage's first spend row is the tenant's own
select pg_temp.mutate('public.overview_kpis_at(uuid, int, timestamptz)', 'from public.audit_log a where a.tenant_id = v_tenant and a.est_cost_usd between 0 and 1000000)', 'from public.audit_log a where a.est_cost_usd between 0 and 1000000)');
insert into mut_runs select 'coverage spend tenant', pg_temp.as_member('1e430000-0000-4000-8000-0000000000b1', 'select pg_temp.figures_b7(public.overview_kpis(7)) is not null');
select pg_temp.restore('public.overview_kpis_at(uuid, int, timestamptz)');

-- M13 the previous period counts only what had happened by its end (P4 and P5 would be timed and quoted)
select pg_temp.mutate('public.overview_kpis_at(uuid, int, timestamptz)', 'f.ready_at < v_pend', 'f.ready_at is not null');
insert into mut_runs select 'previous maturity', pg_temp.as_member('1e430000-0000-4000-8000-0000000000a1', 'select pg_temp.figures_a7(public.overview_kpis(7)) is not null');
select pg_temp.restore('public.overview_kpis_at(uuid, int, timestamptz)');

-- M14 the company's time zone sets the days (UTC everywhere would put the DST-day requests on other days)
select pg_temp.mutate('public.overview_kpis_at(uuid, int, timestamptz)', 'at time zone v_tz', 'at time zone ''UTC''');
insert into mut_runs select 'time zone', pg_temp.figures_tz() is not null;
select pg_temp.restore('public.overview_kpis_at(uuid, int, timestamptz)');

do $$
begin
  insert into ov_failures select format('mutation "%s" survived: its check did not catch the guard''s removal', guard) from mut_runs where not caught;
  if (select count(*) from mut_runs) <> 14 then
    insert into ov_failures values (format('expected 14 mutation runs, got %s', (select count(*) from mut_runs)));
  end if;
  if exists (select 1 from mut_orig) then
    insert into ov_failures values ('a mutated function was not restored');
  end if;
end $$;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from ov_failures;
  if v_fail is not null then
    raise exception E'DASH OVERVIEW KPIS FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'PASS: overview_kpis returns aggregates only, right against the fixture (like for like, in the company''s time zone), for the caller''s tenant and any role; every guard is load-bearing' as result;
