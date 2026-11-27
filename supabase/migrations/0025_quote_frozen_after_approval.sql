-- 0025 — P1a close-out C1 follow-up: the quote (price receipt) is frozen once its request is approved.
-- 0024 froze the draft and recipient; the quote row (v1 price, v2 price/currency/options, breakdown
-- snapshot, validity, rate-card version) was still rewritable by service_role after approval, so
-- the receipt shown for a sent quote could differ from what the reviewer approved. Once the parent
-- request is 'sending' or 'sent', no column of its quote may change, it cannot be deleted
-- (delete + re-insert would replace it) and no quote can be attached to it. Nothing legitimate
-- writes a quote after approval: persist_run_outcome inserts it while the request is 'processing',
-- requeue_request deletes it only for escalated/error requests. Same pattern as
-- freeze_approved_draft (0024): SECURITY DEFINER so the parent lookup never depends on the caller's
-- RLS; FOR SHARE waits for an in-flight approval; a cascade delete of the parent is unaffected.
-- Proof: supabase/tests/closeout_quote_freeze.sql.
--
-- Not changed here: service_role keeps INSERT on audit_log. evals/web-usage.ts seeds audit rows
-- directly with the service key, so revoking it would break that live eval (decision deferred).
create or replace function public.freeze_approved_quote()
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
      raise exception 'quotes: the quote of a % request is frozen', v_status
        using errcode = 'check_violation';
    end if;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  if tg_op = 'INSERT' or new.request_id is distinct from old.request_id then
    select q.status into v_status from public.quote_requests q where q.id = new.request_id for share;
    if v_status in ('sending', 'sent') then
      raise exception 'quotes: cannot attach a quote to a % request', v_status
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.freeze_approved_quote() from public, anon, authenticated, service_role;

drop trigger if exists quotes_frozen_after_approval on public.quotes;
create trigger quotes_frozen_after_approval
  before insert or update or delete on public.quotes
  for each row execute function public.freeze_approved_quote();
