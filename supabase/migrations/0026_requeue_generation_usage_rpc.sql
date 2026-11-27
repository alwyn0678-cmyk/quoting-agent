-- 0026 — P1a close-out C3 (docs/superpowers/specs/2026-11-27-p1a-closeout-design.md §C).
--   1. requeue_request bumps quote_requests.requeue_generation, which the poll puts into the run
--      idempotency key (packages/ingest/src/poll.ts enqueueKey). Requeue clears the lease
--      (claimed_at = null, 0021), so the key used to be `run-request:<id>:unclaimed` again — the
--      SAME key as the original run, and within Trigger.dev's idempotency TTL the re-run returned the
--      old completed run instead of running again (review L2).
--   2. usage_summary(): the caller's tenant usage totals in one row. The dashboard summed rows it
--      fetched without a limit, and the API's max_rows (1000) silently truncated them, so cost totals
--      undercounted (review L3). SECURITY INVOKER — RLS applies — and filtered to auth_tenant_id()
--      as well, so a caller with no tenant gets zeros. "Usage" = rows that recorded a model, exactly
--      as apps/web/src/lib/usage.ts buildUsageView counts them. Browser-only (authenticated).
-- Proof: supabase/tests/closeout_requeue_usage.sql.

-- ── 1. requeue generation ────────────────────────────────────────────────────────────────────────
alter table public.quote_requests add column if not exists requeue_generation int not null default 0;

-- verbatim from 0021 §7, plus requeue_generation = requeue_generation + 1
create or replace function public.requeue_request(p_request_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := public.auth_tenant_id(); v_id uuid;
begin
  if v_tenant is null then
    raise exception 'requeue_request: caller has no tenant' using errcode = 'check_violation';
  end if;
  update public.quote_requests
     set status = 'received', escalation_reason = null, injection_flag = false, archived_at = null,
         send_claimed_at = null, outcome_detail = null, claim_owner = null, claimed_at = null,
         requeue_generation = requeue_generation + 1
   where id = p_request_id and tenant_id = v_tenant and status in ('escalated','error')
  returning id into v_id;
  if not found then
    raise exception 'requeue_request: % not re-runnable (wrong tenant or not escalated/error)', p_request_id
      using errcode = 'check_violation';
  end if;
  delete from public.quotes where request_id = p_request_id and tenant_id = v_tenant;
  delete from public.drafts where request_id = p_request_id and tenant_id = v_tenant;
  delete from public.quote_internals where request_id = p_request_id and tenant_id = v_tenant;
  return v_id;
end; $$;

-- ── 2. usage totals ──────────────────────────────────────────────────────────────────────────────
create or replace function public.usage_summary()
returns table (runs bigint, input_tokens bigint, output_tokens bigint, est_cost_usd numeric)
language sql stable security invoker set search_path = public as $$
  select count(*)::bigint,
         coalesce(sum(a.input_tokens), 0)::bigint,
         coalesce(sum(a.output_tokens), 0)::bigint,
         coalesce(sum(a.est_cost_usd), 0)
    from public.audit_log a
   where a.tenant_id = public.auth_tenant_id() and a.model is not null;
$$;

-- grants (lint: hardening_function_privileges.sql)
revoke all on function public.requeue_request(uuid) from public, anon, service_role;
grant execute on function public.requeue_request(uuid) to authenticated;
revoke all on function public.usage_summary() from public, anon, service_role;
grant execute on function public.usage_summary() to authenticated;
