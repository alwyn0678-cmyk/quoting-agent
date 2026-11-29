-- Dashboard Stage 3 (migration 0043): the Overview stays fast at scale.
-- Proves: with 50,000 requests over the last 180 days for one tenant (and 20,000 for another), and their audit trail —
-- a usage row with a cost per run, the run's transitions, a reviewer's approval for a third of the quotes, a quote per
-- quoted request — overview_kpis answers each period (7, 30, 90 days) in well under 300 ms: it reads the tenant's rows of
-- the period and the one before it through the indexes 0043 adds (requests by tenant and time; the facts it times by and
-- the spend rows, each a partial index by tenant and time), never the whole audit log. The figures agree with the rows
-- counted the slow way here. Timed three times per period after one warm-up call; the slowest must be under 300 ms.
-- Failures are collected and raised together. Rolls back.
begin;

create temp table perf_failures (msg text) on commit drop;
create temp table perf_times (days int, n int, ms numeric) on commit drop;
create temp table perf_out (days int primary key, v jsonb) on commit drop;
grant insert, select on perf_failures, perf_times, perf_out to authenticated;

insert into public.tenants (id, name) values
  ('0e430000-0000-4000-8000-0000000000f1', 'Overview Perf Tenant'),
  ('0e430000-0000-4000-8000-0000000000f2', 'Overview Perf Neighbour');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000', '1e430000-0000-4000-8000-0000000000f1', 'authenticated', 'authenticated', 'ov-perf@test.local', now(), now());
insert into public.profiles (user_id, tenant_id, role) values ('1e430000-0000-4000-8000-0000000000f1', '0e430000-0000-4000-8000-0000000000f1', 'viewer');

-- 50,000 + 20,000 requests, evenly over the last 180 days: 60 % quoted (awaiting review), 20 % escalated, 10 % error, 10 % received
create temp table perf_req on commit drop as
select gen_random_uuid() as id, t.tenant_id, g,
       now() - make_interval(secs => (g::numeric * 180 * 86400 / t.n)::double precision) as created_at,
       case when g % 10 < 6 then 'awaiting_review' when g % 10 < 8 then 'escalated' when g % 10 = 8 then 'error' else 'received' end as status
  from (values ('0e430000-0000-4000-8000-0000000000f1'::uuid, 50000), ('0e430000-0000-4000-8000-0000000000f2'::uuid, 20000)) t(tenant_id, n),
       generate_series(1, t.n) g;
insert into public.quote_requests (id, tenant_id, source, from_email, subject, status, escalation_reason, injection_flag, created_at)
select id, tenant_id, 'sample', 'perf-' || g || '@example.com', 'Perf request ' || g, status,
       case when status = 'escalated' then (array['out_of_scope_cargo', 'low_confidence', 'missing_required_field', 'rate_expired'])[1 + g % 4] end,
       g % 37 = 0, created_at
  from perf_req;
insert into public.quotes (request_id, tenant_id, quote_version, mode, currency, total_minor, option_count, validity_through, breakdown_snapshot)
select id, tenant_id, 2, (array['FCL', 'LCL', 'AIR', 'LTL', 'FTL'])[1 + g % 5], 'EUR', 100000 + g, 1, current_date + 14, '{}'::jsonb
  from perf_req where status = 'awaiting_review';
-- the audit trail: received → processing and processing → outcome transitions, a usage row per finished run, and a
-- reviewer's approval for a third of the quotes
insert into public.audit_log (tenant_id, request_id, event, actor_type, detail, created_at)
select tenant_id, id, 'transition', 'system', jsonb_build_object('from', 'received', 'to', 'processing', 'reason', null), created_at + interval '5 seconds'
  from perf_req where status <> 'received';
insert into public.audit_log (tenant_id, request_id, event, actor_type, detail, created_at)
select tenant_id, id, 'transition', 'system', jsonb_build_object('from', 'processing', 'to', status, 'reason', null), created_at + interval '40 seconds'
  from perf_req where status in ('awaiting_review', 'escalated', 'error');
insert into public.audit_log (tenant_id, request_id, event, model, input_tokens, output_tokens, est_cost_usd, actor_type, created_at)
select tenant_id, id, case when status = 'awaiting_review' then 'quote' else 'escalate' end, 'm-x (extract), m-y (draft)', 3000, 400,
       0.004 + (g % 13) * 0.0005, 'system', created_at + interval '40 seconds'
  from perf_req where status in ('awaiting_review', 'escalated');
insert into public.audit_log (tenant_id, request_id, event, actor_type, actor_id, detail, created_at)
select tenant_id, id, 'transition', 'user', '1e430000-0000-4000-8000-0000000000f1', jsonb_build_object('from', 'awaiting_review', 'to', 'sending', 'reason', null),
       created_at + make_interval(secs => 600 + (g % 97) * 60)
  from perf_req where status = 'awaiting_review' and g % 3 = 0;
analyze public.quote_requests;
analyze public.audit_log;
analyze public.quotes;

-- the overview, timed as a viewer (any role reads it)
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e430000-0000-4000-8000-0000000000f1"}', true);
do $$
declare t0 timestamptz; v jsonb; d int; k int;
begin
  foreach d in array array[7, 30, 90] loop
    perform public.overview_kpis(d);  -- warm-up
    for k in 1 .. 3 loop
      t0 := clock_timestamp();
      v := public.overview_kpis(d);
      insert into perf_times values (d, k, round(extract(epoch from clock_timestamp() - t0) * 1000, 1));
    end loop;
    insert into perf_out values (d, v);
  end loop;
end $$;
reset role;

-- the figures agree with the rows counted the slow way
do $$
declare
  v jsonb := (select v from perf_out where days = 90);
  v_start timestamptz := ((now() at time zone 'UTC')::date - 89)::timestamp at time zone 'UTC';
  v_n int;
  v_usd numeric;
begin
  select count(*) into v_n from perf_req where tenant_id = '0e430000-0000-4000-8000-0000000000f1' and created_at >= v_start;
  if (v -> 'requests' ->> 'total')::int is distinct from v_n then
    insert into perf_failures values (format('90 days: %s requests read, %s stored', v -> 'requests' ->> 'total', v_n));
  end if;
  select round(sum(a.est_cost_usd), 6) into v_usd from public.audit_log a
   where a.tenant_id = '0e430000-0000-4000-8000-0000000000f1' and a.est_cost_usd is not null and a.created_at >= v_start;
  if (v -> 'spend' ->> 'total_usd')::numeric is distinct from v_usd then
    insert into perf_failures values (format('90 days: spend %s read, %s stored', v -> 'spend' ->> 'total_usd', v_usd));
  end if;
  if (v -> 'time_to_approval' ->> 'n')::int is distinct from
     (select count(*) from perf_req where tenant_id = '0e430000-0000-4000-8000-0000000000f1' and created_at >= v_start and status = 'awaiting_review' and g % 3 = 0)::int then
    insert into perf_failures values (format('90 days: %s approvals timed', v -> 'time_to_approval' ->> 'n'));
  end if;
  if (select max(ms) from perf_times) >= 300 then
    insert into perf_failures values (format('overview_kpis took %s ms (7 / 30 / 90 days × 3; 50,000 requests; must be under 300 ms)',
      (select string_agg(t.ms::text, ' / ' order by t.days, t.n) from perf_times t)));
  end if;
end $$;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from perf_failures;
  if v_fail is not null then
    raise exception E'DASH OVERVIEW PERF FAIL:\n%', v_fail;
  end if;
end $$;

select format('PASS: overview_kpis over 50,000 requests: 7 d %s ms · 30 d %s ms · 90 d %s ms (three runs each after a warm-up)',
              (select string_agg(ms::text, ' / ' order by n) from perf_times where days = 7),
              (select string_agg(ms::text, ' / ' order by n) from perf_times where days = 30),
              (select string_agg(ms::text, ' / ' order by n) from perf_times where days = 90)) as result;

rollback;
