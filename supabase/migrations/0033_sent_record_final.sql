-- 0033 — review R4 #3, #5: a sent request's send record and pricing receipts are final.
--   #3  freeze_approved_draft (0024) froze only subject/body/edited_body/request_id/tenant_id, so
--       service_role could rewrite a sent draft's send record (sent_at -> 2001-01-01, status back to
--       'draft'). Now, once the parent request is 'sent', every drafts column is frozen. While it is
--       'sending', every column is frozen except sent_at/status, and those change only inside
--       finalize_send(ok) — the UPDATE that stamps them runs, under its own one-shot setting
--       (quoteagent.allow_draft_sent, the 0024/0028 pattern), in the same call that then moves the
--       request to 'sent' (its draft UPDATE comes first, while the request is still 'sending').
--   #5  service_role keeps INSERT on quote_internals (the worker inserts nothing directly today, but
--       the grant is the 0021 decision); UNIQUE(request_id) only protected requests that already had a
--       receipt, so a fabricated receipt could be added to a sent request without one. Now no receipt
--       is added to, changed on or removed from a 'sending'/'sent' request, for every role (as the
--       0024/0025 freezes). UPDATE/DELETE stay revoked from service_role (0022/0024). Nothing
--       legitimate needs it: persist_run_outcome inserts the receipt only after its first statement has
--       moved the request from 'processing' to 'awaiting_review'/'escalated' (0022), requeue_request
--       deletes receipts only after resetting an escalated/error request to 'received' (0028), and an
--       owner purge's cascade no longer sees the deleted parent.
-- Same shape as freeze_approved_quote (0025): SECURITY DEFINER so the parent lookup never depends on
-- the caller's RLS; FOR SHARE waits for an in-flight approval.
-- Proof: supabase/tests/review_r4_sent_record.sql; matrix: hardening_function_privileges.sql.

-- ── #3 the draft's send record ───────────────────────────────────────────────────────────────────
create or replace function public.freeze_approved_draft()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare v_status text; v_rest public.drafts;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    select q.status into v_status from public.quote_requests q where q.id = old.request_id for share;
    if v_status in ('sending', 'sent') then
      if tg_op = 'DELETE' then
        raise exception 'drafts: the approved draft of a % request is frozen', v_status
          using errcode = 'check_violation';
      end if;
      v_rest := new;
      if v_status = 'sending' and current_setting('quoteagent.allow_draft_sent', true) = 'on' then
        v_rest.sent_at := old.sent_at;   -- finalize_send(ok) stamps the send record
        v_rest.status := old.status;
      end if;
      if v_rest is distinct from old then
        raise exception 'drafts: the approved draft of a % request is frozen (only finalize_send stamps its send record)', v_status
          using errcode = 'check_violation';
      end if;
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

-- finalize_send: verbatim from 0028, plus the one-shot allow_draft_sent window around the draft stamp.
create or replace function public.finalize_send(p_request_id uuid, p_tenant_id uuid, p_ok boolean)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if p_ok then
    perform set_config('quoteagent.allow_draft_sent', 'on', true);
    update public.drafts d
       set sent_at = now(), status = 'sent'
      from public.quote_requests q
     where d.request_id = p_request_id and d.tenant_id = p_tenant_id
       and q.id = p_request_id and q.tenant_id = p_tenant_id and q.status = 'sending';
    perform set_config('quoteagent.allow_draft_sent', 'off', true);
    perform set_config('quoteagent.allow_sent', 'on', true);
    update public.quote_requests
       set status = 'sent'
     where id = p_request_id and tenant_id = p_tenant_id and status = 'sending'
    returning id into v_id;
    perform set_config('quoteagent.allow_sent', 'off', true);
  else
    perform set_config('quoteagent.allow_send_return', 'on', true);
    update public.quote_requests
       set status = 'awaiting_review'
     where id = p_request_id and tenant_id = p_tenant_id and status = 'sending' and send_claimed_at is null
    returning id into v_id;
    perform set_config('quoteagent.allow_send_return', 'off', true);
  end if;
  return v_id;
end; $$;

-- ── #5 pricing receipts ──────────────────────────────────────────────────────────────────────────
create or replace function public.freeze_approved_internals()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare v_status text;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    select q.status into v_status from public.quote_requests q where q.id = old.request_id for share;
    if v_status in ('sending', 'sent') and (tg_op = 'DELETE' or new is distinct from old) then
      raise exception 'quote_internals: the pricing receipt of a % request is frozen', v_status
        using errcode = 'check_violation';
    end if;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  if tg_op = 'INSERT' or new.request_id is distinct from old.request_id then
    select q.status into v_status from public.quote_requests q where q.id = new.request_id for share;
    if v_status in ('sending', 'sent') then
      raise exception 'quote_internals: cannot add a pricing receipt to a % request', v_status
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.freeze_approved_internals() from public, anon, authenticated, service_role;

drop trigger if exists quote_internals_frozen_after_approval on public.quote_internals;
create trigger quote_internals_frozen_after_approval
  before insert or update or delete on public.quote_internals
  for each row execute function public.freeze_approved_internals();

-- grants: unchanged signature, re-asserted explicitly (lint: hardening_function_privileges.sql)
revoke all on function public.finalize_send(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.finalize_send(uuid, uuid, boolean) to service_role;
