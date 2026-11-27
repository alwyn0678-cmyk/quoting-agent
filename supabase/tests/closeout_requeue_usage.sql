-- P1a close-out C3 (migration 0026). Proves:
--   1. requeue_request bumps quote_requests.requeue_generation (0 → 1 → 2), so the poll's run
--      idempotency key (packages/ingest/src/poll.ts enqueueKey) differs from the original run's —
--      before, a requeued request was keyed `run-request:<id>:unclaimed` again and Trigger.dev
--      returned the old completed run within its idempotency TTL.
--   2. usage_summary() returns the caller's tenant totals over ALL usage rows (here 1,500 — above the
--      API's max_rows = 1000 that truncated the row-by-row read), equal to the sum over the rows;
--      model-less rows (status transitions) are not usage; another tenant's rows are never counted.
--      SECURITY INVOKER (RLS applies) and tenant-filtered; service_role cannot call it.
-- Rolls back; raises on any failure.
begin;

insert into public.tenants (id, name) values
  ('0e260000-0000-4000-8000-000000000001','Usage Tenant A'),
  ('0e260000-0000-4000-8000-000000000002','Usage Tenant B');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000','1e260000-0000-4000-8000-000000000001','authenticated','authenticated','usage26@test.local', now(), now());
insert into public.profiles (user_id, tenant_id) values
  ('1e260000-0000-4000-8000-000000000001','0e260000-0000-4000-8000-000000000001');
insert into public.quote_requests (id, tenant_id, source, status, escalation_reason) values
  ('0e260000-0000-4000-8000-0000000000a1','0e260000-0000-4000-8000-000000000001','sample','escalated','low_confidence');

-- 1,500 usage rows for A (varied numbers), 7 model-less rows for A, 10 usage rows for B
insert into public.audit_log (tenant_id, event, model, input_tokens, output_tokens, est_cost_usd, injection_flag)
  select '0e260000-0000-4000-8000-000000000001', case when g % 3 = 0 then 'escalate' else 'quote' end,
         'model-x', 100 + g, 10 + (g % 7), (g % 13) * 0.0011, false
    from generate_series(1, 1500) g;
insert into public.audit_log (tenant_id, event, input_tokens)
  select '0e260000-0000-4000-8000-000000000001', 'transition', 999999 from generate_series(1, 7);
insert into public.audit_log (tenant_id, event, model, input_tokens, output_tokens, est_cost_usd)
  select '0e260000-0000-4000-8000-000000000002', 'quote', 'model-x', 777777, 777777, 77.7 from generate_series(1, 10);

-- ── 1. requeue bumps the generation ──
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e260000-0000-4000-8000-000000000001"}', true);
do $$
begin
  perform public.requeue_request('0e260000-0000-4000-8000-0000000000a1');
end $$;
reset role;
do $$
declare g int;
begin
  select requeue_generation into g from public.quote_requests where id = '0e260000-0000-4000-8000-0000000000a1';
  if g is distinct from 1 then raise exception 'REQUEUE FAIL: requeue_generation = % after one requeue (expected 1)', g; end if;
  update public.quote_requests set status = 'escalated', escalation_reason = 'low_confidence'
   where id = '0e260000-0000-4000-8000-0000000000a1';
end $$;
set local role authenticated;
do $$
begin
  perform public.requeue_request('0e260000-0000-4000-8000-0000000000a1');
end $$;
reset role;
do $$
declare g int;
begin
  select requeue_generation into g from public.quote_requests where id = '0e260000-0000-4000-8000-0000000000a1';
  if g is distinct from 2 then raise exception 'REQUEUE FAIL: requeue_generation = % after two requeues (expected 2)', g; end if;
end $$;

-- expected totals, computed directly over the rows (privileged session)
create temp table expected_usage on commit drop as
  select count(*)::bigint as runs, sum(input_tokens)::bigint as input_tokens,
         sum(output_tokens)::bigint as output_tokens, sum(est_cost_usd) as est_cost_usd
    from public.audit_log
   where tenant_id = '0e260000-0000-4000-8000-000000000001' and model is not null;
grant select on expected_usage to authenticated;

-- ── 2. usage_summary as the reviewer ──
set local role authenticated;
do $$
declare got record; exp record;
begin
  select * into exp from expected_usage;
  if exp.runs <> 1500 then raise exception 'USAGE FAIL: fixture has % usage rows (expected 1500)', exp.runs; end if;
  select * into got from public.usage_summary();
  if got.runs is distinct from exp.runs or got.input_tokens is distinct from exp.input_tokens
     or got.output_tokens is distinct from exp.output_tokens or got.est_cost_usd is distinct from exp.est_cost_usd then
    raise exception 'USAGE FAIL: usage_summary() = % (expected %)', row_to_json(got), row_to_json(exp);
  end if;
end $$;
reset role;

-- service_role cannot call it (it would see every tenant: it bypasses RLS)
set local role service_role;
do $$
begin
  begin
    perform public.usage_summary();
    raise exception 'USAGE FAIL: service_role could call usage_summary()';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

rollback;

select 'closeout_requeue_usage PASS — requeue bumps requeue_generation; usage_summary() totals all of the tenant''s usage rows (1500 > max_rows), tenant-scoped, browser-only' as result;
