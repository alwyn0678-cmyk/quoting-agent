-- Dashboard Stage 5 (migration 0045): the team, invitations and their binding to an account.
-- Proves:
--   * owner-only acts: begin / resend / revoke an invitation, set a role, remove / restore a member refuse no session
--     (QA401), a reviewer, a viewer and an account with no company (QA403); team_overview refuses no session and no company;
--   * roles: an owner changes a member's role (audited by 0040's trigger, actor the owner); the same role writes nothing;
--     an unknown role is 22023; another company's member or an unknown id is QA404; the LAST active owner cannot be
--     demoted or removed (QA409 hint last_owner); with a second owner they can; a demoted owner is refused on their very
--     next call (the role is read per request — no stale session);
--   * removal is reversible and immediate: a removed member's auth_tenant_id() and auth_role() are null, they read no
--     request (RLS), team_overview and every RPC refuse them; their Auth sessions are deleted; both moves are audited;
--     removing or restoring twice changes nothing; a removed member's role cannot be changed (QA409 removed_member);
--   * invitations: the address is normalised by one rule (a shared case table with apps/web team.ts); a new invitation is
--     recorded once per (company, address) — the same address and role again is the same invitation, resent (after the
--     60 s cooldown; QA429 cooldown inside it); another role is QA409 invitation_pending; a member's address QA409
--     already_member, a removed member's removed_member; another company's member, an account with no company and an
--     address another company has an open invitation for are ONE generic QA422 not_invitable (no company is named); the
--     company's hourly cap (20 sends) and open cap (50) are QA429; resend refuses unknown / other companies' ids (QA404) and
--     revoked / expired / accepted invitations (QA410 with the state as hint); revoke is idempotent; every send, resend and
--     revoke is an audit row;
--   * binding, database-side: an account Auth creates FOR an invite (invited_at set) is linked to the open invitation of its
--     address; on its first confirmation it gets the invitation's company and role — never what its user_metadata claims;
--     an account created any other way (a sign-up, an admin createUser) with an invited address is never linked or bound;
--     a revoked or expired invitation, or an address changed before confirmation, binds nothing; a never-confirmed invitee
--     whose invitation was revoked can be invited again (re-linked); the triggers never block Auth's write;
--   * team_overview: allowlisted keys; members of the caller's company only; owners also see removed members and the open
--     invitations, reviewers and viewers neither;
--   * access: member_invitations has RLS on and no API privilege; the RPCs are SECURITY DEFINER with a pinned search_path;
--     the two auth.users triggers exist;
--   * revoking kills the emailed link: the never-confirmed account the invite created is deleted (a late click signs
--     nobody in; the address is invitable again); an account that confirmed, or that has a company, is never deleted;
--   * audit rows of invitations name the invitation and the role, never the invitee's address (members read audit_log);
--     begin_invitation returns the company's name (plain text only) and the inviter for the email's words;
--   * every team act takes the company's lock BEFORE reading the caller's role (team_owner, VOLATILE);
--   * every guard has teeth: each is mutated away in turn and the check above it must then fail — 26 runs.
-- Failures are collected and raised together. Rolls back.
begin;

create temp table tm_failures (msg text) on commit drop;
create temp table tm_seen (k text primary key, v jsonb) on commit drop;
create temp table mut_orig (fn regprocedure primary key, def text) on commit drop;
create temp table mut_runs (guard text primary key, caught boolean) on commit drop;
grant insert, select, update, delete on tm_failures, tm_seen, mut_runs to authenticated, anon, service_role;

insert into public.tenants (id, name) values
  ('0e450000-0000-4000-8000-0000000000a1', 'Team Tenant A'),
  ('0e450000-0000-4000-8000-0000000000b1', 'Other Company B');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, email_confirmed_at, last_sign_in_at, raw_user_meta_data) values
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'owner-a@test.local', now() - interval '30 days', now(), now(), now() - interval '2 hours', '{"full_name": "Owner A"}'),
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000a2', 'authenticated', 'authenticated', 'reviewer-a@test.local', now() - interval '20 days', now(), now(), null, '{"name": "Reviewer\u0007 A"}'),
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000a3', 'authenticated', 'authenticated', 'viewer-a@test.local', now() - interval '10 days', now(), now(), null, '{"phone_secret": "x"}'),
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000b1', 'authenticated', 'authenticated', 'owner-b@test.local', now(), now(), now(), null, '{}'),
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000b2', 'authenticated', 'authenticated', 'member-b@test.local', now(), now(), now(), null, '{}'),
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000c1', 'authenticated', 'authenticated', 'nobody@test.local', now(), now(), now(), null, '{}');
-- a member of B whose account was created for an invite and never confirmed (owner SQL bound it): still B's member
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, invited_at) values
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000b3', 'authenticated', 'authenticated', 'unconfirmed-b@test.local', now(), now(), now());
insert into public.profiles (user_id, tenant_id, role, joined_at) values
  ('1e450000-0000-4000-8000-0000000000a1', '0e450000-0000-4000-8000-0000000000a1', 'owner', null),
  ('1e450000-0000-4000-8000-0000000000a2', '0e450000-0000-4000-8000-0000000000a1', 'reviewer', now() - interval '19 days'),
  ('1e450000-0000-4000-8000-0000000000a3', '0e450000-0000-4000-8000-0000000000a1', 'viewer', now() - interval '9 days'),
  ('1e450000-0000-4000-8000-0000000000b1', '0e450000-0000-4000-8000-0000000000b1', 'owner', now()),
  ('1e450000-0000-4000-8000-0000000000b2', '0e450000-0000-4000-8000-0000000000b1', 'reviewer', now()),
  ('1e450000-0000-4000-8000-0000000000b3', '0e450000-0000-4000-8000-0000000000b1', 'viewer', now());
insert into public.quote_requests (id, tenant_id, source, from_email, subject, body, status) values
  ('0c450000-0000-4000-8000-0000000000a1', '0e450000-0000-4000-8000-0000000000a1', 'sample', 'customer@example.com', 'Team A request', 'body', 'awaiting_review');
-- the viewer's live session
insert into auth.sessions (id, user_id, created_at) values ('5e550000-0000-4000-8000-0000000000a3', '1e450000-0000-4000-8000-0000000000a3', now());

-- ── helpers ──
create function pg_temp.refused(p_sql text, p_state text, p_hint text default null) returns text language plpgsql as $f$
declare v_hint text;
begin
  execute p_sql;
  return format('%s was not refused (expected %s)', p_sql, p_state);
exception when others then
  get stacked diagnostics v_hint = pg_exception_hint;
  if sqlstate = p_state and (p_hint is null or v_hint = p_hint) then return null; end if;
  return format('%s raised %s %s hint %s (expected %s %s)', p_sql, sqlstate, sqlerrm, coalesce(v_hint, '-'), p_state, coalesce(p_hint, ''));
end $f$;
-- Run a statement as a user (their JWT claims), returning its jsonb result.
create function pg_temp.as_user(p_sub text, p_sql text) returns jsonb language plpgsql as $f$
declare v jsonb;
begin
  set local role authenticated;
  perform set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', p_sub), true);
  execute p_sql into v;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v;
exception when others then
  reset role;
  perform set_config('request.jwt.claims', '', true);
  raise;
end $f$;
-- A refusal check as a user.
create function pg_temp.refused_as(p_sub text, p_sql text, p_state text, p_hint text default null) returns text language plpgsql as $f$
declare v text;
begin
  set local role authenticated;
  perform set_config('request.jwt.claims', case when p_sub is null then '' else format('{"sub":"%s","role":"authenticated"}', p_sub) end, true);
  v := pg_temp.refused(p_sql, p_state, p_hint);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v;
end $f$;
create function pg_temp.fail(p_msg text) returns void language sql as $f$ insert into tm_failures values (p_msg) $f$;
create function pg_temp.check(p_ok boolean, p_msg text) returns void language plpgsql as $f$
begin
  if not coalesce(p_ok, false) then insert into tm_failures values (p_msg); end if;
end $f$;

-- ── 1. the address rule: one case table, shared with apps/web src/lib/team.ts (team.test.ts reads it) ──
-- $cases$ input → normalised | null $cases$
create temp table tm_email_cases (input text, expected text);
insert into tm_email_cases values
  ('  New.Person@Example.TEST ', 'new.person@example.test'),
  ('jane+quotes@acme.example', 'jane+quotes@acme.example'),
  (E'\tops@sub.acme.example\n', 'ops@sub.acme.example'),
  ('o''brien@acme.example', 'o''brien@acme.example'),
  ('a@b.test', 'a@b.test'),
  ('x@xn--bcher-kva.example', 'x@xn--bcher-kva.example'),
  ('', null),
  ('no-at-sign', null),
  ('a@b', null),
  ('a b@c.example', null),
  ('<x@y.example>', null),
  ('Jane <jane@acme.example>', null),
  ('ü@x.example', null),
  ('x@bücher.example', null),
  ('a@@b.example', null),
  ('.a@b.example', null),
  ('a.@b.example', null),
  ('a..b@c.example', null),
  ('a@-b.example', null),
  ('a@b-.example', null),
  ('a@b.example.', null),
  ('a@b..example', null),
  ('a@b.c', null),
  ('a@b.0c', null),
  ('ops@sub-1.xn--bcher-kva.example', 'ops@sub-1.xn--bcher-kva.example'),
  ('ab@c', null);
-- $end-cases$
insert into tm_email_cases values (repeat('a', 64) || '@' || repeat('b', 63) || '.' || repeat('c', 63) || '.' || repeat('d', 59) || '.ex', null); -- 255 characters
insert into tm_email_cases values (repeat('a', 64) || '@' || repeat('b', 63) || '.' || repeat('c', 63) || '.' || repeat('d', 58) || '.ex',
                                   repeat('a', 64) || '@' || repeat('b', 63) || '.' || repeat('c', 63) || '.' || repeat('d', 58) || '.ex'); -- 254
select pg_temp.fail(format('invitation_email(%L) = %L, expected %L', input, public.invitation_email(input), expected))
  from tm_email_cases where public.invitation_email(input) is distinct from expected;

-- ── 2. who may act ──
select pg_temp.fail(m) from (values
  (pg_temp.refused_as(null, 'select public.begin_invitation(''x@new.example'', ''viewer'')', 'QA401')),
  (pg_temp.refused_as(null, 'select public.resend_invitation(gen_random_uuid())', 'QA401')),
  (pg_temp.refused_as(null, 'select public.revoke_invitation(gen_random_uuid())', 'QA401')),
  (pg_temp.refused_as(null, 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000a2'', ''viewer'')', 'QA401')),
  (pg_temp.refused_as(null, 'select public.remove_member(''1e450000-0000-4000-8000-0000000000a2'')', 'QA401')),
  (pg_temp.refused_as(null, 'select public.restore_member(''1e450000-0000-4000-8000-0000000000a2'')', 'QA401')),
  (pg_temp.refused_as(null, 'select public.team_overview()', 'QA401')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a2', 'select public.begin_invitation(''x@new.example'', ''viewer'')', 'QA403')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a3', 'select public.begin_invitation(''x@new.example'', ''viewer'')', 'QA403')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000c1', 'select public.begin_invitation(''x@new.example'', ''viewer'')', 'QA403')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a2', 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000a3'', ''owner'')', 'QA403')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a3', 'select public.remove_member(''1e450000-0000-4000-8000-0000000000a2'')', 'QA403')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a2', 'select public.restore_member(''1e450000-0000-4000-8000-0000000000a3'')', 'QA403')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a2', 'select public.revoke_invitation(gen_random_uuid())', 'QA403')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a3', 'select public.resend_invitation(gen_random_uuid())', 'QA403')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000c1', 'select public.team_overview()', 'QA403'))
) t(m) where m is not null;

-- ── 3. the team page's read ──
create function pg_temp.overview_shape(v jsonb, p_owner boolean) returns text language plpgsql as $f$
declare k text; m jsonb; i jsonb;
begin
  if (select array_agg(x order by x) from jsonb_object_keys(v) x) <> array['invitations', 'limits', 'members', 'owners', 'you'] then
    return format('team_overview keys %s', (select array_agg(x order by x) from jsonb_object_keys(v) x));
  end if;
  for m in select * from jsonb_array_elements(v -> 'members') loop
    if (select array_agg(x order by x) from jsonb_object_keys(m) x)
       <> array['email', 'joined_at', 'joined_known', 'last_sign_in_at', 'name', 'removed_at', 'role', 'user_id', 'you'] then
      return format('a member carries keys %s', (select array_agg(x order by x) from jsonb_object_keys(m) x));
    end if;
    if m::text like '%phone_secret%' or m::text like '%test.local%' and m ->> 'email' not like '%-a@test.local' then
      return format('a member leaks %s', m);
    end if;
  end loop;
  if p_owner then
    if jsonb_typeof(v -> 'invitations') <> 'array' then return 'an owner gets no invitations'; end if;
    for i in select * from jsonb_array_elements(v -> 'invitations') loop
      if (select array_agg(x order by x) from jsonb_object_keys(i) x)
         <> array['created_at', 'email', 'expires_at', 'id', 'invited_by_email', 'last_sent_at', 'role', 'send_count', 'state'] then
        return format('an invitation carries keys %s', (select array_agg(x order by x) from jsonb_object_keys(i) x));
      end if;
    end loop;
  elsif v -> 'invitations' <> 'null'::jsonb then
    return 'a non-owner sees the invitations';
  end if;
  if v::text like '%Other Company B%' or v::text like '%-b@test.local%' then return 'another company''s member leaks into the team'; end if;
  return null;
end $f$;
insert into tm_seen values ('ov_owner', pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.team_overview()'));
insert into tm_seen values ('ov_viewer', pg_temp.as_user('1e450000-0000-4000-8000-0000000000a3', 'select public.team_overview()'));
select pg_temp.fail('owner overview: ' || pg_temp.overview_shape(v, true)) from tm_seen where k = 'ov_owner' and pg_temp.overview_shape(v, true) is not null;
select pg_temp.fail('viewer overview: ' || pg_temp.overview_shape(v, false)) from tm_seen where k = 'ov_viewer' and pg_temp.overview_shape(v, false) is not null;
select pg_temp.check(
  (v -> 'members' -> 0 ->> 'email') = 'owner-a@test.local' and (v -> 'members' -> 0 ->> 'name') = 'Owner A' and (v -> 'members' -> 0 -> 'you') = 'true'
  and (v -> 'members' -> 0 -> 'joined_known') = 'false' and (v -> 'members' -> 0 ->> 'joined_at')::timestamptz < now() - interval '29 days'
  and (v -> 'members' -> 0 ->> 'last_sign_in_at') is not null
  and (v -> 'members' -> 1 ->> 'email') = 'reviewer-a@test.local' and (v -> 'members' -> 1 ->> 'name') = 'Reviewer A'
  and (v -> 'members' -> 1 -> 'joined_known') = 'true' and (v -> 'members' -> 2 ->> 'role') = 'viewer' and (v -> 'members' -> 2 -> 'name') = 'null'
  and jsonb_array_length(v -> 'members') = 3 and (v ->> 'owners')::int = 1 and v -> 'you' ->> 'role' = 'owner',
  format('owner overview members: %s', v)) from tm_seen where k = 'ov_owner';

-- ── 4. roles ──
insert into tm_seen values ('role_1', pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000a2'', ''viewer'')'));
select pg_temp.check(v ->> 'changed' = 'true' and v ->> 'role' = 'viewer', format('set_member_role: %s', v)) from tm_seen where k = 'role_1';
select pg_temp.check((select role from public.profiles where user_id = '1e450000-0000-4000-8000-0000000000a2') = 'viewer', 'the role did not change');
select pg_temp.check(exists (select 1 from public.audit_log a where a.tenant_id = '0e450000-0000-4000-8000-0000000000a1' and a.event = 'profile_role_changed'
                              and a.actor_uid = '1e450000-0000-4000-8000-0000000000a1' and a.actor_email = 'owner-a@test.local'
                              and a.detail = '{"user_id": "1e450000-0000-4000-8000-0000000000a2", "from": "reviewer", "to": "viewer"}'::jsonb),
                     'the role change has no audit row naming the owner');
-- takes effect on the member's next call: as a viewer they can no longer approve
select pg_temp.fail(m) from (values
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a2', 'select public.approve_request(''0c450000-0000-4000-8000-0000000000a1'', ''x'')', 'QA403'))) t(m) where m is not null;
insert into tm_seen values ('role_same', pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000a2'', ''viewer'')'));
select pg_temp.check(v ->> 'changed' = 'false', format('the same role changed something: %s', v)) from tm_seen where k = 'role_same';
select pg_temp.check((select count(*) from public.audit_log a where a.tenant_id = '0e450000-0000-4000-8000-0000000000a1' and a.event = 'profile_role_changed') = 1,
                     'setting the same role wrote an audit row');
select pg_temp.fail(m) from (values
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000a2'', ''admin'')', '22023')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000a2'', null)', '22023')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000b2'', ''viewer'')', 'QA404')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.set_member_role(gen_random_uuid(), ''viewer'')', 'QA404')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.remove_member(''1e450000-0000-4000-8000-0000000000b2'')', 'QA404')),
  -- the last owner
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000a1'', ''reviewer'')', 'QA409', 'last_owner')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.remove_member(''1e450000-0000-4000-8000-0000000000a1'')', 'QA409', 'last_owner'))
) t(m) where m is not null;
select pg_temp.check((select role from public.profiles where user_id = '1e450000-0000-4000-8000-0000000000a1') = 'owner', 'the last owner was demoted');
-- with a second owner, the first may step down; then the second is the last
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000a2'', ''owner'')');
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000a1'', ''reviewer'')');
select pg_temp.check((select role from public.profiles where user_id = '1e450000-0000-4000-8000-0000000000a1') = 'reviewer', 'an owner with a co-owner could not step down');
-- no stale session: the former owner is refused on the next call
select pg_temp.fail(m) from (values
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''x@new.example'', ''viewer'')', 'QA403')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a2', 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000a2'', ''viewer'')', 'QA409', 'last_owner'))
) t(m) where m is not null;
-- back to the fixture: A owner, a2 reviewer
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a2', 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000a1'', ''owner'')');
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000a2'', ''reviewer'')');
select pg_temp.check((select string_agg(role::text, ',' order by user_id) from public.profiles where tenant_id = '0e450000-0000-4000-8000-0000000000a1') = 'owner,reviewer,viewer',
                     'the fixture roles were not restored');

-- ── 5. removal ──
insert into tm_seen values ('remove', pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.remove_member(''1e450000-0000-4000-8000-0000000000a3'')'));
select pg_temp.check(v = '{"user_id": "1e450000-0000-4000-8000-0000000000a3", "removed": true, "changed": true, "sessions_revoked": true}'::jsonb, format('remove_member: %s', v))
  from tm_seen where k = 'remove';
select pg_temp.check(not exists (select 1 from auth.sessions where user_id = '1e450000-0000-4000-8000-0000000000a3'), 'the removed member''s session survived');
select pg_temp.check(exists (select 1 from public.audit_log a where a.event = 'member_removed' and a.tenant_id = '0e450000-0000-4000-8000-0000000000a1'
                              and a.actor_uid = '1e450000-0000-4000-8000-0000000000a1' and a.detail ->> 'user_id' = '1e450000-0000-4000-8000-0000000000a3'),
                     'the removal has no audit row');
-- the removed member, on their next request: no company, no role, no rows, every read refused
select pg_temp.check(pg_temp.as_user('1e450000-0000-4000-8000-0000000000a3',
  'select jsonb_build_object(''t'', public.auth_tenant_id(), ''r'', public.auth_role(), ''n'', (select count(*) from public.quote_requests))')
  = '{"t": null, "r": null, "n": 0}'::jsonb, 'a removed member still has a company, a role or rows');
select pg_temp.fail(m) from (values
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a3', 'select public.team_overview()', 'QA403')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a3', 'select public.overview_kpis(7)', 'QA403')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000a3'', ''reviewer'')', 'QA409', 'removed_member'))
) t(m) where m is not null;
-- the owner still sees them (to restore); the reviewer does not
select pg_temp.check(pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.team_overview()') -> 'members' -> 2 ->> 'removed_at' is not null,
                     'the owner does not see the removed member');
select pg_temp.check(jsonb_array_length(pg_temp.as_user('1e450000-0000-4000-8000-0000000000a2', 'select public.team_overview()') -> 'members') = 2,
                     'a reviewer sees the removed member');
insert into tm_seen values ('remove_again', pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.remove_member(''1e450000-0000-4000-8000-0000000000a3'')'));
select pg_temp.check(v ->> 'changed' = 'false', format('removing twice changed something: %s', v)) from tm_seen where k = 'remove_again';
insert into tm_seen values ('restore', pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.restore_member(''1e450000-0000-4000-8000-0000000000a3'')'));
select pg_temp.check(v ->> 'changed' = 'true', format('restore_member: %s', v)) from tm_seen where k = 'restore';
select pg_temp.check(pg_temp.as_user('1e450000-0000-4000-8000-0000000000a3', 'select jsonb_build_object(''r'', public.auth_role(), ''n'', (select count(*) from public.quote_requests))')
  = '{"r": "viewer", "n": 1}'::jsonb, 'a restored member did not get their access back');
select pg_temp.check(exists (select 1 from public.audit_log a where a.event = 'member_restored' and a.detail ->> 'user_id' = '1e450000-0000-4000-8000-0000000000a3'),
                     'the restore has no audit row');
select pg_temp.check((pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.restore_member(''1e450000-0000-4000-8000-0000000000a3'')') ->> 'changed') = 'false',
                     'restoring an active member changed something');

-- ── 6. invitations ──
insert into tm_seen values ('inv_1', pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''  New.Person@Example.TEST '', ''reviewer'')'));
select pg_temp.check(v ->> 'email' = 'new.person@example.test' and v ->> 'role' = 'reviewer' and v ->> 'created' = 'true' and v ->> 'state' = 'pending'
                     and (v ->> 'expires_at')::timestamptz = now() + interval '7 days'
                     and v ->> 'company' = 'Team Tenant A' and v ->> 'invited_by' = 'owner-a@test.local', format('begin_invitation: %s', v)) from tm_seen where k = 'inv_1';
-- a company name that is not plain text is left out of the email
update public.tenants set name = 'Team <b>A</b>' where id = '0e450000-0000-4000-8000-0000000000a1';
select pg_temp.check(public.invitation_sender('0e450000-0000-4000-8000-0000000000a1', 'x@y.example') = '{"company": null, "invited_by": "x@y.example"}'::jsonb,
                     'a company name with markup reaches the invite email');
update public.tenants set name = 'Team Tenant A' where id = '0e450000-0000-4000-8000-0000000000a1';
select pg_temp.check((select count(*) from public.audit_log a where a.event = 'member_invited' and a.tenant_id = '0e450000-0000-4000-8000-0000000000a1'
                       and a.actor_uid = '1e450000-0000-4000-8000-0000000000a1' and a.detail ->> 'invitation_id' = (select id::text from public.member_invitations where email = 'new.person@example.test' order by created_at desc limit 1)
                       and a.detail = jsonb_build_object('invitation_id', a.detail ->> 'invitation_id', 'role', 'reviewer')) = 1, 'no audit row (without the address) for the invitation');
-- the same address and role again, at once: inside the cooldown
select pg_temp.fail(m) from (values
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''new.person@example.test'', ''reviewer'')', 'QA429', 'cooldown')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''NEW.PERSON@example.test'', ''viewer'')', 'QA409', 'invitation_pending'))
) t(m) where m is not null;
-- a minute later: the same invitation, resent
update public.member_invitations set last_sent_at = now() - interval '61 seconds' where email = 'new.person@example.test';
insert into tm_seen values ('inv_again', pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''new.person@example.test'', ''reviewer'')'));
select pg_temp.check(a.v ->> 'invitation_id' = b.v ->> 'invitation_id' and b.v ->> 'created' = 'false', format('not idempotent: %s then %s', a.v, b.v))
  from tm_seen a, tm_seen b where a.k = 'inv_1' and b.k = 'inv_again';
select pg_temp.check((select count(*) from public.member_invitations where email = 'new.person@example.test') = 1
                     and (select send_count from public.member_invitations where email = 'new.person@example.test') = 2, 'a second invitation row, or the send not counted');
select pg_temp.check(exists (select 1 from public.audit_log a where a.event = 'invitation_resent' and a.detail ->> 'invitation_id' = (select id::text from public.member_invitations where email = 'new.person@example.test' order by created_at desc limit 1)), 'no audit row for the resend');
-- members, other companies, accounts without a company, other companies' open invitations
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000b1', 'select public.begin_invitation(''b-only@new.example'', ''viewer'')');
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.remove_member(''1e450000-0000-4000-8000-0000000000a3'')');
select pg_temp.fail(m) from (values
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''Reviewer-A@test.local'', ''viewer'')', 'QA409', 'already_member')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''viewer-a@test.local'', ''viewer'')', 'QA409', 'removed_member')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''member-b@test.local'', ''viewer'')', 'QA422', 'not_invitable')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''unconfirmed-b@test.local'', ''viewer'')', 'QA422', 'not_invitable')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''nobody@test.local'', ''viewer'')', 'QA422', 'not_invitable')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''b-only@new.example'', ''viewer'')', 'QA422', 'not_invitable')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000b1', 'select public.begin_invitation(''new.person@example.test'', ''reviewer'')', 'QA422', 'not_invitable')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''not an address'', ''viewer'')', '22023')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''x@new.example'', ''admin'')', '22023')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''x@new.example'', null)', '22023'))
) t(m) where m is not null;
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.restore_member(''1e450000-0000-4000-8000-0000000000a3'')');
-- one generic refusal: the message never names the other company
do $$
begin
  perform pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''member-b@test.local'', ''viewer'')');
  perform pg_temp.fail('the other company''s member was invited');
exception when others then
  if sqlerrm like '%Other Company%' or sqlerrm like '%0e450000-0000-4000-8000-0000000000b1%' then
    perform pg_temp.fail(format('the generic refusal names the other company: %s', sqlerrm));
  end if;
end $$;
-- resend and revoke
select pg_temp.fail(m) from (values
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.resend_invitation(gen_random_uuid())', 'QA404')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', format('select public.resend_invitation(%L)', (select id from public.member_invitations where email = 'b-only@new.example')), 'QA404')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', format('select public.revoke_invitation(%L)', (select id from public.member_invitations where email = 'b-only@new.example')), 'QA404')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', format('select public.resend_invitation(%L)', (select id from public.member_invitations where email = 'new.person@example.test')), 'QA429', 'cooldown'))
) t(m) where m is not null;
insert into tm_seen values ('rv_1', pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', format('select public.revoke_invitation(%L)', (select id from public.member_invitations where email = 'new.person@example.test'))));
insert into tm_seen values ('rv_2', pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', format('select public.revoke_invitation(%L)', (select id from public.member_invitations where email = 'new.person@example.test'))));
select pg_temp.check(a.v ->> 'state' = 'revoked' and b.v = a.v, format('revoke: %s then %s', a.v, b.v)) from tm_seen a, tm_seen b where a.k = 'rv_1' and b.k = 'rv_2';
select pg_temp.check((select count(*) from public.audit_log a where a.event = 'invitation_revoked' and a.detail ->> 'invitation_id' = (select id::text from public.member_invitations where email = 'new.person@example.test' order by created_at desc limit 1)) = 1,
                     'revoke: not exactly one audit row');
select pg_temp.fail(m) from (values
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', format('select public.resend_invitation(%L)', (select id from public.member_invitations where email = 'new.person@example.test')), 'QA410', 'revoked'))
) t(m) where m is not null;
-- an expired one
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''late@new.example'', ''viewer'')');
update public.member_invitations set expires_at = now() - interval '1 second', last_sent_at = now() - interval '8 days' where email = 'late@new.example';
select pg_temp.fail(m) from (values
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', format('select public.resend_invitation(%L)', (select id from public.member_invitations where email = 'late@new.example')), 'QA410', 'expired'))
) t(m) where m is not null;
-- ... and its address may be invited afresh (the stale one is closed first)
insert into tm_seen values ('late_again', pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''late@new.example'', ''reviewer'')'));
select pg_temp.check(v ->> 'created' = 'true' and (select state from public.member_invitations where email = 'late@new.example' and role = 'viewer') = 'expired',
                     format('an expired invitation blocked a new one: %s', v)) from tm_seen where k = 'late_again';
-- the owner's view lists it; a reviewer's lists no invitation
select pg_temp.check(jsonb_path_exists(pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.team_overview()'), '$.invitations[*] ? (@.email == "late@new.example" && @.state == "pending")')
                     and not jsonb_path_exists(pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.team_overview()'), '$.invitations[*] ? (@.email == "b-only@new.example")'),
                     'the owner''s invitations are wrong');
-- ── 7. binding ──
-- A invites invitee@new.example as reviewer; Auth creates the account for the invite (invited_at), with user_metadata
-- claiming B's ownership — ignored
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''Invitee@New.Example'', ''reviewer'')');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, invited_at, raw_user_meta_data) values
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000e1', 'authenticated', 'authenticated', 'invitee@new.example', now(), now(), now(),
   '{"tenant_id": "0e450000-0000-4000-8000-0000000000b1", "role": "owner"}');
select pg_temp.check((select user_id from public.member_invitations where email = 'invitee@new.example' and state = 'pending') = '1e450000-0000-4000-8000-0000000000e1',
                     'the invite-created account was not linked');
select pg_temp.check(not exists (select 1 from public.profiles where user_id = '1e450000-0000-4000-8000-0000000000e1'), 'a profile before the invitee confirmed');
update auth.users set email_confirmed_at = now(), last_sign_in_at = now() where id = '1e450000-0000-4000-8000-0000000000e1';
select pg_temp.check((select tenant_id::text || ':' || role from public.profiles where user_id = '1e450000-0000-4000-8000-0000000000e1') = '0e450000-0000-4000-8000-0000000000a1:reviewer'
                     and (select joined_at from public.profiles where user_id = '1e450000-0000-4000-8000-0000000000e1') is not null,
                     'the invitee was not bound to the inviting company with the invited role');
select pg_temp.check((select state from public.member_invitations where email = 'invitee@new.example') = 'accepted', 'the invitation was not accepted');
select pg_temp.check(exists (select 1 from public.audit_log a where a.event = 'invitation_accepted' and a.tenant_id = '0e450000-0000-4000-8000-0000000000a1'
                              and a.actor_uid = '1e450000-0000-4000-8000-0000000000e1' and a.detail ->> 'invitation_id' = (select id::text from public.member_invitations where email = 'invitee@new.example' order by created_at desc limit 1)), 'the acceptance has no audit row');
select pg_temp.check(pg_temp.as_user('1e450000-0000-4000-8000-0000000000e1', 'select to_jsonb(public.auth_role())') = '"reviewer"', 'the invitee has no role');
select pg_temp.fail(m) from (values
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', format('select public.resend_invitation(%L)', (select id from public.member_invitations where email = 'invitee@new.example')), 'QA410', 'accepted')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', format('select public.revoke_invitation(%L)', (select id from public.member_invitations where email = 'invitee@new.example')), 'QA410', 'accepted'))
) t(m) where m is not null;
-- a second confirmation (an email change confirmed later) changes nothing
update auth.users set email_confirmed_at = now() + interval '1 minute' where id = '1e450000-0000-4000-8000-0000000000e1';
select pg_temp.check((select count(*) from public.profiles where user_id = '1e450000-0000-4000-8000-0000000000e1') = 1, 'a second profile');

-- Auth's own order (observed on the local stack): the invite INSERTs the account first and sets invited_at in a
-- following UPDATE — the link must follow that update too
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''two-step@new.example'', ''viewer'')');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000e2', 'authenticated', 'authenticated', 'two-step@new.example', now(), now());
select pg_temp.check((select user_id from public.member_invitations where email = 'two-step@new.example') is null, 'linked before Auth marked the account invited');
update auth.users set invited_at = now() where id = '1e450000-0000-4000-8000-0000000000e2';
select pg_temp.check((select user_id from public.member_invitations where email = 'two-step@new.example') = '1e450000-0000-4000-8000-0000000000e2',
                     'an account Auth marks invited after inserting it (its own order) was not linked');
update auth.users set email_confirmed_at = now() where id = '1e450000-0000-4000-8000-0000000000e2';
select pg_temp.check((select role from public.profiles where user_id = '1e450000-0000-4000-8000-0000000000e2') = 'viewer', 'the two-step invitee was not bound');

-- hijack 1: A invites target@new.example; an account with that address created WITHOUT an invite (a sign-up, an admin
-- createUser) — confirmed at once — is never linked and never bound
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''target@new.example'', ''owner'')');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000f1', 'authenticated', 'authenticated', 'target@new.example', now(), now(), now());
update auth.users set email_confirmed_at = now() + interval '1 second' where id = '1e450000-0000-4000-8000-0000000000f1';
select pg_temp.check(not exists (select 1 from public.profiles where user_id = '1e450000-0000-4000-8000-0000000000f1')
                     and (select user_id from public.member_invitations where email = 'target@new.example' and state = 'pending') is null,
                     'an account not created by the invite was linked or bound');
-- ... and a sign-up that is confirmed later (a confirmation email) is not bound either
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000f2', 'authenticated', 'authenticated', 'target2@new.example', now(), now());
update auth.users set email_confirmed_at = now() where id = '1e450000-0000-4000-8000-0000000000f2';
select pg_temp.check(not exists (select 1 from public.profiles where user_id = '1e450000-0000-4000-8000-0000000000f2'), 'a sign-up got a company');

-- hijack 2: another company cannot open a second invitation for an address A invited (checked in §6), so it cannot race
-- A's invitee into its own company; an invite-created account is bound only to the invitation it was linked to
-- revoked before confirming: nothing
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''revoked@new.example'', ''reviewer'')');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, invited_at) values
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000f3', 'authenticated', 'authenticated', 'revoked@new.example', now(), now(), now());
insert into tm_seen values ('rv_dead', pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', format('select public.revoke_invitation(%L)', (select id from public.member_invitations where email = 'revoked@new.example'))));
select pg_temp.check(v ->> 'link_revoked' = 'true' and not exists (select 1 from auth.users where id = '1e450000-0000-4000-8000-0000000000f3'),
                     format('revoking left the invite-created account (its emailed link still signs in): %s', v)) from tm_seen where k = 'rv_dead';
select pg_temp.check(exists (select 1 from public.audit_log a where a.event = 'invitation_revoked' and a.detail ->> 'link_revoked' = 'true'
                              and a.detail ->> 'invitation_id' = (select id::text from public.member_invitations where email = 'revoked@new.example' order by created_at desc limit 1)), 'the revoke''s audit row does not say the link is dead');
select pg_temp.check(not exists (select 1 from public.audit_log a where a.event in ('member_invited', 'invitation_resent', 'invitation_revoked', 'invitation_accepted') and a.detail ? 'email'
                                   and a.tenant_id in ('0e450000-0000-4000-8000-0000000000a1', '0e450000-0000-4000-8000-0000000000b1')),
                     'an invitation''s audit row carries the invitee''s address (every member reads audit_log)');
-- (the account is gone, so nothing can confirm it into a company)
select pg_temp.check(not exists (select 1 from public.profiles where user_id = '1e450000-0000-4000-8000-0000000000f3'), 'a revoked invitation bound an account');
-- expired before confirming: nothing
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''expired@new.example'', ''reviewer'')');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, invited_at) values
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000f4', 'authenticated', 'authenticated', 'expired@new.example', now(), now(), now());
update public.member_invitations set expires_at = now() - interval '1 second' where email = 'expired@new.example';
update auth.users set email_confirmed_at = now() where id = '1e450000-0000-4000-8000-0000000000f4';
select pg_temp.check(not exists (select 1 from public.profiles where user_id = '1e450000-0000-4000-8000-0000000000f4'), 'an expired invitation bound an account');
-- the address changed before confirming: nothing
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''moved@new.example'', ''reviewer'')');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, invited_at) values
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000f5', 'authenticated', 'authenticated', 'moved@new.example', now(), now(), now());
update auth.users set email = 'someone-else@new.example' where id = '1e450000-0000-4000-8000-0000000000f5';
update auth.users set email_confirmed_at = now() where id = '1e450000-0000-4000-8000-0000000000f5';
select pg_temp.check(not exists (select 1 from public.profiles where user_id = '1e450000-0000-4000-8000-0000000000f5'), 'an account whose address changed was bound');
-- revoking that invitation never deletes the account: it confirmed (it is someone's sign-in now)
insert into tm_seen values ('rv_confirmed', pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', format('select public.revoke_invitation(%L)', (select id from public.member_invitations where email = 'moved@new.example'))));
select pg_temp.check(exists (select 1 from auth.users where id = '1e450000-0000-4000-8000-0000000000f5') and v ->> 'state' = 'revoked',
                     format('a revoke deleted a confirmed account: %s', v)) from tm_seen where k = 'rv_confirmed';
-- re-invited after a revoke: the revoked invitation's account is gone, so any company may invite the address again and the
-- account Auth creates for that invite binds to it
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''again@new.example'', ''reviewer'')');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, invited_at) values
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000f6', 'authenticated', 'authenticated', 'again@new.example', now(), now(), now());
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', format('select public.revoke_invitation(%L)', (select id from public.member_invitations where email = 'again@new.example')));
insert into tm_seen values ('again_b', pg_temp.as_user('1e450000-0000-4000-8000-0000000000b1', 'select public.begin_invitation(''again@new.example'', ''viewer'')'));
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, invited_at) values
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000f9', 'authenticated', 'authenticated', 'again@new.example', now(), now(), now());
update auth.users set email_confirmed_at = now() where id = '1e450000-0000-4000-8000-0000000000f9';
select pg_temp.check((select tenant_id::text || ':' || role from public.profiles where user_id = '1e450000-0000-4000-8000-0000000000f9') = '0e450000-0000-4000-8000-0000000000b1:viewer',
                     'after a revoke, the address invited again did not bind to the company that invited it last');
-- an invitation that expired unopened: its never-confirmed account is re-linked when the address is invited again
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''stale@new.example'', ''reviewer'')');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, invited_at) values
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000fa', 'authenticated', 'authenticated', 'stale@new.example', now(), now(), now());
update public.member_invitations set expires_at = now() - interval '1 second', last_sent_at = now() - interval '8 days' where email = 'stale@new.example';
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000b1', 'select public.begin_invitation(''stale@new.example'', ''viewer'')');
select pg_temp.check((select user_id from public.member_invitations where email = 'stale@new.example' and state = 'pending') = '1e450000-0000-4000-8000-0000000000fa',
                     'the never-confirmed account of an expired invitation was not re-linked to the new one');
update auth.users set email_confirmed_at = now() where id = '1e450000-0000-4000-8000-0000000000fa';
select pg_temp.check((select tenant_id::text || ':' || role from public.profiles where user_id = '1e450000-0000-4000-8000-0000000000fa') = '0e450000-0000-4000-8000-0000000000b1:viewer',
                     'the re-linked account was not bound to the company that invited it last');

-- the company's hourly cap and open cap
insert into public.audit_log (tenant_id, event, actor_type, detail)
select '0e450000-0000-4000-8000-0000000000b1', 'member_invited', 'user', '{}'::jsonb from generate_series(1, 19);
select pg_temp.fail(m) from (values
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000b1', 'select public.begin_invitation(''cap@new.example'', ''viewer'')', 'QA429', 'tenant_hourly'))
) t(m) where m is not null;
insert into public.member_invitations (tenant_id, email, role, expires_at, last_sent_at)
select '0e450000-0000-4000-8000-0000000000a1', format('bulk%s@new.example', g), 'viewer', now() + interval '1 day', now() - interval '2 hours' from generate_series(1, 48) g;
select pg_temp.fail(m) from (values
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''fifty-first@new.example'', ''viewer'')', 'QA429', 'too_many_pending'))
) t(m) where m is not null;
delete from public.member_invitations where email like 'bulk%@new.example';

-- ── 8. access ──
-- every team act serialises on the company BEFORE reading the caller's role (a concurrent demotion is seen): team_owner is
-- VOLATILE and takes the lock before it calls auth_role()
create function pg_temp.lock_first() returns text language plpgsql as $f$
declare d text := pg_get_functiondef('public.team_owner(text)'::regprocedure);
begin
  if (select provolatile from pg_proc where oid = 'public.team_owner(text)'::regprocedure) <> 'v' then return 'team_owner is not VOLATILE (it would read the role from the call''s snapshot)'; end if;
  if position('pg_advisory_xact_lock' in d) = 0 or position('pg_advisory_xact_lock' in d) > position('v_role := public.auth_role()' in d) then
    return 'team_owner reads the caller''s role before it takes the company''s lock';
  end if;
  return null;
end $f$;
do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.member_invitations'::regclass) then
    perform pg_temp.fail('member_invitations has RLS off');
  end if;
  if exists (select 1 from pg_policy where polrelid = 'public.member_invitations'::regclass) then
    perform pg_temp.fail('member_invitations has a policy (only the RPCs read it)');
  end if;
  if has_table_privilege('authenticated', 'public.member_invitations', 'SELECT') or has_table_privilege('service_role', 'public.member_invitations', 'SELECT')
     or has_table_privilege('anon', 'public.member_invitations', 'SELECT') then
    perform pg_temp.fail('an API role reads member_invitations');
  end if;
  perform pg_temp.fail(format('%s is not SECURITY DEFINER with a pinned search_path', f))
    from unnest(array['public.begin_invitation(text, text)', 'public.resend_invitation(uuid)', 'public.revoke_invitation(uuid)', 'public.set_member_role(uuid, text)',
                      'public.remove_member(uuid)', 'public.restore_member(uuid)', 'public.team_overview()', 'public.link_invited_user()',
                      'public.accept_invited_user()']) f
   where not exists (select 1 from pg_proc p where p.oid = f::regprocedure and p.prosecdef and p.proconfig @> array['search_path=public']);
  perform pg_temp.fail(format('trigger %s on auth.users is missing', t))
    from unnest(array['quoteagent_link_invited_user', 'quoteagent_accept_invited_user']) t
   where not exists (select 1 from pg_trigger where tgrelid = 'auth.users'::regclass and tgname = t);
  if pg_temp.lock_first() is not null then
    perform pg_temp.fail(pg_temp.lock_first());
  end if;
  if has_function_privilege('anon', 'public.begin_invitation(text, text)', 'EXECUTE') or has_function_privilege('service_role', 'public.begin_invitation(text, text)', 'EXECUTE') then
    perform pg_temp.fail('begin_invitation is callable by anon or the service role (it must run as the owner)');
  end if;
end $$;

-- the triggers never block Auth's write: a failure inside is a WARNING and the account simply gets no company
create function pg_temp.mutate(p_fn regprocedure, p_from text, p_to text) returns void language plpgsql as $f$
declare d text := pg_get_functiondef(p_fn); m text := replace(pg_get_functiondef(p_fn), p_from, p_to);
begin
  if m = d then raise exception 'MUTATION SETUP: % does not contain %', p_fn, p_from; end if;
  insert into mut_orig values (p_fn, d) on conflict (fn) do nothing;
  execute m;
end $f$;
create function pg_temp.restore(p_fn regprocedure) returns void language plpgsql as $f$
begin
  execute (select def from mut_orig where fn = p_fn);
  delete from mut_orig where fn = p_fn;
end $f$;
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''boom@new.example'', ''viewer'')');
select pg_temp.mutate('public.link_invited_user()', 'if new.invited_at is not null', 'perform 1 / 0; if new.invited_at is not null');
select pg_temp.mutate('public.accept_invited_user()', 'select * into v_inv', 'perform 1 / 0; select * into v_inv');
do $$
begin
  insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, invited_at) values
    ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000f7', 'authenticated', 'authenticated', 'boom@new.example', now(), now(), now());
  update auth.users set email_confirmed_at = now() where id = '1e450000-0000-4000-8000-0000000000f7';
  if not exists (select 1 from auth.users where id = '1e450000-0000-4000-8000-0000000000f7' and email_confirmed_at is not null) then
    perform pg_temp.fail('a failing trigger blocked Auth''s write');
  end if;
  if exists (select 1 from public.profiles where user_id = '1e450000-0000-4000-8000-0000000000f7') then
    perform pg_temp.fail('a failing trigger still bound the account');
  end if;
exception when others then
  perform pg_temp.fail(format('a failing trigger blocked Auth''s write: %s %s', sqlstate, sqlerrm));
end $$;
select pg_temp.restore('public.link_invited_user()');
select pg_temp.restore('public.accept_invited_user()');

-- ── 9. every guard has teeth ──
-- A mutation is caught when its check reports a failure (non-null) or raises. Whatever the check did is undone (a
-- subtransaction rolled back), so a mutation that let an act through leaves the fixture as it was.
create function pg_temp.caught(p_check text) returns boolean language plpgsql as $f$
declare v text; r boolean;
begin
  begin
    execute p_check into v;
    r := v is not null;
    raise exception 'undo' using errcode = 'QAUND';
  exception
    when sqlstate 'QAUND' then null;
    when others then r := true;
  end;
  return r;
end $f$;
-- M1 the session guard
select pg_temp.mutate('public.team_owner(text)', 'if uid is null then', 'if false then');
insert into mut_runs select 'session', pg_temp.caught($q$select pg_temp.refused_as(null, 'select public.begin_invitation(''m1@new.example'', ''viewer'')', 'QA401')$q$);
select pg_temp.restore('public.team_owner(text)');
-- M2 a member of the caller's company is already a member (not "removed")
select pg_temp.mutate('public.begin_invitation(text, text)', 'if v_prof.removed_at is null then', 'if false then');
insert into mut_runs select 'already member', pg_temp.caught($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''reviewer-a@test.local'', ''viewer'')', 'QA409', 'already_member')$q$);
select pg_temp.restore('public.begin_invitation(text, text)');
-- M3 the owner guard
select pg_temp.mutate('public.team_owner(text)', 'if v_role is distinct from ''owner'' then', 'if false then');
insert into mut_runs select 'owner', pg_temp.caught($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a2', 'select public.begin_invitation(''m3@new.example'', ''viewer'')', 'QA403')$q$);
select pg_temp.restore('public.team_owner(text)');
-- M4 the removed flag in auth_tenant_id
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.remove_member(''1e450000-0000-4000-8000-0000000000a3'')');
select pg_temp.mutate('public.auth_tenant_id()', 'and removed_at is null', '');
insert into mut_runs select 'removed tenant', pg_temp.caught($q$select case when (pg_temp.as_user('1e450000-0000-4000-8000-0000000000a3', 'select to_jsonb((select count(*) from public.quote_requests))'))::int <> 0 then 'reads' end$q$);
select pg_temp.restore('public.auth_tenant_id()');
-- M5 the removed flag in auth_role
select pg_temp.mutate('public.auth_role()', 'and removed_at is null', '');
insert into mut_runs select 'removed role', pg_temp.caught($q$select case when pg_temp.as_user('1e450000-0000-4000-8000-0000000000a3', 'select to_jsonb(public.auth_role())') <> 'null' then 'has a role' end$q$);
select pg_temp.restore('public.auth_role()');
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.restore_member(''1e450000-0000-4000-8000-0000000000a3'')');
-- M6 the last owner in set_member_role
select pg_temp.mutate('public.set_member_role(uuid, text)', 'if v_mem.role = ''owner'' and public.other_owners(v_me.tenant, v_mem.user_id) = 0 then', 'if false then');
insert into mut_runs select 'last owner role', pg_temp.caught($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000a1'', ''viewer'')', 'QA409', 'last_owner')$q$);
select pg_temp.restore('public.set_member_role(uuid, text)');
-- M7 the last owner in remove_member
select pg_temp.mutate('public.remove_member(uuid)', 'if v_mem.role = ''owner'' and public.other_owners(v_me.tenant, v_mem.user_id) = 0 then', 'if false then');
insert into mut_runs select 'last owner remove', pg_temp.caught($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.remove_member(''1e450000-0000-4000-8000-0000000000a1'')', 'QA409', 'last_owner')$q$);
select pg_temp.restore('public.remove_member(uuid)');
-- M8 the owner count only counts active owners (a removed owner would let the last active one go)
select pg_temp.mutate('public.other_owners(uuid, uuid)', 'and p.removed_at is null', '');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000a9', 'authenticated', 'authenticated', 'gone-owner-a@test.local', now(), now(), now());
insert into public.profiles (user_id, tenant_id, role, removed_at) values ('1e450000-0000-4000-8000-0000000000a9', '0e450000-0000-4000-8000-0000000000a1', 'owner', now());
insert into mut_runs select 'active owners', pg_temp.caught($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000a1'', ''viewer'')', 'QA409', 'last_owner')$q$);
select pg_temp.restore('public.other_owners(uuid, uuid)');
delete from public.profiles where user_id = '1e450000-0000-4000-8000-0000000000a9';
-- M9 the member's company (set_member_role on another company's member)
select pg_temp.mutate('public.team_member(text, uuid, uuid)', 'where p.user_id = p_user_id and p.tenant_id = p_tenant', 'where p.user_id = p_user_id');
insert into mut_runs select 'member company', pg_temp.caught($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000b2'', ''viewer'')', 'QA404')$q$);
select pg_temp.restore('public.team_member(text, uuid, uuid)');
-- M10 a removed member's role cannot be changed
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.remove_member(''1e450000-0000-4000-8000-0000000000a3'')');
select pg_temp.mutate('public.set_member_role(uuid, text)', 'if v_mem.removed_at is not null then', 'if false then');
insert into mut_runs select 'removed role change', pg_temp.caught($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000a3'', ''owner'')', 'QA409', 'removed_member')$q$);
select pg_temp.restore('public.set_member_role(uuid, text)');
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.restore_member(''1e450000-0000-4000-8000-0000000000a3'')');
-- M11 another company's member is not invitable
select pg_temp.mutate('public.begin_invitation(text, text)', 'raise exception ''begin_invitation: that address cannot be invited'' using errcode = ''QA422'', hint = ''not_invitable'';
    end if;
    -- no company', 'null;
    end if;
    -- no company');
insert into mut_runs select 'other company member', pg_temp.caught($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''unconfirmed-b@test.local'', ''viewer'')', 'QA422', 'not_invitable')$q$);
select pg_temp.restore('public.begin_invitation(text, text)');
-- M12 another company's open invitation is not joined
select pg_temp.mutate('public.begin_invitation(text, text)', 'if v_open.tenant_id <> v_me.tenant then', 'if false then');
insert into mut_runs select 'other company invitation', pg_temp.caught($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''b-only@new.example'', ''viewer'')', 'QA422', 'not_invitable')$q$);
select pg_temp.restore('public.begin_invitation(text, text)');
-- M13 a confirmed account with no company is not invitable
select pg_temp.mutate('public.begin_invitation(text, text)', 'if v_user.email_confirmed_at is not null or v_user.invited_at is null then', 'if false then');
insert into mut_runs select 'orphan account', pg_temp.caught($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''nobody@test.local'', ''viewer'')', 'QA422', 'not_invitable')$q$);
select pg_temp.restore('public.begin_invitation(text, text)');
-- M14 the cooldown
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''m14@new.example'', ''viewer'')');
select pg_temp.mutate('public.invitation_send_allowed(uuid, timestamptz)', 'if p_last_sent is not null and p_last_sent > now() - interval ''60 seconds'' then', 'if false then');
insert into mut_runs select 'cooldown', pg_temp.caught($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''m14@new.example'', ''viewer'')', 'QA429', 'cooldown')$q$);
select pg_temp.restore('public.invitation_send_allowed(uuid, timestamptz)');
-- M15 the company's hourly cap (B has 20 sends this hour)
select pg_temp.mutate('public.invitation_send_allowed(uuid, timestamptz)', 'and a.created_at > now() - interval ''1 hour'') >= 20 then', 'and a.created_at > now() - interval ''1 hour'') >= 2000 then');
insert into mut_runs select 'hourly cap', pg_temp.caught($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000b1', 'select public.begin_invitation(''m15@new.example'', ''viewer'')', 'QA429', 'tenant_hourly')$q$);
select pg_temp.restore('public.invitation_send_allowed(uuid, timestamptz)');
-- M16 the hourly cap counts the caller's company only (A has its own few sends)
select pg_temp.mutate('public.invitation_send_allowed(uuid, timestamptz)', 'where a.tenant_id = p_tenant and', 'where');
insert into mut_runs select 'hourly cap company', pg_temp.caught($q$select case when pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''m16@new.example'', ''viewer'')') is null then 'refused' end$q$);
select pg_temp.restore('public.invitation_send_allowed(uuid, timestamptz)');
-- M17 resend: the invitation must be the caller's company's
select pg_temp.mutate('public.resend_invitation(uuid)', 'where i.id = p_invitation_id and i.tenant_id = v_me.tenant;', 'where i.id = p_invitation_id;');
insert into mut_runs select 'resend company', pg_temp.caught(format($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.resend_invitation(%L)', 'QA404')$q$,
  (select id from public.member_invitations where email = 'b-only@new.example')));
select pg_temp.restore('public.resend_invitation(uuid)');
-- M18 resend: a revoked invitation stays revoked
select pg_temp.mutate('public.resend_invitation(uuid)', 'if v_inv.state <> ''pending'' then', 'if false then');
insert into mut_runs select 'resend closed', pg_temp.caught(format($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.resend_invitation(%L)', 'QA410', 'revoked')$q$,
  (select id from public.member_invitations where email = 'new.person@example.test')));
select pg_temp.restore('public.resend_invitation(uuid)');
-- M19 linking needs an invite-created account
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''m19@new.example'', ''reviewer'')');
select pg_temp.mutate('public.link_invited_user()', 'if new.invited_at is not null and new.email is not null then', 'if new.email is not null then');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-000000000019', 'authenticated', 'authenticated', 'm19@new.example', now(), now());
insert into mut_runs select 'link invited only', (select user_id from public.member_invitations where email = 'm19@new.example') is not null;
select pg_temp.restore('public.link_invited_user()');
-- M20 binding needs the invitation still pending (a revoked one would bind). The table's own constraint (a revoked row
-- cannot become accepted) is a second line; it is dropped for this run so the trigger's check is tested on its own.
alter table public.member_invitations drop constraint member_invitations_revoked;
select pg_temp.mutate('public.accept_invited_user()', 'where i.user_id = new.id and i.state = ''pending'' and i.expires_at > now()', 'where i.user_id = new.id and i.expires_at > now()');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, invited_at) select
  '00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-000000000020', 'authenticated', 'authenticated', 'm20@new.example', now(), now(), now();
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''m20@new.example'', ''reviewer'')');
-- (revoked as if this database had refused revoke's delete of the account: the binding's own check must hold)
update public.member_invitations set state = 'revoked', revoked_at = now() where email = 'm20@new.example';
update auth.users set email_confirmed_at = now() where id = '1e450000-0000-4000-8000-000000000020';
insert into mut_runs select 'bind pending only', exists (select 1 from public.profiles where user_id = '1e450000-0000-4000-8000-000000000020');
select pg_temp.restore('public.accept_invited_user()');
-- M21 binding needs the same address
select pg_temp.mutate('public.accept_invited_user()', 'and i.expires_at > now() and i.email = lower(new.email)', 'and i.expires_at > now()');
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''m21@new.example'', ''reviewer'')');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, invited_at) values
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-000000000021', 'authenticated', 'authenticated', 'm21@new.example', now(), now(), now());
update auth.users set email = 'm21-other@new.example' where id = '1e450000-0000-4000-8000-000000000021';
update auth.users set email_confirmed_at = now() where id = '1e450000-0000-4000-8000-000000000021';
insert into mut_runs select 'bind same address', exists (select 1 from public.profiles where user_id = '1e450000-0000-4000-8000-000000000021');
select pg_temp.restore('public.accept_invited_user()');
-- M22 team_overview: invitations for owners only
select pg_temp.mutate('public.team_overview()', 'if v_owner then', 'if true then');
insert into mut_runs select 'invitations owner only', pg_temp.caught($q$select pg_temp.overview_shape(pg_temp.as_user('1e450000-0000-4000-8000-0000000000a3', 'select public.team_overview()'), false)$q$);
select pg_temp.restore('public.team_overview()');

-- M23 the company's lock before the role (a concurrent demotion would not be seen)
select pg_temp.mutate('public.team_owner(text)', 'perform pg_advisory_xact_lock(hashtextextended(''quoteagent.team:'' || tenant::text, 0));', 'null;');
insert into mut_runs select 'lock before role', pg_temp.lock_first() is not null;
select pg_temp.restore('public.team_owner(text)');
-- M24 revoke deletes only a never-confirmed account (a confirmed one is someone's sign-in)
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''m24@new.example'', ''reviewer'')');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, invited_at) values
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-000000000024', 'authenticated', 'authenticated', 'm24@new.example', now(), now(), now());
update auth.users set email = 'm24-moved@new.example' where id = '1e450000-0000-4000-8000-000000000024';
update auth.users set email_confirmed_at = now() where id = '1e450000-0000-4000-8000-000000000024';
select pg_temp.mutate('public.revoke_invitation(uuid)', 'where u.email_confirmed_at is null and u.invited_at is not null
       and', 'where u.invited_at is not null
       and');
insert into mut_runs select 'revoke keeps confirmed accounts', pg_temp.caught(format($q$select case when (pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.revoke_invitation(%L)')) is not null
  and not exists (select 1 from auth.users where id = '1e450000-0000-4000-8000-000000000024') then 'deleted' end$q$, (select id from public.member_invitations where email = 'm24@new.example')));
select pg_temp.restore('public.revoke_invitation(uuid)');
-- M25 revoke never deletes a member's account (a profile written by owner SQL)
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''m25@new.example'', ''reviewer'')');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, invited_at) values
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-000000000025', 'authenticated', 'authenticated', 'm25@new.example', now(), now(), now());
insert into public.profiles (user_id, tenant_id, role) values ('1e450000-0000-4000-8000-000000000025', '0e450000-0000-4000-8000-0000000000b1', 'viewer');
select pg_temp.mutate('public.revoke_invitation(uuid)', 'and not exists (select 1 from public.profiles p where p.user_id = u.id);', ';');
insert into mut_runs select 'revoke keeps members', pg_temp.caught(format($q$select case when (pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.revoke_invitation(%L)')) is not null
  and not exists (select 1 from auth.users where id = '1e450000-0000-4000-8000-000000000025') then 'deleted' end$q$, (select id from public.member_invitations where email = 'm25@new.example')));
select pg_temp.restore('public.revoke_invitation(uuid)');
-- M26 revoke kills the link (without the delete, the invite-created account survives)
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation(''m26@new.example'', ''reviewer'')');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, invited_at) values
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-000000000026', 'authenticated', 'authenticated', 'm26@new.example', now(), now(), now());
select pg_temp.mutate('public.revoke_invitation(uuid)', 'delete from auth.users u', 'perform 1 from auth.users u');
insert into mut_runs select 'revoke kills the link', pg_temp.caught(format($q$select case when (pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.revoke_invitation(%L)')) ->> 'link_revoked' = 'true'
  and not exists (select 1 from auth.users where id = '1e450000-0000-4000-8000-000000000026') then null else 'alive' end$q$, (select id from public.member_invitations where email = 'm26@new.example')));
select pg_temp.restore('public.revoke_invitation(uuid)');

do $$
begin
  insert into tm_failures select format('mutation "%s" survived: its check did not catch the guard''s removal', guard) from mut_runs where not caught;
  if (select count(*) from mut_runs) <> 26 then
    insert into tm_failures values (format('expected 26 mutation runs, got %s', (select count(*) from mut_runs)));
  end if;
  if exists (select 1 from mut_orig) then
    insert into tm_failures values ('a mutated function was not restored');
  end if;
end $$;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from tm_failures;
  if v_fail is not null then
    raise exception E'DASH TEAM INVITATIONS FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'PASS: the team and invitations — owner-only, last-owner safe, removal reversible and immediate, one invitation per company and address, bound database-side to the inviting company only; every guard is load-bearing' as result;
