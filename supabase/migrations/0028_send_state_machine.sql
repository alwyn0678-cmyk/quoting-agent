-- 0028 — review R2 #1, #3, #4: close the send state machine and freeze sent requests.
--   #1  Leaving 'sending' was ungated: service_role could UPDATE a claimed 'sending' row to 'error'
--       (or finalize_send(false) a claimed one), which lifted the 0024/0025 freezes so the draft,
--       quote and recipient could be rewritten, and requeue_request then deleted the quote, draft and
--       pricing receipts. Now 'sending' is left only via finalize_send: ok → 'sent' (allow_sent, as
--       before); a definite pre-send failure → 'awaiting_review' under its own one-shot setting
--       (allow_send_return) and only while the row is NOT claimed — 0011's at-most-once rule: once
--       claim_for_send has leased a row the mail may have gone out, so it stays claimed-'sending'
--       for the owner to reconcile. Any other move out of 'sending' is owner-only (reconciliation).
--       'sent' is reachable only from 'sending'. requeue_request refuses a request that was ever
--       approved (a user transition into 'sending', or a draft with sent_at): approval evidence is
--       never deleted.
--   #3  send_claimed_at is set once, by claim_for_send on a 'sending' row, and is then frozen (nulling
--       it re-issued the row to claim_for_send — a duplicate send). Only the owner may change it
--       (reconciliation). No row is inserted already claimed.
--   #4  A 'sent' request is final: every column except archived_at is frozen, for every role.
--       tenant_id is immutable on every request (moving it hid a sent request from its tenant).
--
-- Known limit, recorded not fixed (review R2 #2): the service_role key can mint a "reviewer" through
-- the GoTrue admin API (create a user + profile, sign in, approve). Every human-in-the-loop guarantee
-- in 0024–0028 ("only a reviewer's approval starts a send") therefore holds only while the service key
-- stays with the owner. The fix is a dedicated least-privilege worker database role / tenant-scoped
-- worker tokens instead of the service key (roadmap P3). See docs/ASSUMPTIONS.md J1.
--
-- Proof: supabase/tests/review_r2_send_state.sql.

create or replace function public.enforce_sent_via_approve()
returns trigger
language plpgsql
as $$
declare
  v_owner boolean := current_user = (select pg_get_userbyid(c.relowner) from pg_class c where c.oid = tg_relid);
  v_rest  public.quote_requests;
begin
  if tg_op = 'INSERT' then
    if new.status in ('sending', 'sent') then
      raise exception 'quote_requests: a request cannot be created in status % (only a reviewer approval starts a send)', new.status
        using errcode = 'check_violation';
    end if;
    if new.send_claimed_at is not null then
      raise exception 'quote_requests: a request cannot be created already claimed for send'
        using errcode = 'check_violation';
    end if;
    return new;
  end if;

  if new.tenant_id is distinct from old.tenant_id then
    raise exception 'quote_requests.tenant_id is immutable' using errcode = 'check_violation';
  end if;

  -- #4 a sent request is final: only the archive flag may change
  if old.status = 'sent' then
    v_rest := new;
    v_rest.archived_at := old.archived_at;
    if v_rest is distinct from old then
      raise exception 'quote_requests: a sent request is final (only archived_at may change)'
        using errcode = 'check_violation';
    end if;
    return new;
  end if;

  -- #3 the send lease: set once by claim_for_send on a 'sending' row; then frozen (owner reconciles)
  if new.send_claimed_at is distinct from old.send_claimed_at and not v_owner
     and not (old.send_claimed_at is null and old.status = 'sending' and new.status = 'sending') then
    raise exception 'quote_requests.send_claimed_at is set once by claim_for_send and is then frozen'
      using errcode = 'check_violation';
  end if;

  if new.status is distinct from old.status then
    if old.status = 'sending' then
      if new.status = 'sent' then
        if current_setting('quoteagent.allow_sent', true) is distinct from 'on' then
          raise exception 'quote_requests.status -> sent is only allowed via finalize_send()'
            using errcode = 'check_violation';
        end if;
      elsif new.status = 'awaiting_review' then
        if current_setting('quoteagent.allow_send_return', true) is distinct from 'on' then
          raise exception 'quote_requests: sending -> awaiting_review is only allowed via finalize_send()'
            using errcode = 'check_violation';
        end if;
        if old.send_claimed_at is not null then
          raise exception 'quote_requests: a claimed send may have gone out; it stays claimed until the owner reconciles it'
            using errcode = 'check_violation';
        end if;
      elsif not v_owner then
        raise exception 'quote_requests: a sending request leaves sending only via finalize_send() (status sending -> %)', new.status
          using errcode = 'check_violation';
      end if;
    elsif new.status = 'sent' then
      raise exception 'quote_requests.status -> sent is only allowed from sending (status % -> sent)', old.status
        using errcode = 'check_violation';
    elsif new.status = 'sending' and current_setting('quoteagent.allow_sending', true) is distinct from 'on' then
      raise exception 'quote_requests.status -> sending is only allowed via approve_request()'
        using errcode = 'check_violation';
    end if;
  end if;

  if old.status = 'sending' and new.from_email is distinct from old.from_email then
    raise exception 'quote_requests.from_email is frozen once the request is approved (status %)', old.status
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all on function public.enforce_sent_via_approve() from public, anon, authenticated, service_role;

-- finalize_send: ok branch verbatim from 0011; the failure branch only returns an UNCLAIMED row to
-- review, under its own one-shot setting. A claimed row is left as is (returns null).
create or replace function public.finalize_send(p_request_id uuid, p_tenant_id uuid, p_ok boolean)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if p_ok then
    update public.drafts d
       set sent_at = now(), status = 'sent'
      from public.quote_requests q
     where d.request_id = p_request_id and d.tenant_id = p_tenant_id
       and q.id = p_request_id and q.tenant_id = p_tenant_id and q.status = 'sending';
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

-- requeue_request: verbatim from 0026, plus "never a request that was ever approved".
create or replace function public.requeue_request(p_request_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := public.auth_tenant_id(); v_id uuid;
begin
  if v_tenant is null then
    raise exception 'requeue_request: caller has no tenant' using errcode = 'check_violation';
  end if;
  update public.quote_requests q
     set status = 'received', escalation_reason = null, injection_flag = false, archived_at = null,
         send_claimed_at = null, outcome_detail = null, claim_owner = null, claimed_at = null,
         requeue_generation = requeue_generation + 1
   where q.id = p_request_id and q.tenant_id = v_tenant and q.status in ('escalated','error')
     and not exists (select 1 from public.audit_log a
                      where a.request_id = q.id and a.event = 'transition'
                        and a.detail->>'to' = 'sending' and a.actor_type = 'user')
     and not exists (select 1 from public.drafts d where d.request_id = q.id and d.sent_at is not null)
  returning q.id into v_id;
  if not found then
    raise exception 'requeue_request: % not re-runnable (wrong tenant, not escalated/error, or it was approved — approval evidence is kept)', p_request_id
      using errcode = 'check_violation';
  end if;
  delete from public.quotes where request_id = p_request_id and tenant_id = v_tenant;
  delete from public.drafts where request_id = p_request_id and tenant_id = v_tenant;
  delete from public.quote_internals where request_id = p_request_id and tenant_id = v_tenant;
  return v_id;
end; $$;

-- grants: unchanged signatures, re-asserted explicitly (lint: hardening_function_privileges.sql)
revoke all on function public.finalize_send(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.finalize_send(uuid, uuid, boolean) to service_role;
revoke all on function public.requeue_request(uuid) from public, anon, service_role;
grant execute on function public.requeue_request(uuid) to authenticated;
