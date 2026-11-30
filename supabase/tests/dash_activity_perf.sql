-- Dashboard Stage 5 (migration 0045): the Activity timeline stays fast at scale.
-- Proves: with 100,000 audit rows over the last 180 days for one company (and 50,000 for another) — two in five a run's
-- usage row (never activity), the run's intermediate moves, drafts, approvals by five people, sends, escalations, archives,
-- and rare acts (role changes, settings versions, invitations) — activity_feed answers every page in well under 300 ms:
-- the first page, a page 30,000 rows deep (keyset, not offset), a rare and a common kind, a rare and a common person, the
-- system, one local day 90 days back, and kind + person + days together. It reads the company's activity rows through
-- 0045's partial indexes (by company and time; by company, kind and time; by company, person and time), never the whole
-- audit log; the plan of the first page names audit_log_activity. Pages agree with the rows counted the slow way.
-- Timed three times each after one warm-up call; the slowest must be under 300 ms. Failures are collected and raised
-- together. Rolls back.
begin;

create temp table perf_failures (msg text) on commit drop;
create temp table perf_times (q text, n int, ms numeric) on commit drop;
create temp table perf_out (q text primary key, v jsonb) on commit drop;
grant insert, select on perf_failures, perf_times, perf_out to authenticated;

insert into public.tenants (id, name) values
  ('0e450000-0000-4000-8000-0000000000f1', 'Activity Perf Company'),
  ('0e450000-0000-4000-8000-0000000000f2', 'Activity Perf Neighbour');
insert into public.company_settings (tenant_id, time_zone) values ('0e450000-0000-4000-8000-0000000000f1', 'Europe/Amsterdam');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at)
select '00000000-0000-0000-0000-000000000000', ('1e450000-0000-4000-8000-0000000000f' || g)::uuid, 'authenticated', 'authenticated', 'act-perf-' || g || '@test.local', now(), now()
  from generate_series(1, 6) g;
insert into public.profiles (user_id, tenant_id, role)
select ('1e450000-0000-4000-8000-0000000000f' || g)::uuid, '0e450000-0000-4000-8000-0000000000f1', case when g = 1 then 'owner' else 'reviewer' end::public.tenant_role
  from generate_series(1, 6) g;

-- 5,000 requests for the company (the rows' subjects), evenly over 180 days
insert into public.quote_requests (id, tenant_id, source, from_email, subject, status, created_at)
select ('0c450000-0000-4000-8000-' || lpad(to_hex(g), 12, '0'))::uuid, '0e450000-0000-4000-8000-0000000000f1', 'sample', 'perf' || g || '@example.com',
       'Perf request ' || g, 'received', now() - make_interval(secs => (g::numeric * 180 * 86400 / 5000)::double precision)
  from generate_series(1, 5000) g;

-- 100,000 + 50,000 audit rows, evenly over the last 180 days
insert into public.audit_log (tenant_id, request_id, event, actor_type, actor_id, actor_uid, actor_email, model, est_cost_usd, detail, created_at)
select t.tenant_id,
       case when t.tenant_id = '0e450000-0000-4000-8000-0000000000f1' and k.kind not in ('role', 'settings', 'invite')
            then ('0c450000-0000-4000-8000-' || lpad(to_hex(1 + g % 5000), 12, '0'))::uuid end,
       case k.kind when 'usage' then 'quote' when 'role' then 'profile_role_changed' when 'settings' then 'company_settings_updated'
                   when 'invite' then 'member_invited' when 'archive' then 'archived' else 'transition' end,
       case when k.person is not null then 'user' else 'system' end,
       k.person, k.person, case when k.person is not null then 'act-perf@test.local' end,
       case when k.kind = 'usage' then 'demo/replay' end,
       case when k.kind = 'usage' then 0.004 end,
       case k.kind
         when 'usage' then '{"extraction":{},"outcome":{}}'::jsonb
         when 'move' then '{"from":"received","to":"processing"}'
         when 'draft' then '{"from":"processing","to":"awaiting_review"}'
         when 'approve' then '{"from":"awaiting_review","to":"sending"}'
         when 'sent' then '{"from":"sending","to":"sent"}'
         when 'escalate' then '{"from":"processing","to":"escalated","reason":"missing_required_field"}'
         when 'role' then '{"user_id":"1e450000-0000-4000-8000-0000000000f2","from":"reviewer","to":"viewer"}'
         when 'settings' then '{"version_from":1,"version_to":2,"changed":["time_zone"]}'
         when 'invite' then '{"invitation_id":"5e450000-0000-4000-8000-0000000000f1","email":"x@new.example","role":"viewer"}'
         else null end,
       now() - make_interval(secs => (g::numeric * 180 * 86400 / t.n)::double precision)
  from (values ('0e450000-0000-4000-8000-0000000000f1'::uuid, 100000), ('0e450000-0000-4000-8000-0000000000f2'::uuid, 50000)) t(tenant_id, n),
       generate_series(1, t.n) g,
       lateral (select case
                  when g % 1000 = 0 then 'role'                      --   100: a rare act
                  when g % 1000 = 500 then 'settings'                --   100
                  when g % 1000 = 250 then 'invite'                  --   100
                  when g % 10 in (0, 1, 2, 3) then 'usage'           -- 39,700: never activity
                  when g % 10 = 4 then 'move'                        -- 10,000: never activity
                  when g % 10 = 5 then 'draft'
                  when g % 10 = 6 then 'approve'
                  when g % 10 = 7 then 'sent'
                  when g % 10 = 8 then 'escalate'
                  else 'archive' end as kind) k0,
       lateral (select k0.kind,
                  case when k0.kind in ('approve', 'archive', 'role', 'settings', 'invite')
                       -- five people: f1 (the owner) acts in 1 of 200 approvals; f2–f5 share the rest; f6 never
                       then case when k0.kind = 'approve' and g % 200 = 16 then '1e450000-0000-4000-8000-0000000000f1'::uuid
                                 when k0.kind in ('role', 'settings', 'invite') then '1e450000-0000-4000-8000-0000000000f1'::uuid
                                 else ('1e450000-0000-4000-8000-0000000000f' || (2 + g % 4))::uuid end
                  end as person) k;
-- both tables the feed reads carry statistics, as autovacuum keeps them in production: on a freshly started stack an
-- unanalyzed quote_requests makes each item's request lookup walk the company's index (~1.5 ms an item, ~75 ms a page)
analyze public.audit_log;
analyze public.quote_requests;

-- the cursor of a row 30,000 activity rows deep (the slow way)
create temp table perf_deep on commit drop as
select a.created_at, a.seq from public.audit_log a
 where a.tenant_id = '0e450000-0000-4000-8000-0000000000f1' and public.activity_kind(a.event, a.actor_type, a.detail ->> 'from', a.detail ->> 'to') is not null
 order by a.created_at desc, a.seq desc offset 30000 limit 1;
grant select on perf_deep to authenticated;
create temp table perf_day on commit drop as select (((now() at time zone 'Europe/Amsterdam')::date) - 90) as d;
grant select on perf_day to authenticated;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e450000-0000-4000-8000-0000000000f2"}', true);
do $$
declare
  t0 timestamptz; v jsonb; k int; q record;
  v_deep_at timestamptz := (select created_at from perf_deep);
  v_deep_seq bigint := (select seq from perf_deep);
  v_day date := (select d from perf_day);
begin
  for q in select * from (values
    ('first page', null::text[], null::text, null::date, null::date, false),
    ('30,000 deep', null, null, null, null, true),
    ('rare kind', '{role_changed}', null, null, null, false),
    ('common kind', '{drafted}', null, null, null, false),
    ('two kinds', '{settings_updated,member_invited}', null, null, null, false),
    ('rare person', null, '1e450000-0000-4000-8000-0000000000f1', null, null, false),
    ('common person', null, '1e450000-0000-4000-8000-0000000000f3', null, null, false),
    ('nobody''s', null, '1e450000-0000-4000-8000-0000000000f6', null, null, false),
    ('system', null, 'system', null, null, false),
    ('one day, 90 back', null, null, v_day, v_day, false),
    ('kind + person + days', '{approved}', '1e450000-0000-4000-8000-0000000000f4', v_day - 30, v_day, false)) x(name, kinds, actor, d_from, d_to, deep)
  loop
    perform public.activity_feed(q.kinds, q.actor, q.d_from, q.d_to, case when q.deep then v_deep_at end, case when q.deep then v_deep_seq end, 50);  -- warm-up
    for k in 1 .. 3 loop
      t0 := clock_timestamp();
      v := public.activity_feed(q.kinds, q.actor, q.d_from, q.d_to, case when q.deep then v_deep_at end, case when q.deep then v_deep_seq end, 50);
      insert into perf_times values (q.name, k, round(extract(epoch from clock_timestamp() - t0) * 1000, 1));
    end loop;
    insert into perf_out values (q.name, v);
  end loop;
end $$;
reset role;

-- the pages agree with the rows counted the slow way
do $$
declare r jsonb; v_slow text;
begin
  r := (select o.v from perf_out o where o.q = 'first page');
  select string_agg(s::text, ',') into v_slow from (
    select a.seq as s from public.audit_log a
     where a.tenant_id = '0e450000-0000-4000-8000-0000000000f1' and public.activity_kind(a.event, a.actor_type, a.detail ->> 'from', a.detail ->> 'to') is not null
     order by a.created_at desc, a.seq desc limit 50) x;
  if (select string_agg(i ->> 'seq', ',' order by o) from jsonb_array_elements(r -> 'items') with ordinality y(i, o)) is distinct from v_slow
     or r -> 'next' = 'null' then
    insert into perf_failures values ('the first page is not the 50 newest activity rows');
  end if;
  r := (select o.v from perf_out o where o.q = '30,000 deep');
  if ((r -> 'items' -> 0 ->> 'at')::timestamptz, (r -> 'items' -> 0 ->> 'seq')::bigint) >= ((select created_at from perf_deep), (select seq from perf_deep)) then
    insert into perf_failures values ('the deep page does not start after its cursor');
  end if;
  if jsonb_array_length((select o.v from perf_out o where o.q = 'rare kind') -> 'items') <> 50
     or exists (select 1 from jsonb_array_elements((select o.v from perf_out o where o.q = 'rare kind') -> 'items') i where i ->> 'kind' <> 'role_changed') then
    insert into perf_failures values ('the rare kind page is wrong');
  end if;
  if exists (select 1 from jsonb_array_elements((select o.v from perf_out o where o.q = 'rare person') -> 'items') i where i -> 'actor' ->> 'id' <> '1e450000-0000-4000-8000-0000000000f1') then
    insert into perf_failures values ('the rare person page names someone else');
  end if;
  if jsonb_array_length((select o.v from perf_out o where o.q = 'nobody''s') -> 'items') <> 0 then
    insert into perf_failures values ('a person who did nothing has activity');
  end if;
  if exists (select 1 from jsonb_array_elements((select o.v from perf_out o where o.q = 'system') -> 'items') i where i -> 'actor' ->> 'type' <> 'system') then
    insert into perf_failures values ('the system page names a person');
  end if;
  if exists (select 1 from jsonb_array_elements((select o.v from perf_out o where o.q = 'one day, 90 back') -> 'items') i
              where ((i ->> 'at')::timestamptz at time zone 'Europe/Amsterdam')::date <> (select d from perf_day)) then
    insert into perf_failures values ('the one-day page holds another day');
  end if;
  if (select max(ms) from perf_times) >= 300 then
    insert into perf_failures values (format('activity_feed took %s ms (must be under 300 ms)',
      (select string_agg(format('%s %s', t.q, t.ms), ' / ' order by t.q, t.n) from perf_times t)));
  end if;
end $$;

-- the first page's plan reads the activity index, not the whole audit log
do $$
declare v_plan text := '';
begin
  for v_plan in execute 'explain select a.seq from public.audit_log a where a.tenant_id = ''0e450000-0000-4000-8000-0000000000f1''
                          and public.activity_kind(a.event, a.actor_type, a.detail ->> ''from'', a.detail ->> ''to'') is not null
                          order by a.created_at desc, a.seq desc limit 51' loop
    exit when v_plan like '%audit_log_activity%';
  end loop;
  if v_plan not like '%audit_log_activity%' then
    insert into perf_failures values ('the first page does not read audit_log_activity');
  end if;
end $$;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from perf_failures;
  if v_fail is not null then
    raise exception E'DASH ACTIVITY PERF FAIL:\n%', v_fail;
  end if;
end $$;

select format('PASS: activity_feed over 100,000 audit rows (slowest of three after a warm-up): %s',
              (select string_agg(format('%s %s ms', q, mx), ' · ' order by mx desc)
                 from (select q, max(ms) as mx from perf_times group by q) t)) as result;

rollback;
