-- 0027 — P1a close-out C2 follow-up: evidence survives parent deletes.
-- quotes / drafts / quote_internals reference quote_requests ON DELETE CASCADE, and audit_log ON
-- DELETE SET NULL. Referential actions run as the table owner, so `DELETE FROM quote_requests` by
-- service_role erased a sent request's quote, draft and pricing receipts and orphaned its audit
-- trail — straight past the 0024/0025 freeze triggers (a deleted parent reads as "not frozen").
--
--   1  service_role loses DELETE and TRUNCATE on quote_requests, quotes and drafts. No production
--      path needs them: the worker only inserts requests and calls RPCs; requeue_request (SECURITY
--      DEFINER, owner) is the only code that deletes quotes/drafts. The live evals that used to clean
--      up with the service key now leave their rows in place under per-run tenants
--      (evals/live-stores.ts, web-usage.ts, web-ac5.ts, web-approve.ts, web-injection.ts).
--   2  service_role loses INSERT on audit_log: every audit row is written by a SECURITY DEFINER path
--      (persist_run_outcome, log_request_transition), and evals/web-usage.ts now seeds its usage rows
--      through claim_request + persist_run_outcome. A forged "user" transition into 'sending' (the
--      claim_for_send gate, 0024 §3) therefore needs DB-owner access.
--   3  BEFORE DELETE guard: a 'sending' or 'sent' request cannot be deleted by any role except the
--      table owner, whatever grants exist later. Data purge / retention will be an explicit,
--      owner-run SECURITY DEFINER function (P3) — the owner exception is that path.
--   4  'sent' is terminal: moving a request out of 'sent' would unfreeze its draft, recipient and
--      quote (0024/0025). Nothing legitimate leaves 'sent' (archive only sets archived_at; requeue
--      takes escalated/error only). The rest of enforce_sent_via_approve is verbatim from 0024.
-- Proof: supabase/tests/closeout_evidence_delete.sql; matrix: hardening_table_privileges.sql.

-- ── 1–2. least privilege ─────────────────────────────────────────────────────────────────────────
revoke delete, truncate on table public.quote_requests from service_role;
revoke delete, truncate on table public.quotes from service_role;
revoke delete, truncate on table public.drafts from service_role;
revoke insert on table public.audit_log from service_role;

-- ── 3. delete guard ──────────────────────────────────────────────────────────────────────────────
create or replace function public.guard_request_delete()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.status in ('sending', 'sent')
     and current_user <> (select pg_get_userbyid(c.relowner) from pg_class c where c.oid = tg_relid) then
    raise exception 'quote_requests: a % request is evidence and cannot be deleted (owner-run purge only)', old.status
      using errcode = 'check_violation';
  end if;
  return old;
end;
$$;
revoke all on function public.guard_request_delete() from public, anon, authenticated, service_role;

drop trigger if exists quote_requests_guard_delete on public.quote_requests;
create trigger quote_requests_guard_delete
  before delete on public.quote_requests
  for each row execute function public.guard_request_delete();

-- ── 4. 'sent' is terminal ────────────────────────────────────────────────────────────────────────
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
    if old.status = 'sent' then
      raise exception 'quote_requests: a sent request is final (status sent -> %)', new.status
        using errcode = 'check_violation';
    end if;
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
revoke all on function public.enforce_sent_via_approve() from public, anon, authenticated, service_role;
