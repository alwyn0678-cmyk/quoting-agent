-- 0024 — P1a close-out C1–C2 (docs/superpowers/specs/2026-11-27-p1a-closeout-design.md §C).
-- Only a reviewer's approval can start a send; what was approved is what is sent; new tables are not
-- browser-writable by default; evidence is append-only for the worker.
--
--   1  service_role (full table writes, bypasses RLS) could UPDATE a request into 'sending', or
--      INSERT one born 'sending' with any recipient and body, and claim_for_send would send it —
--      no human involved, contradicting invariant 6 and 0017 §3.                               (M1)
--   2  approved drafts (and the recipient) were editable after approval.                       (M1)
--   3  claim_for_send trusted the status alone.                                                 (M1)
--   4  postgres's default privileges still gave authenticated INSERT/UPDATE/DELETE on every new
--      public table (0022's header said defaults follow the function rule — true for anon and
--      TRUNCATE only, not for writes).                                                          (M4)
--   5  service_role could DELETE pricing receipts (quote_internals) and UPDATE/DELETE/TRUNCATE
--      audit_log.                                                                               (L1)
-- Proofs: supabase/tests/closeout_send_gate.sql, hardening_table_privileges.sql (an explicit
-- table-privilege matrix, like hardening_function_privileges.sql for EXECUTE).

-- ── 1. status gate: 'sending' only via approve_request; nothing is born 'sending' or 'sent' ──────
-- Same one-shot, transaction-local setting pattern as 'sent' (0006/0011/0015): only approve_request
-- sets quoteagent.allow_sending around its single UPDATE. The setting stops callers that cannot run
-- arbitrary SQL (PostgREST / the service key); §3 is the second, independent check for callers
-- that can. A row can never be INSERTed in 'sending' or 'sent' — there is no legitimate path.
-- The recipient of an approved request is frozen with the draft (§2): it is what the reviewer saw.
create or replace function public.enforce_sent_via_approve()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    if new.status in ('sending', 'sent') then
      raise exception 'quote_requests: a request cannot be created in status % (only a reviewer approval starts a send)', new.status
        using errcode = 'check_violation';
    end if;
    return new;
  end if;

  if new.status is distinct from old.status then
    if new.status = 'sending' and current_setting('quoteagent.allow_sending', true) is distinct from 'on' then
      raise exception 'quote_requests.status -> sending is only allowed via approve_request()'
        using errcode = 'check_violation';
    end if;
    if new.status = 'sent' and current_setting('quoteagent.allow_sent', true) is distinct from 'on' then
      raise exception 'quote_requests.status -> sent is only allowed via finalize_send()'
        using errcode = 'check_violation';
    end if;
  end if;

  if old.status in ('sending', 'sent') and new.from_email is distinct from old.from_email then
    raise exception 'quote_requests.from_email is frozen once the request is approved (status %)', old.status
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
-- trigger trg_enforce_sent_via_approve (BEFORE INSERT OR UPDATE, 0015) is unchanged.

-- approve_request: verbatim from 0022, plus (a) a human caller is required (auth.uid() not null) and
-- (b) the one-shot allow_sending window. FOUND is not used after PERFORM (PERFORM resets it).
create or replace function public.approve_request(p_request_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := public.auth_tenant_id(); v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'approve_request: only an authenticated reviewer can approve' using errcode = 'check_violation';
  end if;
  if v_tenant is null then
    raise exception 'approve_request: caller has no tenant' using errcode = 'check_violation';
  end if;
  perform set_config('quoteagent.allow_sending', 'on', true);
  update public.quote_requests q
     set status = 'sending'
   where q.id = p_request_id and q.tenant_id = v_tenant and q.status = 'awaiting_review'
     and exists (select 1 from public.drafts d where d.request_id = q.id and d.tenant_id = v_tenant)
     and exists (
       select 1 from public.quotes k
        where k.request_id = q.id and k.tenant_id = v_tenant
          and (k.quote_version = 1
               or (jsonb_typeof(k.breakdown_snapshot -> 'options') = 'array'
                   and jsonb_array_length(k.breakdown_snapshot -> 'options') > 0)))
  returning q.id into v_id;
  perform set_config('quoteagent.allow_sending', 'off', true);
  if v_id is null then
    raise exception 'approve_request: % is not approvable by caller (wrong tenant, not awaiting_review, no draft, or no readable quote)', p_request_id
      using errcode = 'check_violation';
  end if;
  return v_id;
end; $$;

-- ── 2. the approved draft is frozen once the request is 'sending' or 'sent' ──────────────────────
-- subject / body / edited_body (what claim_for_send sends) cannot change, the draft cannot be
-- deleted (delete + re-insert would replace it) or attached to an approved request afterwards.
-- finalize_send still stamps sent_at/status. SECURITY DEFINER so the parent lookup never depends on
-- the caller's RLS (a hidden parent would otherwise read as "not frozen"). FOR SHARE waits for an
-- in-flight approve_request on the parent, so a concurrent edit cannot slip in behind an approval.
-- A cascade delete of the parent is unaffected (the deleted parent is no longer visible).
create or replace function public.freeze_approved_draft()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare v_status text;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    select q.status into v_status from public.quote_requests q where q.id = old.request_id for share;
    if v_status in ('sending', 'sent')
       and (tg_op = 'DELETE'
            or (new.request_id, new.tenant_id, new.subject, new.body, new.edited_body)
               is distinct from (old.request_id, old.tenant_id, old.subject, old.body, old.edited_body)) then
      raise exception 'drafts: the approved draft of a % request is frozen', v_status
        using errcode = 'check_violation';
    end if;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  if tg_op = 'INSERT' or new.request_id is distinct from old.request_id then
    select q.status into v_status from public.quote_requests q where q.id = new.request_id for share;
    if v_status in ('sending', 'sent') then
      raise exception 'drafts: cannot attach a draft to a % request', v_status
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.freeze_approved_draft() from public, anon, authenticated, service_role;

drop trigger if exists drafts_frozen_after_approval on public.drafts;
create trigger drafts_frozen_after_approval
  before insert or update or delete on public.drafts
  for each row execute function public.freeze_approved_draft();

-- ── 3. claim_for_send requires the human approval in the audit trail ─────────────────────────────
-- A 'sending' row is claimable only when its LATEST status transition (log_request_transition, 0019/
-- 0020, fires on every status change) is a move into 'sending' with actor_type = 'user'. A row
-- forced into 'sending' by any other path — or whose earlier approval was undone (finalize_send
-- false, reconcile) and then forced back — is never claimed: it stays visible in 'sending', unsent.
-- created_at is the transaction start time, so rows written in one transaction tie; seq (a strictly
-- increasing identity) orders them. Body otherwise verbatim from 0015 §5.
alter table public.audit_log add column if not exists seq bigint generated always as identity;
create index if not exists audit_log_transition_order
  on public.audit_log (request_id, created_at desc, seq desc) where event = 'transition';

create or replace function public.claim_for_send(p_tenant_id uuid, p_limit int default 50)
returns table(request_id uuid, from_email text, subject text, body text)
language plpgsql security definer set search_path = public as $$
begin
  return query
  with picked as (
    select q.id
      from public.quote_requests q
     where q.tenant_id = p_tenant_id and q.status = 'sending' and q.send_claimed_at is null
       and (select a.actor_type = 'user' and a.detail->>'to' = 'sending'
              from public.audit_log a
             where a.request_id = q.id and a.tenant_id = q.tenant_id and a.event = 'transition'
             order by a.created_at desc, a.seq desc
             limit 1) is true
     order by q.created_at
     for update skip locked
     limit p_limit
  ),
  claimed as (
    update public.quote_requests q
       set send_claimed_at = now()
      from picked
     where q.id = picked.id
    returning q.id, q.from_email
  )
  -- the reviewer's correction (edited_body) wins over the model draft (0015 fix)
  select c.id, c.from_email, d.subject, coalesce(d.edited_body, d.body)
    from claimed c
    join public.drafts d on d.request_id = c.id and d.tenant_id = p_tenant_id;
end; $$;

-- ── 4. new tables are not browser-writable by default ────────────────────────────────────────────
-- Default privileges are per creator role. For tables postgres (the migration role) creates in
-- public, authenticated gets no INSERT/UPDATE/DELETE/TRUNCATE (anon already gets nothing, 0022).
-- supabase_admin's defaults are platform-managed and cannot be altered by postgres: they still
-- grant ALL on new public tables to anon/authenticated/service_role. hardening_table_privileges.sql
-- therefore also asserts every public table is owned by postgres and listed in its explicit matrix.
alter default privileges for role postgres in schema public
  revoke insert, update, delete, truncate on tables from authenticated;

-- ── 5. evidence is append-only for the worker ────────────────────────────────────────────────────
-- Pricing receipts and the audit trail are written only by SECURITY DEFINER functions (owner
-- postgres) — persist_run_outcome, log_request_transition — and cleared only by requeue_request
-- (definer); no worker code writes them directly. Foreign-key actions (audit_log.actor_id on delete
-- set null) run as the table owner and are unaffected.
revoke delete on table public.quote_internals from service_role;
revoke update, delete, truncate on table public.audit_log from service_role;

-- grants: unchanged signatures, re-asserted explicitly (lint: hardening_function_privileges.sql)
revoke all on function public.approve_request(uuid) from public, anon, service_role;
grant execute on function public.approve_request(uuid) to authenticated;
revoke all on function public.claim_for_send(uuid, int) from public, anon, authenticated;
grant execute on function public.claim_for_send(uuid, int) to service_role;
revoke all on function public.enforce_sent_via_approve() from public, anon, authenticated, service_role;
