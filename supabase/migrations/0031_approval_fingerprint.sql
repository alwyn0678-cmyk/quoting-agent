-- 0031 — review R2 #5: an approval is bound to exactly what the reviewer was shown.
-- approve_request(p_request_id) approved whatever the request held at that moment; a draft, quote or
-- recipient changed between the dashboard render and the click (by the worker role, or by a re-run)
-- was approved — and sent — unseen. Now:
--   * public.send_to(quote_requests) — the ONE recipient parser (SQL mirror of packages/graph
--     parseEmailAddress, fail-closed per review R2 #10). The dashboard reads it as a computed column,
--     the fingerprint binds it, and claim_for_send hands it to the worker — so what is shown, what is
--     approved and where the mail goes cannot disagree.
--   * public.approval_fingerprint(quote_requests) — sha256 over (recipient, reply subject, send body =
--     coalesce(edited_body, body), the quote's snapshot and totals), computed in SQL only. The
--     dashboard selects it with the view it renders and posts it back with the approval.
--   * approve_request(p_request_id, p_fingerprint) locks the request, recomputes the fingerprint and
--     refuses a mismatch with SQLSTATE QA409 ("changed since you viewed it — reload"). It also
--     refuses a request with no valid recipient. The old one-argument signature is dropped.
-- Concurrency: the 0024/0025 freeze triggers take FOR SHARE on the parent request for every draft
-- or quote write, so the FOR UPDATE lock taken here waits for any in-flight edit to commit; the
-- fingerprint is then recomputed in a later statement (a fresh snapshot sees that edit), and any edit
-- that starts after the lock waits for this approval and is then refused as frozen.
-- Proof: supabase/tests/review_r2_fingerprint.sql.

create or replace function public.send_to(q public.quote_requests)
returns text
language sql
immutable
as $$
  select case
           when s.m is not null then
             case when s.last_group ~ '^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$' then s.last_group end
           when coalesce(q.from_email, '') ~ '[<>]' then null
           when s.bare ~ '^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$' then s.bare
         end
    from (select m,
                 regexp_replace(m[2], '^\s+|\s+$', '', 'g') as last_group,
                 regexp_replace(coalesce(q.from_email, ''), '^\s+|\s+$', '', 'g') as bare
            -- the LAST <...> group, followed by no further < or > (else: fail closed)
            from (select regexp_match(q.from_email, '^(.*)<([^<>]*)>([^<>]*)$') as m) x) s
$$;

create or replace function public.approval_fingerprint(q public.quote_requests)
returns text
language sql
stable
security invoker
set search_path = public
as $$
  select encode(sha256(convert_to(jsonb_build_object(
           'v', 1,
           'to', public.send_to(q),
           'subject', d.subject,
           'body', coalesce(d.edited_body, d.body),
           'quote', jsonb_build_object(
             'version', k.quote_version, 'snapshot', k.breakdown_snapshot,
             'all_in_total', k.all_in_total, 'total_minor', k.total_minor, 'currency', k.currency,
             'option_count', k.option_count, 'validity_through', k.validity_through))::text, 'UTF8')), 'hex')
    from public.drafts d
    join public.quotes k on k.request_id = d.request_id and k.tenant_id = d.tenant_id
   where d.request_id = q.id and d.tenant_id = q.tenant_id
$$;

drop function if exists public.approve_request(uuid);
create function public.approve_request(p_request_id uuid, p_fingerprint text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := public.auth_tenant_id(); v_id uuid; v_fp text; v_found boolean;
begin
  if auth.uid() is null then
    raise exception 'approve_request: only an authenticated reviewer can approve' using errcode = 'check_violation';
  end if;
  if v_tenant is null then
    raise exception 'approve_request: caller has no tenant' using errcode = 'check_violation';
  end if;
  if p_fingerprint is null or length(p_fingerprint) = 0 then
    raise exception 'approve_request: an approval must carry the fingerprint of the view the reviewer saw'
      using errcode = 'check_violation';
  end if;

  perform 1 from public.quote_requests q where q.id = p_request_id and q.tenant_id = v_tenant for update;
  v_found := found;
  select public.approval_fingerprint(q) into v_fp
    from public.quote_requests q where q.id = p_request_id and q.tenant_id = v_tenant;
  if v_found and v_fp is distinct from p_fingerprint then
    raise exception 'approve_request: % changed since you viewed it — reload and review it again', p_request_id
      using errcode = 'QA409';
  end if;

  perform set_config('quoteagent.allow_sending', 'on', true);
  update public.quote_requests q
     set status = 'sending'
   where q.id = p_request_id and q.tenant_id = v_tenant and q.status = 'awaiting_review'
     and public.send_to(q) is not null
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
    raise exception 'approve_request: % is not approvable by caller (wrong tenant, not awaiting_review, no draft, no readable quote, or no valid recipient)', p_request_id
      using errcode = 'check_violation';
  end if;
  return v_id;
end; $$;

-- claim_for_send: verbatim from 0024 §3, plus the parsed recipient (send_to) for the worker.
drop function if exists public.claim_for_send(uuid, int);
create function public.claim_for_send(p_tenant_id uuid, p_limit int default 50)
returns table(request_id uuid, from_email text, send_to text, subject text, body text)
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
    returning q.id, q.from_email, public.send_to(q) as send_to
  )
  select c.id, c.from_email, c.send_to, d.subject, coalesce(d.edited_body, d.body)
    from claimed c
    join public.drafts d on d.request_id = c.id and d.tenant_id = p_tenant_id;
end; $$;

-- grants (lint: hardening_function_privileges.sql)
revoke all on function public.send_to(public.quote_requests) from public, anon, service_role;
grant execute on function public.send_to(public.quote_requests) to authenticated;
revoke all on function public.approval_fingerprint(public.quote_requests) from public, anon, service_role;
grant execute on function public.approval_fingerprint(public.quote_requests) to authenticated;
revoke all on function public.approve_request(uuid, text) from public, anon, service_role;
grant execute on function public.approve_request(uuid, text) to authenticated;
revoke all on function public.claim_for_send(uuid, int) from public, anon, authenticated;
grant execute on function public.claim_for_send(uuid, int) to service_role;
