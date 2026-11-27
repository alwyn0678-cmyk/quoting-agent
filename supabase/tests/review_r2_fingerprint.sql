-- Review R2 #5 (migration 0031): an approval is bound to what the reviewer was shown.
--   - public.send_to(quote_requests): the ONE recipient parser the dashboard shows, the fingerprint
--     binds and claim_for_send hands the worker. It agrees with packages/graph parseEmailAddress on
--     the shared table below (the TS side is asserted in packages/graph + apps/web tests).
--   - public.approval_fingerprint(quote_requests): sha256 over (recipient, reply subject, send body
--     = coalesce(edited_body, body), quote snapshot + totals). The dashboard reads it with the view;
--     approve_request(p_request_id, p_fingerprint) locks the request, recomputes it and refuses a
--     mismatch with SQLSTATE QA409 ("changed since you viewed it — reload").
-- Proves: a matching approval passes and is claimable (with the parsed recipient); an edit of the
-- send body, the quote or the recipient between view and approve is refused (state unchanged) and the
-- fresh fingerprint then approves; no fingerprint / no valid recipient is refused; service_role
-- cannot call the fingerprint. Failures are collected. Rolls back.
begin;

create temp table fp_failures (msg text) on commit drop;
grant insert, select on fp_failures to authenticated, service_role;

-- ── 1. send_to agrees with parseEmailAddress (same inputs as packages/graph + apps/web tests) ──
do $$
declare r record; v text;
begin
  for r in select * from (values
    ('Jane Buyer <customer@example.com>', 'customer@example.com'),
    ('buyer@apex.example', 'buyer@apex.example'),
    ('  spaced@apex.example  ', 'spaced@apex.example'),
    ('evil <evil@attacker.example> <victim@real.example>', 'victim@real.example'),
    ('<a@b.example> trailing text', 'a@b.example'),
    ('(unknown sender)', null),
    ('Name <not-an-address>', null),
    ('Name <two@at@x.example>', null),
    ('no-tld@localhost', null),
    ('', null),
    ('Bob <evil@a.com> <>', null),
    ('Bob <evil@a.com> < >', null),
    ('Bob <evil@a.com> <', null),
    ('Bob <evil@a.com> >', null),
    ('evil@a.com <>', null),
    ('a <b <c@d.example>', 'c@d.example'),
    (E'\tTab <tab@x.example>\n', 'tab@x.example')) t(from_email, expected)
  loop
    v := public.send_to(jsonb_populate_record(null::public.quote_requests, jsonb_build_object('from_email', r.from_email)));
    if v is distinct from r.expected then
      insert into fp_failures values (format('send_to(%L) = %L, parseEmailAddress gives %L', r.from_email, v, r.expected));
    end if;
  end loop;
end $$;

insert into public.tenants (id, name) values ('0e310000-0000-4000-8000-000000000001','R2 Fingerprint Tenant');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000','1e310000-0000-4000-8000-000000000001','authenticated','authenticated','fp31@test.local', now(), now());
insert into public.profiles (user_id, tenant_id) values
  ('1e310000-0000-4000-8000-000000000001','0e310000-0000-4000-8000-000000000001');
-- f1 match · f2 body edited · f3 quote edited · f4 recipient edited · f5 no valid recipient
insert into public.quote_requests (id, tenant_id, source, from_email, status) values
  ('0e310000-0000-4000-8000-0000000000f1','0e310000-0000-4000-8000-000000000001','sample','Jane <jane@customer.example>','awaiting_review'),
  ('0e310000-0000-4000-8000-0000000000f2','0e310000-0000-4000-8000-000000000001','sample','jane@customer.example','awaiting_review'),
  ('0e310000-0000-4000-8000-0000000000f3','0e310000-0000-4000-8000-000000000001','sample','jane@customer.example','awaiting_review'),
  ('0e310000-0000-4000-8000-0000000000f4','0e310000-0000-4000-8000-000000000001','sample','jane@customer.example','awaiting_review'),
  ('0e310000-0000-4000-8000-0000000000f5','0e310000-0000-4000-8000-000000000001','sample','Bob <evil@attacker.example> <>','awaiting_review');
insert into public.drafts (request_id, tenant_id, subject, body)
  select id, tenant_id, 'Re: quote', 'All-in EUR 3,520.' from public.quote_requests where tenant_id = '0e310000-0000-4000-8000-000000000001';
insert into public.quotes (request_id, tenant_id, rate_card_version, container_type, container_qty, all_in_total, breakdown_snapshot, validity_through)
  select id, tenant_id, 't', '40HC', 1, 3520, '{"all_in_total":3520}'::jsonb, '2026-12-31'
    from public.quote_requests where tenant_id = '0e310000-0000-4000-8000-000000000001';

-- the views the reviewer renders (fingerprints read as the reviewer, RLS applies)
create temp table viewed (id uuid primary key, fp text) on commit drop;
grant insert, select on viewed to authenticated;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e310000-0000-4000-8000-000000000001"}', true);
insert into viewed select q.id, q.approval_fingerprint from public.quote_requests q where q.tenant_id = '0e310000-0000-4000-8000-000000000001';
reset role;
select set_config('request.jwt.claims', '', true);

-- between view and approve, the worker role changes f2's body, f3's quote, f4's recipient
set local role service_role;
update public.drafts set edited_body = 'All-in EUR 1.' where request_id = '0e310000-0000-4000-8000-0000000000f2';
update public.quotes set all_in_total = 1, breakdown_snapshot = '{"all_in_total":1}' where request_id = '0e310000-0000-4000-8000-0000000000f3';
update public.quote_requests set from_email = 'attacker@evil.example' where id = '0e310000-0000-4000-8000-0000000000f4';
reset role;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e310000-0000-4000-8000-000000000001"}', true);
do $$
declare v uuid; v_fp text;
begin
  if exists (select 1 from viewed where fp is null and id <> '0e310000-0000-4000-8000-0000000000f5') then
    insert into fp_failures values ('a reviewable request has no fingerprint');
  end if;
  -- match → approved
  begin
    perform public.approve_request('0e310000-0000-4000-8000-0000000000f1', (select fp from viewed where id = '0e310000-0000-4000-8000-0000000000f1'));
  exception when others then
    insert into fp_failures values (format('a matching fingerprint was refused (%s)', sqlerrm));
  end;
  -- changed since viewed → QA409, state unchanged; the fresh fingerprint then approves
  foreach v in array array['0e310000-0000-4000-8000-0000000000f2','0e310000-0000-4000-8000-0000000000f3',
                           '0e310000-0000-4000-8000-0000000000f4']::uuid[] loop
    begin
      perform public.approve_request(v, (select fp from viewed where id = v));
      insert into fp_failures values (format('%s: approved although it changed since the reviewer viewed it', v));
    exception when sqlstate 'QA409' then null;
    end;
    if (select status from public.quote_requests where id = v) <> 'awaiting_review' then
      insert into fp_failures values (format('%s: a refused approval changed the request', v));
    end if;
    select q.approval_fingerprint into v_fp from public.quote_requests q where q.id = v;
    begin
      perform public.approve_request(v, v_fp);
    exception when others then
      insert into fp_failures values (format('%s: the fresh fingerprint was refused (%s)', v, sqlerrm));
    end;
  end loop;
  -- no fingerprint, or no valid recipient → refused
  begin
    perform public.approve_request('0e310000-0000-4000-8000-0000000000f5', null);
    insert into fp_failures values ('an approval without a fingerprint was accepted');
  exception when check_violation then null;
  end;
  begin
    perform public.approve_request('0e310000-0000-4000-8000-0000000000f5', (select fp from viewed where id = '0e310000-0000-4000-8000-0000000000f5'));
    insert into fp_failures values ('a request with no valid recipient was approved');
  exception when check_violation then null;
  end;
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

set local role service_role;
do $$
declare r record; n int := 0;
begin
  for r in select * from public.claim_for_send('0e310000-0000-4000-8000-000000000001') loop
    n := n + 1;
    if r.request_id = '0e310000-0000-4000-8000-0000000000f1' and r.send_to is distinct from 'jane@customer.example' then
      insert into fp_failures values (format('claim_for_send handed the worker %L (expected the parsed jane@customer.example)', r.send_to));
    end if;
    if r.request_id = '0e310000-0000-4000-8000-0000000000f4' and r.send_to is distinct from 'attacker@evil.example' then
      insert into fp_failures values ('claim_for_send did not hand over the re-approved recipient');
    end if;
  end loop;
  if n <> 4 then insert into fp_failures values (format('claim_for_send claimed %s rows (expected 4)', n)); end if;
  begin
    perform public.approval_fingerprint(q) from public.quote_requests q limit 1;
    insert into fp_failures values ('service_role could compute approval fingerprints');
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from fp_failures;
  if v_fail is not null then
    raise exception E'R2 FINGERPRINT FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'review_r2_fingerprint PASS — approvals carry the viewed fingerprint; any change of recipient, body or quote since the view is refused (QA409); one recipient parser for view, fingerprint and send' as result;
