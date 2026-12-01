-- Dashboard Stage 5 (migration 0045): the team, invitations and their binding to an account.
-- Proves:
--   * owner-only acts: revoke an invitation, set a role, remove / restore a member refuse no session (QA401), a reviewer,
--     a viewer and an account with no company (QA403); team_overview refuses no session and no company;
--   * creating, renewing and recording an invitation is the invite-member Edge Function's alone: begin_invitation_as,
--     resend_invitation_as and invitation_sent_as refuse every browser role (42501 — an owner going straight to PostgREST
--     cannot squat an address with an invitation no email went out for); as the service role they still check the uid
--     they are given (QA401 none, QA403 not an owner of a company);
--   * roles: an owner changes a member's role (audited by 0040's trigger, actor the owner); the same role writes nothing;
--     an unknown role is 22023; another company's member or an unknown id is QA404; the LAST active owner cannot be
--     demoted or removed (QA409 hint last_owner); with a second owner they can; a demoted owner is refused on their very
--     next call (the role is read per request — no stale session);
--   * removal is reversible and immediate: a removed member's auth_tenant_id() and auth_role() are null, they read no
--     request (RLS), team_overview and every RPC refuse them; their Auth sessions are deleted; both moves are audited;
--     removing or restoring twice changes nothing; a removed member's role cannot be changed (QA409 removed_member);
--   * invitations: the address is normalised by one rule (a shared case table with apps/web team.ts); one open invitation
--     per (company, address) — the same address and role again is the same invitation, resent (after the 60 s cooldown;
--     QA429 cooldown inside it); another role is QA409 invitation_pending; companies do not block each other (B may invite
--     an address A has an open invitation for); a member's address QA409 already_member, a removed member's
--     removed_member; another company's member, an account with no company, a sign-up awaiting confirmation are ONE
--     generic QA422 not_invitable (no company is named); the company's hourly cap (20 sends) and open cap (50) are QA429;
--     resend refuses unknown / other companies' ids (QA404), revoked / expired / accepted invitations (QA410 with the
--     state as hint) and a superseded one (the generic QA422); revoke is idempotent; every send, resend and revoke is an
--     audit row naming the invitation and the role, never the invitee's address;
--   * invitation_sent_as records the account and token Auth issued for this invitation's email only: another address,
--     another token, a token older than the send, a confirmed account, an account with a company, an account whose
--     display data names another company (the email's words are not this invitation's) → QA409 token_mismatch; a revoked
--     invitation QA410; another company's QA404;
--   * the lease: while one company's email to an address is in flight, another company's begin or resend waits (QA429
--     address_busy, naming no company); the record, an abort, or 60 s end it; the reviewer's race past the lease (the
--     account created with the other company's words) records nothing and binds nobody;
--   * a kill forgets every company's recorded token for the account: after another company's begin killed A's link and
--     its own email never went out, an account confirmed any other way (an admin's confirm, an auto-confirmed sign-up)
--     binds nobody;
--   * binding, database-side, on the first confirmation only when the click consumed the invite's one-time token, the
--     account's invited_at is the token recorded for the invitation (and not older than the invitation), the invitation
--     is pending, unexpired, for the same address and account, and the account has no OAuth / SSO identity. Auth is
--     emulated as GoTrue v2.197 behaves (one confirmation token per account, replaced by a later invite; a verify deletes
--     the token, then confirms). Scenarios: the invitee's click binds the inviting company with the invited role (never
--     what user_metadata claims); R1 — an auto-confirmed sign-up on an invited address binds nothing; R2 — the reviewer's
--     four steps (A invites, A's invitation lapses, B takes the address over, the invitee clicks A's link): Auth refuses
--     A's link (B's begin killed it), and had it survived it binds nobody; an email whose token was never recorded binds
--     nobody, nor does B's unrecorded later email bind A's invitation; a token older than the invitation, an OAuth
--     identity, an expired or revoked invitation, a changed address: nothing; a resend kills the old link and nothing
--     binds until the new token is recorded; two companies inviting one address: only the live (latest) link binds, to
--     the company that sent it, and the other company's open invitation is superseded (generic QA422 for it after);
--     revoke kills its own live link only (another company's later link keeps working) and never deletes an account; an
--     address invited again after a revoke binds to the company that invited it; the trigger never blocks Auth's write;
--   * team_overview: allowlisted keys; members of the caller's company only; names with control and format (bidi, e.g.
--     U+202E) characters cleaned (display_text); owners also see removed members and their open invitations, reviewers
--     and viewers neither;
--   * access: member_invitations has RLS on and no API privilege; the functions are SECURITY DEFINER with a pinned
--     search_path; the _as functions are service-role only, the helpers callable by no API role; the old browser-callable
--     functions and link trigger are gone; every team act takes the company's lock BEFORE reading the caller's role
--     (team_owner_of, VOLATILE);
--   * every guard has teeth: each is mutated away in turn and its check must then report THAT guard's failure — 48 runs,
--     each with the outcome expected for it (a returned message pattern, or a SQLSTATE and hint); any other outcome, a
--     setup that raised included, is reported as not caught (the harness proves that on itself).
-- Failures are collected and raised together. Rolls back.
begin;

create temp table tm_failures (msg text) on commit drop;
create temp table tm_seen (k text primary key, v jsonb) on commit drop;
create temp table mut_orig (fn regprocedure primary key, def text) on commit drop;
create temp table mut_runs (guard text primary key, expect text not null, outcome text) on commit drop;
grant insert, select, update, delete on tm_failures, tm_seen, mut_runs to authenticated, anon, service_role;

insert into public.tenants (id, name) values
  ('0e450000-0000-4000-8000-0000000000a1', 'Team Tenant A'),
  ('0e450000-0000-4000-8000-0000000000b1', 'Other Company B');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, email_confirmed_at, last_sign_in_at, raw_user_meta_data) values
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'owner-a@test.local', now() - interval '30 days', now(), now(), now() - interval '2 hours', '{"full_name": "Owner A"}'),
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000a2', 'authenticated', 'authenticated', 'reviewer-a@test.local', now() - interval '20 days', now(), now(), null, jsonb_build_object('name', 'Reviewer' || chr(7) || chr(8238) || 'A')),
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
-- Run a statement as the service role (the invite-member Edge Function's key), returning its jsonb result.
create function pg_temp.as_service(p_sql text) returns jsonb language plpgsql as $f$
declare v jsonb;
begin
  set local role service_role;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  execute p_sql into v;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v;
exception when others then
  reset role;
  perform set_config('request.jwt.claims', '', true);
  raise;
end $f$;
-- A refusal check as the service role.
create function pg_temp.refused_svc(p_sql text, p_state text, p_hint text default null) returns text language plpgsql as $f$
declare v text;
begin
  set local role service_role;
  v := pg_temp.refused(p_sql, p_state, p_hint);
  reset role;
  return v;
end $f$;
-- The Edge Function's three calls, as the service role, for the owner's uid Auth confirmed.
create function pg_temp.inv_begin(p_owner text, p_email text, p_role text) returns jsonb language sql as $f$
  select pg_temp.as_service(format('select public.begin_invitation_as(%L, %L, %L)', p_owner, p_email, p_role)) $f$;
create function pg_temp.inv_resend(p_owner text, p_invitation text) returns jsonb language sql as $f$
  select pg_temp.as_service(format('select public.resend_invitation_as(%L, %L)', p_owner, p_invitation)) $f$;
create function pg_temp.inv_sent(p_owner text, p_invitation text, p_user uuid, p_at timestamptz) returns jsonb language sql as $f$
  select pg_temp.as_service(format('select public.invitation_sent_as(%L, %L, %L, %L)', p_owner, p_invitation, p_user, p_at)) $f$;

-- Auth, as GoTrue v2.197 behaves on the local stack. Its invite email: a new account is INSERTed, then marked invited in a
-- second statement; an existing never-confirmed one is re-marked. ONE confirmation token per account
-- (users.confirmation_token and one_time_tokens), a later invite replacing the earlier. Returns the emailed link's token.
create function pg_temp.auth_invite(p_email text, p_at timestamptz) returns text language plpgsql as $f$
declare v_id uuid := (select u.id from auth.users u where lower(u.email) = lower(p_email));
        v_tok text := md5(random()::text || clock_timestamp()::text);
begin
  if v_id is null then
    v_id := gen_random_uuid();
    insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at)
    values ('00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', lower(p_email), now(), now());
  end if;
  update auth.users set invited_at = p_at, confirmation_token = v_tok where id = v_id;
  delete from auth.one_time_tokens where user_id = v_id and token_type = 'confirmation_token';
  insert into auth.one_time_tokens (id, user_id, token_type, token_hash, relates_to)
  values (gen_random_uuid(), v_id, 'confirmation_token', v_tok, lower(p_email));
  return v_tok;
end $f$;
-- The invitee clicks a link: Auth finds its token (refused — null — once the token is gone), deletes it, then confirms.
create function pg_temp.auth_click(p_token text) returns uuid language plpgsql as $f$
declare v_id uuid := (select t.user_id from auth.one_time_tokens t where t.token_hash = p_token and t.token_type = 'confirmation_token');
begin
  if v_id is null then return null; end if;
  delete from auth.one_time_tokens where user_id = v_id and token_type = 'confirmation_token';
  update auth.users set confirmation_token = '', email_confirmed_at = coalesce(email_confirmed_at, now()), last_sign_in_at = now() where id = v_id;
  return v_id;
end $f$;
-- With sign-ups ON and autoconfirm ON (the misconfiguration the deploy note forbids), a sign-up with an invited address:
-- Auth confirms the invite-created account WITHOUT consuming the invite's token, and hands out a session (observed).
create function pg_temp.auth_signup_autoconfirm(p_email text) returns void language sql as $f$
  update auth.users set email_confirmed_at = now(), last_sign_in_at = now() where lower(email) = lower(p_email) and email_confirmed_at is null $f$;
create function pg_temp.account(p_email text) returns uuid language sql as $f$
  select u.id from auth.users u where lower(u.email) = lower(p_email) $f$;
create function pg_temp.company_of(p_user uuid) returns text language sql as $f$
  select case p.tenant_id when '0e450000-0000-4000-8000-0000000000a1' then 'A' when '0e450000-0000-4000-8000-0000000000b1' then 'B' else p.tenant_id::text end
         || ':' || p.role::text
    from public.profiles p where p.user_id = p_user $f$;
-- The email's words on the account, as the function leaves them: a new account gets them from the invite itself, an
-- existing one from the function's display update just before (company and invited_by; null clears a word).
create function pg_temp.auth_words(p_email text, p_words jsonb) returns void language sql as $f$
  update auth.users set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb)
         || jsonb_build_object('company', p_words -> 'company', 'invited_by', p_words -> 'invited_by')
   where lower(email) = lower(p_email) $f$;
create function pg_temp.inv_abort(p_owner text, p_invitation text) returns jsonb language sql as $f$
  select pg_temp.as_service(format('select public.invitation_abort_as(%L, %L)', p_owner, p_invitation)) $f$;
-- The Edge Function's flow, end to end, for an owner: begin → Auth emails the invite → recorded. Returns begin's result
-- with the emailed link (link) and the account (user_id).
create function pg_temp.invite(p_owner text, p_email text, p_role text, p_at timestamptz default now()) returns jsonb language plpgsql as $f$
declare v jsonb := pg_temp.inv_begin(p_owner, p_email, p_role); v_link text;
begin
  v_link := pg_temp.auth_invite(v ->> 'email', p_at);
  perform pg_temp.auth_words(v ->> 'email', v);
  perform pg_temp.inv_sent(p_owner, v ->> 'invitation_id', pg_temp.account(v ->> 'email'), p_at);
  return v || jsonb_build_object('link', v_link, 'user_id', pg_temp.account(v ->> 'email'));
end $f$;
-- ... and its resend.
create function pg_temp.reinvite(p_owner text, p_invitation text, p_at timestamptz) returns jsonb language plpgsql as $f$
declare v jsonb := pg_temp.inv_resend(p_owner, p_invitation); v_link text;
begin
  v_link := pg_temp.auth_invite(v ->> 'email', p_at);
  perform pg_temp.auth_words(v ->> 'email', v);
  perform pg_temp.inv_sent(p_owner, p_invitation, pg_temp.account(v ->> 'email'), p_at);
  return v || jsonb_build_object('link', v_link, 'user_id', pg_temp.account(v ->> 'email'));
end $f$;
-- The hourly cap is proven on its own (§7m); each scenario starts a fresh hour for the two companies.
create function pg_temp.new_hour() returns void language sql as $f$
  delete from public.audit_log where tenant_id in ('0e450000-0000-4000-8000-0000000000a1', '0e450000-0000-4000-8000-0000000000b1')
     and event in ('member_invited', 'invitation_resent') $f$;
-- Replace a function's definition with a mutated copy (the original is kept for restore).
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

-- The binding scenarios (§7). Each returns null when the rule held, else what went wrong; §9 re-runs each with the guard
-- that makes it hold removed. A = Team Tenant A (owner a1), B = Other Company B (owner b1).
-- No recorded token: Auth's email went out, the function's last call never recorded it — the click binds nobody.
create function pg_temp.scn_unrecorded(p_email text) returns text language plpgsql as $f$
declare v_link text;
begin
  perform pg_temp.new_hour();
  perform pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000a1', p_email, 'reviewer');
  v_link := pg_temp.auth_invite(p_email, now());
  if pg_temp.auth_click(v_link) is null then return 'unrecorded: the live link was refused'; end if;
  if pg_temp.company_of(pg_temp.account(p_email)) is not null then
    return format('unrecorded: a token never recorded bound the account (%s)', pg_temp.company_of(pg_temp.account(p_email)));
  end if;
  return null;
end $f$;
-- R1: A invites; an attacker signs up with the address (sign-ups on, autoconfirm on). Never bound.
create function pg_temp.scn_signup_hijack(p_email text) returns text language plpgsql as $f$
declare v jsonb;
begin
  perform pg_temp.new_hour();
  v := pg_temp.invite('1e450000-0000-4000-8000-0000000000a1', p_email, 'owner');
  perform pg_temp.auth_signup_autoconfirm(p_email);
  if pg_temp.company_of((v ->> 'user_id')::uuid) is not null then
    return format('R1: an auto-confirmed sign-up on an invited address was bound (%s)', pg_temp.company_of((v ->> 'user_id')::uuid));
  end if;
  return null;
end $f$;
-- R2, the reviewer's four steps: (1) A invites, its emailed link live; (2) A's invitation lapses; (3) B takes the address
-- over (through the function — no browser role can); (4) the invitee clicks A's link: Auth refuses it.
create function pg_temp.scn_capture(p_email text) returns text language plpgsql as $f$
declare v jsonb;
begin
  perform pg_temp.new_hour();
  v := pg_temp.invite('1e450000-0000-4000-8000-0000000000a1', p_email, 'reviewer');
  update public.member_invitations set expires_at = now() - interval '1 second', last_sent_at = now() - interval '8 days' where id = (v ->> 'invitation_id')::uuid;
  perform pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000b1', p_email, 'owner');
  if pg_temp.auth_click(v ->> 'link') is not null then
    return format('R2: A''s emailed link still signs in after B took the address over (company: %s)', coalesce(pg_temp.company_of((v ->> 'user_id')::uuid), 'none'));
  end if;
  return null;
end $f$;
-- R2 had A's link survived (this database refused the kill): it binds the invitee to nobody — B's invitation has no token
-- of its own yet, A's lapsed.
create function pg_temp.scn_capture_survived(p_email text) returns text language plpgsql as $f$
declare v jsonb;
begin
  perform pg_temp.new_hour();
  v := pg_temp.invite('1e450000-0000-4000-8000-0000000000a1', p_email, 'reviewer');
  update public.member_invitations set expires_at = now() - interval '1 second', last_sent_at = now() - interval '8 days' where id = (v ->> 'invitation_id')::uuid;
  perform pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000b1', p_email, 'owner');
  if pg_temp.auth_click(v ->> 'link') is null then return 'R2 survived: setup — A''s link was meant to survive here'; end if;
  if pg_temp.company_of((v ->> 'user_id')::uuid) is not null then
    return format('R2 survived: A''s surviving link bound the invitee (%s)', pg_temp.company_of((v ->> 'user_id')::uuid));
  end if;
  return null;
end $f$;
-- B's later email went out but was never recorded: its click binds nobody — not A (whose token Auth replaced), not B.
create function pg_temp.scn_unrecorded_reinvite(p_email text) returns text language plpgsql as $f$
declare v jsonb; v_link text;
begin
  perform pg_temp.new_hour();
  v := pg_temp.invite('1e450000-0000-4000-8000-0000000000a1', p_email, 'reviewer');
  perform pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000b1', p_email, 'viewer');
  v_link := pg_temp.auth_invite(p_email, now() + interval '1 second');
  if pg_temp.auth_click(v_link) is null then return 'unrecorded re-invite: the live link was refused'; end if;
  if pg_temp.company_of((v ->> 'user_id')::uuid) is not null then
    return format('unrecorded re-invite: B''s unrecorded email bound the invitee (%s)', pg_temp.company_of((v ->> 'user_id')::uuid));
  end if;
  return null;
end $f$;
-- A token Auth issued before the invitation existed never binds (the record forged here by hand).
create function pg_temp.scn_older_token(p_email text) returns text language plpgsql as $f$
declare v_link text := pg_temp.auth_invite(p_email, now() - interval '1 hour');
begin
  insert into public.member_invitations (tenant_id, email, role, expires_at, last_sent_at, user_id, token_issued_at)
  values ('0e450000-0000-4000-8000-0000000000a1', lower(p_email), 'owner', now() + interval '7 days', now(), pg_temp.account(p_email), now() - interval '1 hour');
  if pg_temp.auth_click(v_link) is null then return 'older token: the live link was refused'; end if;
  if pg_temp.company_of(pg_temp.account(p_email)) is not null then
    return format('older token: a token issued before the invitation bound the account (%s)', pg_temp.company_of(pg_temp.account(p_email)));
  end if;
  return null;
end $f$;
-- An account with an OAuth / SSO identity linked never binds.
create function pg_temp.scn_oauth(p_email text) returns text language plpgsql as $f$
declare v jsonb;
begin
  perform pg_temp.new_hour();
  v := pg_temp.invite('1e450000-0000-4000-8000-0000000000a1', p_email, 'reviewer');
  insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
  values ('oauth-' || p_email, (v ->> 'user_id')::uuid, jsonb_build_object('sub', 'oauth-' || p_email, 'email', p_email), 'google', now(), now());
  if pg_temp.auth_click(v ->> 'link') is null then return 'oauth: the live link was refused'; end if;
  if pg_temp.company_of((v ->> 'user_id')::uuid) is not null then
    return format('oauth: an account with an OAuth identity was bound (%s)', pg_temp.company_of((v ->> 'user_id')::uuid));
  end if;
  return null;
end $f$;
-- A resend in flight: the old link dies with the resend, and until Auth's new email is recorded nothing binds (not even an
-- account auto-confirmed by a sign-up in that window).
create function pg_temp.scn_resend_window(p_email text, p_via text) returns text language plpgsql as $f$
declare v jsonb;
begin
  perform pg_temp.new_hour();
  v := pg_temp.invite('1e450000-0000-4000-8000-0000000000a1', p_email, 'reviewer');
  update public.member_invitations set last_sent_at = now() - interval '61 seconds' where id = (v ->> 'invitation_id')::uuid;
  if p_via = 'begin' then
    perform pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000a1', p_email, 'reviewer');
  else
    perform pg_temp.inv_resend('1e450000-0000-4000-8000-0000000000a1', v ->> 'invitation_id');
  end if;
  if pg_temp.auth_click(v ->> 'link') is not null then return format('resend window (%s): the old link still signs in', p_via); end if;
  perform pg_temp.auth_signup_autoconfirm(p_email);
  if pg_temp.company_of((v ->> 'user_id')::uuid) is not null then
    return format('resend window (%s): an account confirmed before the new email was recorded was bound', p_via);
  end if;
  return null;
end $f$;
-- Two companies invite one address: Auth keeps one live link (the later); only it binds, to the company that sent it; the
-- other company's open invitation is superseded.
create function pg_temp.scn_two_companies(p_email text) returns text language plpgsql as $f$
declare a jsonb; b jsonb;
begin
  perform pg_temp.new_hour();
  a := pg_temp.invite('1e450000-0000-4000-8000-0000000000a1', p_email, 'reviewer', now());
  b := pg_temp.invite('1e450000-0000-4000-8000-0000000000b1', p_email, 'viewer', now() + interval '1 second');
  if pg_temp.auth_click(a ->> 'link') is not null then return 'two companies: A''s replaced link still signs in'; end if;
  if pg_temp.auth_click(b ->> 'link') is null then return 'two companies: B''s live link was refused'; end if;
  if pg_temp.company_of((b ->> 'user_id')::uuid) is distinct from 'B:viewer' then
    return format('two companies: the link B sent bound %s', coalesce(pg_temp.company_of((b ->> 'user_id')::uuid), 'nobody'));
  end if;
  if (select state from public.member_invitations where id = (b ->> 'invitation_id')::uuid) <> 'accepted'
     or (select state from public.member_invitations where id = (a ->> 'invitation_id')::uuid) <> 'superseded' then
    return 'two companies: B''s invitation not accepted, or A''s open one not superseded';
  end if;
  return null;
end $f$;
-- ... and when A resends after B: A's new link is the live one and binds to A; B's is superseded.
create function pg_temp.scn_two_companies_resend(p_email text) returns text language plpgsql as $f$
declare a jsonb; b jsonb; a2 jsonb;
begin
  perform pg_temp.new_hour();
  a := pg_temp.invite('1e450000-0000-4000-8000-0000000000a1', p_email, 'reviewer', now());
  b := pg_temp.invite('1e450000-0000-4000-8000-0000000000b1', p_email, 'viewer', now() + interval '1 second');
  update public.member_invitations set last_sent_at = now() - interval '61 seconds' where id = (a ->> 'invitation_id')::uuid;
  a2 := pg_temp.reinvite('1e450000-0000-4000-8000-0000000000a1', a ->> 'invitation_id', now() + interval '2 seconds');
  if pg_temp.auth_click(b ->> 'link') is not null then return 'two companies, A resent: B''s replaced link still signs in'; end if;
  if pg_temp.auth_click(a2 ->> 'link') is null then return 'two companies, A resent: A''s new link was refused'; end if;
  if pg_temp.company_of((a ->> 'user_id')::uuid) is distinct from 'A:reviewer'
     or (select state from public.member_invitations where id = (b ->> 'invitation_id')::uuid) <> 'superseded' then
    return format('two companies, A resent: bound %s; B''s invitation %s', coalesce(pg_temp.company_of((a ->> 'user_id')::uuid), 'nobody'),
                  (select state from public.member_invitations where id = (b ->> 'invitation_id')::uuid));
  end if;
  return null;
end $f$;
-- Revoking kills the emailed link and deletes nothing; confirming the account some other way binds nothing either.
create function pg_temp.scn_revoke(p_email text) returns text language plpgsql as $f$
declare v jsonb; r jsonb;
begin
  perform pg_temp.new_hour();
  v := pg_temp.invite('1e450000-0000-4000-8000-0000000000a1', p_email, 'reviewer');
  r := pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', format('select public.revoke_invitation(%L)', v ->> 'invitation_id'));
  if r ->> 'link_revoked' is distinct from 'true' or r ->> 'state' <> 'revoked' then return format('revoke: %s', r); end if;
  if not exists (select 1 from auth.users where id = (v ->> 'user_id')::uuid) then return 'revoke: the account was deleted'; end if;
  if pg_temp.auth_click(v ->> 'link') is not null then return 'revoke: the revoked invitation''s link still signs in'; end if;
  perform pg_temp.auth_signup_autoconfirm(p_email);
  if pg_temp.company_of((v ->> 'user_id')::uuid) is not null then return 'revoke: a revoked invitation bound the account'; end if;
  return null;
end $f$;
-- ... only its own link: another company's later email (Auth's live token now) keeps working, and binds to that company.
create function pg_temp.scn_revoke_other(p_email text) returns text language plpgsql as $f$
declare a jsonb; b jsonb;
begin
  perform pg_temp.new_hour();
  a := pg_temp.invite('1e450000-0000-4000-8000-0000000000a1', p_email, 'reviewer', now());
  b := pg_temp.invite('1e450000-0000-4000-8000-0000000000b1', p_email, 'viewer', now() + interval '1 second');
  perform pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', format('select public.revoke_invitation(%L)', a ->> 'invitation_id'));
  if pg_temp.auth_click(b ->> 'link') is null then return 'revoke other: A''s revoke killed B''s live link'; end if;
  if pg_temp.company_of((b ->> 'user_id')::uuid) is distinct from 'B:viewer' then
    return format('revoke other: B''s link bound %s', coalesce(pg_temp.company_of((b ->> 'user_id')::uuid), 'nobody'));
  end if;
  return null;
end $f$;
-- Expired before the click: nothing.
create function pg_temp.scn_expired(p_email text) returns text language plpgsql as $f$
declare v jsonb;
begin
  perform pg_temp.new_hour();
  v := pg_temp.invite('1e450000-0000-4000-8000-0000000000a1', p_email, 'reviewer');
  update public.member_invitations set expires_at = now() - interval '1 second' where id = (v ->> 'invitation_id')::uuid;
  if pg_temp.auth_click(v ->> 'link') is null then return 'expired: the live link was refused'; end if;
  if pg_temp.company_of((v ->> 'user_id')::uuid) is not null then return 'expired: an expired invitation bound the account'; end if;
  return null;
end $f$;
-- The account's address changed before the click: nothing.
create function pg_temp.scn_moved(p_email text) returns text language plpgsql as $f$
declare v jsonb;
begin
  perform pg_temp.new_hour();
  v := pg_temp.invite('1e450000-0000-4000-8000-0000000000a1', p_email, 'reviewer');
  update auth.users set email = 'moved-' || lower(p_email) where id = (v ->> 'user_id')::uuid;
  if pg_temp.auth_click(v ->> 'link') is null then return 'moved: the live link was refused'; end if;
  if pg_temp.company_of((v ->> 'user_id')::uuid) is not null then return 'moved: an account whose address changed was bound'; end if;
  return null;
end $f$;
-- Revoked with its link left alive (as if this database had refused the kill): nothing.
create function pg_temp.scn_revoked_live(p_email text) returns text language plpgsql as $f$
declare v jsonb;
begin
  perform pg_temp.new_hour();
  v := pg_temp.invite('1e450000-0000-4000-8000-0000000000a1', p_email, 'reviewer');
  update public.member_invitations set state = 'revoked', revoked_at = now() where id = (v ->> 'invitation_id')::uuid;
  if pg_temp.auth_click(v ->> 'link') is null then return 'revoked live: the live link was refused'; end if;
  if pg_temp.company_of((v ->> 'user_id')::uuid) is not null then return 'revoked live: a revoked invitation bound the account'; end if;
  return null;
end $f$;
-- Invited again after a revoke (the account was never deleted): the new company's link binds to it.
create function pg_temp.scn_reinvite_after_revoke(p_email text) returns text language plpgsql as $f$
declare a jsonb; b jsonb;
begin
  perform pg_temp.new_hour();
  a := pg_temp.invite('1e450000-0000-4000-8000-0000000000a1', p_email, 'reviewer', now());
  perform pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', format('select public.revoke_invitation(%L)', a ->> 'invitation_id'));
  b := pg_temp.invite('1e450000-0000-4000-8000-0000000000b1', p_email, 'viewer', now() + interval '1 second');
  if (b ->> 'account_id') is distinct from (a ->> 'user_id') then return 're-invite: the account was not reused'; end if;
  if pg_temp.auth_click(b ->> 'link') is null then return 're-invite: the new link was refused'; end if;
  if pg_temp.company_of((b ->> 'user_id')::uuid) is distinct from 'B:viewer' then
    return format('re-invite: bound %s', coalesce(pg_temp.company_of((b ->> 'user_id')::uuid), 'nobody'));
  end if;
  return null;
end $f$;

-- Another company's begin kills A's live link and its own email never goes out (the function crashed, Auth refused);
-- then the account is confirmed some other way — an admin's confirm, or an auto-confirmed sign-up (identical here:
-- email_confirmed_at set with no token used up). Nobody is bound: the kill forgot every company's recorded token.
create function pg_temp.scn_kill_confirm(p_email text) returns text language plpgsql as $f$
declare v jsonb;
begin
  perform pg_temp.new_hour();
  v := pg_temp.invite('1e450000-0000-4000-8000-0000000000a1', p_email, 'owner');
  perform pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000b1', p_email, 'viewer');
  perform pg_temp.auth_signup_autoconfirm(p_email);
  if pg_temp.company_of((v ->> 'user_id')::uuid) is not null then
    return format('kill confirm: an account confirmed after another company''s begin was bound (%s)', pg_temp.company_of((v ->> 'user_id')::uuid));
  end if;
  return null;
end $f$;
-- The lease: while one company's email to an address is in flight, another company's begin waits (QA429 address_busy).
create function pg_temp.scn_lease_holds(p_email text) returns text language plpgsql as $f$
declare h text;
begin
  perform pg_temp.new_hour();
  perform pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000b1', p_email, 'owner');
  begin
    perform pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000a1', p_email, 'viewer');
    return 'lease: another company''s begin went through during the lease';
  exception when sqlstate 'QA429' then
    get stacked diagnostics h = pg_exception_hint;
    if h is distinct from 'address_busy' then return format('lease: refused as %s, not address_busy', h); end if;
  end;
  return null;
end $f$;
-- ... and so does another company's resend.
create function pg_temp.scn_lease_resend(p_email text) returns text language plpgsql as $f$
declare v jsonb; h text;
begin
  perform pg_temp.new_hour();
  v := pg_temp.invite('1e450000-0000-4000-8000-0000000000a1', p_email, 'reviewer');
  update public.member_invitations set last_sent_at = now() - interval '61 seconds' where id = (v ->> 'invitation_id')::uuid;
  perform pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000b1', p_email, 'owner');
  begin
    perform pg_temp.inv_resend('1e450000-0000-4000-8000-0000000000a1', v ->> 'invitation_id');
    return 'lease (resend): another company''s resend went through during the lease';
  exception when sqlstate 'QA429' then
    get stacked diagnostics h = pg_exception_hint;
    if h is distinct from 'address_busy' then return format('lease (resend): refused as %s, not address_busy', h); end if;
  end;
  return null;
end $f$;
-- The lease ends when the email is recorded ...
create function pg_temp.scn_lease_released(p_email text) returns text language plpgsql as $f$
begin
  perform pg_temp.new_hour();
  perform pg_temp.invite('1e450000-0000-4000-8000-0000000000b1', p_email, 'owner');
  begin
    perform pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000a1', p_email, 'viewer');
  exception when others then
    return format('lease: still held after the email was recorded (%s)', sqlstate);
  end;
  return null;
end $f$;
-- ... when the function aborts (its email failed) ...
create function pg_temp.scn_lease_aborted(p_email text) returns text language plpgsql as $f$
declare b jsonb;
begin
  perform pg_temp.new_hour();
  b := pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000b1', p_email, 'owner');
  perform pg_temp.inv_abort('1e450000-0000-4000-8000-0000000000b1', b ->> 'invitation_id');
  begin
    perform pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000a1', p_email, 'viewer');
  exception when others then
    return format('lease: still held after the abort (%s)', sqlstate);
  end;
  return null;
end $f$;
-- ... and after 60 s regardless (a function that died).
create function pg_temp.scn_lease_expires(p_email text) returns text language plpgsql as $f$
declare b jsonb;
begin
  perform pg_temp.new_hour();
  b := pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000b1', p_email, 'owner');
  update public.member_invitations set sending_until = now() - interval '1 second' where id = (b ->> 'invitation_id')::uuid;
  begin
    perform pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000a1', p_email, 'viewer');
  exception when others then
    return format('lease: an expired lease still blocks (%s)', sqlstate);
  end;
  return null;
end $f$;
-- The reviewer's race, past the lease: B begins for a new address (no account yet, so no display update follows) and its
-- function outlives the lease; A's whole run lands in between and creates the account with A's words; B's email then goes
-- to that account, and Auth keeps A's words, so it names A. Its token is never recorded for B (the words are not B's),
-- and the link binds nobody — never the company the email does not name.
create function pg_temp.scn_race_late(p_email text) returns text language plpgsql as $f$
declare b jsonb; v_link text; v_uid uuid;
begin
  perform pg_temp.new_hour();
  b := pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000b1', p_email, 'owner');
  update public.member_invitations set sending_until = now() - interval '1 second' where id = (b ->> 'invitation_id')::uuid;
  perform pg_temp.invite('1e450000-0000-4000-8000-0000000000a1', p_email, 'viewer');
  v_link := pg_temp.auth_invite(p_email, now() + interval '1 second');
  v_uid := pg_temp.account(p_email);
  begin
    perform pg_temp.inv_sent('1e450000-0000-4000-8000-0000000000b1', b ->> 'invitation_id', v_uid, now() + interval '1 second');
    return 'race late: B''s email, which names A, was recorded for B';
  exception when sqlstate 'QA409' then null;
  end;
  if pg_temp.auth_click(v_link) is null then return 'race late: the live link was refused'; end if;
  if pg_temp.company_of(v_uid) is not null then
    return format('race late: the email naming A bound %s', pg_temp.company_of(v_uid));
  end if;
  return null;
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
  -- creating, renewing and recording an invitation: no browser role at all — an owner straight to PostgREST (the R3
  -- squat: an invitation with no email) is refused; only the Edge Function's service role calls these
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', ''x@new.example'', ''viewer'')', '42501')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.resend_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', gen_random_uuid())', '42501')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.invitation_sent_as(''1e450000-0000-4000-8000-0000000000a1'', gen_random_uuid(), gen_random_uuid(), now())', '42501')),
  (pg_temp.refused_as(null, 'select public.begin_invitation_as(null, ''x@new.example'', ''viewer'')', '42501')),
  -- the service role still checks the uid it is given (the one Auth confirmed): an owner of a company, or nothing
  (pg_temp.refused_svc('select public.begin_invitation_as(null, ''x@new.example'', ''viewer'')', 'QA401')),
  (pg_temp.refused_svc('select public.resend_invitation_as(null, gen_random_uuid())', 'QA401')),
  (pg_temp.refused_svc('select public.invitation_sent_as(null, gen_random_uuid(), gen_random_uuid(), now())', 'QA401')),
  (pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000a2'', ''x@new.example'', ''viewer'')', 'QA403')),
  (pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000a3'', ''x@new.example'', ''viewer'')', 'QA403')),
  (pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000c1'', ''x@new.example'', ''viewer'')', 'QA403')),
  (pg_temp.refused_svc('select public.begin_invitation_as(gen_random_uuid(), ''x@new.example'', ''viewer'')', 'QA403')),
  (pg_temp.refused_svc('select public.resend_invitation_as(''1e450000-0000-4000-8000-0000000000a3'', gen_random_uuid())', 'QA403')),
  (pg_temp.refused_svc('select public.invitation_sent_as(''1e450000-0000-4000-8000-0000000000a2'', gen_random_uuid(), gen_random_uuid(), now())', 'QA403')),
  -- the dashboard's own acts
  (pg_temp.refused_as(null, 'select public.revoke_invitation(gen_random_uuid())', 'QA401')),
  (pg_temp.refused_as(null, 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000a2'', ''viewer'')', 'QA401')),
  (pg_temp.refused_as(null, 'select public.remove_member(''1e450000-0000-4000-8000-0000000000a2'')', 'QA401')),
  (pg_temp.refused_as(null, 'select public.restore_member(''1e450000-0000-4000-8000-0000000000a2'')', 'QA401')),
  (pg_temp.refused_as(null, 'select public.team_overview()', 'QA401')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a2', 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000a3'', ''owner'')', 'QA403')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a3', 'select public.remove_member(''1e450000-0000-4000-8000-0000000000a2'')', 'QA403')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a2', 'select public.restore_member(''1e450000-0000-4000-8000-0000000000a3'')', 'QA403')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a2', 'select public.revoke_invitation(gen_random_uuid())', 'QA403')),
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
  (pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', ''x@new.example'', ''viewer'')', 'QA403')),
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

-- ── 6. invitations: created and renewed only through the Edge Function's service-role calls ──
insert into tm_seen values ('inv_1', pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000a1', '  New.Person@Example.TEST ', 'reviewer'));
select pg_temp.check(v ->> 'email' = 'new.person@example.test' and v ->> 'role' = 'reviewer' and v ->> 'created' = 'true' and v ->> 'state' = 'pending'
                     and (v ->> 'expires_at')::timestamptz = now() + interval '7 days' and v -> 'account_id' = 'null'
                     and v ->> 'company' = 'Team Tenant A' and v ->> 'invited_by' = 'owner-a@test.local', format('begin_invitation_as: %s', v)) from tm_seen where k = 'inv_1';
-- a company name that is not plain text is left out of the email
update public.tenants set name = 'Team <b>A</b>' where id = '0e450000-0000-4000-8000-0000000000a1';
select pg_temp.check(public.invitation_sender('0e450000-0000-4000-8000-0000000000a1', 'x@y.example') = '{"company": null, "invited_by": "x@y.example"}'::jsonb,
                     'a company name with markup reaches the invite email');
update public.tenants set name = 'Team Tenant A' where id = '0e450000-0000-4000-8000-0000000000a1';
select pg_temp.check((select count(*) from public.audit_log a, tm_seen s where s.k = 'inv_1' and a.event = 'member_invited' and a.tenant_id = '0e450000-0000-4000-8000-0000000000a1'
                       and a.actor_uid = '1e450000-0000-4000-8000-0000000000a1' and a.actor_email = 'owner-a@test.local'
                       and a.detail = jsonb_build_object('invitation_id', s.v ->> 'invitation_id', 'role', 'reviewer')) = 1,
                     'no audit row (naming the owner, without the address) for the invitation');
-- the same address and role again, at once: inside the cooldown; another role: the open invitation stands
select pg_temp.fail(m) from (values
  (pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', ''new.person@example.test'', ''reviewer'')', 'QA429', 'cooldown')),
  (pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', ''NEW.PERSON@example.test'', ''viewer'')', 'QA409', 'invitation_pending'))
) t(m) where m is not null;
-- a minute later: the same invitation, resent
update public.member_invitations set last_sent_at = now() - interval '61 seconds' where email = 'new.person@example.test';
insert into tm_seen values ('inv_again', pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000a1', 'new.person@example.test', 'reviewer'));
select pg_temp.check(a.v ->> 'invitation_id' = b.v ->> 'invitation_id' and b.v ->> 'created' = 'false', format('not idempotent: %s then %s', a.v, b.v))
  from tm_seen a, tm_seen b where a.k = 'inv_1' and b.k = 'inv_again';
select pg_temp.check((select count(*) from public.member_invitations where email = 'new.person@example.test') = 1
                     and (select send_count from public.member_invitations where email = 'new.person@example.test') = 2, 'a second invitation row, or the send not counted');
select pg_temp.check(exists (select 1 from public.audit_log a, tm_seen s where s.k = 'inv_1' and a.event = 'invitation_resent' and a.detail ->> 'invitation_id' = s.v ->> 'invitation_id'),
                     'no audit row for the resend');
-- while A's email to the address is in flight (A's begin ran, its record has not), another company waits: one answer,
-- naming no company (QA429 address_busy) — A's own company is not held up by it (the cooldown above answered)
select pg_temp.fail(m) from (values
  (pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000b1'', ''new.person@example.test'', ''viewer'')', 'QA429', 'address_busy'))
) t(m) where m is not null;
-- A's function ends the lease (its email failed: an abort)
select pg_temp.check(pg_temp.inv_abort('1e450000-0000-4000-8000-0000000000a1', v ->> 'invitation_id') ->> 'released' = 'true', 'the abort released nothing') from tm_seen where k = 'inv_1';
-- companies do not block each other: B invites the same address (its own invitation and role); A's stays open
insert into tm_seen values ('inv_b', pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000b1', 'new.person@example.test', 'viewer'));
select pg_temp.check(v ->> 'created' = 'true'
  and (select string_agg(t.name || ':' || i.role, ',' order by t.name) from public.member_invitations i join public.tenants t on t.id = i.tenant_id
        where i.email = 'new.person@example.test' and i.state = 'pending') = 'Other Company B:viewer,Team Tenant A:reviewer',
  format('a second company could not invite an address the first has an open invitation for: %s', v)) from tm_seen where k = 'inv_b';
-- B's own open invitation (A never invited it)
select pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000b1', 'b-only@new.example', 'viewer');
-- members, other companies, accounts without a company
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000c2', 'authenticated', 'authenticated', 'awaiting@new.example', now(), now());
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.remove_member(''1e450000-0000-4000-8000-0000000000a3'')');
select pg_temp.fail(m) from (values
  (pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', ''Reviewer-A@test.local'', ''viewer'')', 'QA409', 'already_member')),
  (pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', ''viewer-a@test.local'', ''viewer'')', 'QA409', 'removed_member')),
  (pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', ''member-b@test.local'', ''viewer'')', 'QA422', 'not_invitable')),
  (pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', ''unconfirmed-b@test.local'', ''viewer'')', 'QA422', 'not_invitable')),
  (pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', ''nobody@test.local'', ''viewer'')', 'QA422', 'not_invitable')),
  -- a sign-up still awaiting its confirmation (never invited)
  (pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', ''awaiting@new.example'', ''viewer'')', 'QA422', 'not_invitable')),
  (pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', ''not an address'', ''viewer'')', '22023')),
  (pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', ''x@new.example'', ''admin'')', '22023')),
  (pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', ''x@new.example'', null)', '22023'))
) t(m) where m is not null;
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.restore_member(''1e450000-0000-4000-8000-0000000000a3'')');
-- one generic refusal: the message never names the other company
do $$
begin
  perform pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000a1', 'member-b@test.local', 'viewer');
  perform pg_temp.fail('the other company''s member was invited');
exception when others then
  if sqlerrm like '%Other Company%' or sqlerrm like '%0e450000-0000-4000-8000-0000000000b1%' then
    perform pg_temp.fail(format('the generic refusal names the other company: %s', sqlerrm));
  end if;
end $$;
-- resend and revoke
select pg_temp.fail(m) from (values
  (pg_temp.refused_svc('select public.resend_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', gen_random_uuid())', 'QA404')),
  (pg_temp.refused_svc(format('select public.resend_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', %L)', (select id from public.member_invitations where email = 'b-only@new.example')), 'QA404')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', format('select public.revoke_invitation(%L)', (select id from public.member_invitations where email = 'b-only@new.example')), 'QA404')),
  (pg_temp.refused_svc(format('select public.resend_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', %L)', (select v ->> 'invitation_id' from tm_seen where k = 'inv_1')), 'QA429', 'cooldown'))
) t(m) where m is not null;
insert into tm_seen values ('rv_1', pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', format('select public.revoke_invitation(%L)', (select v ->> 'invitation_id' from tm_seen where k = 'inv_1'))));
insert into tm_seen values ('rv_2', pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', format('select public.revoke_invitation(%L)', (select v ->> 'invitation_id' from tm_seen where k = 'inv_1'))));
select pg_temp.check(a.v ->> 'state' = 'revoked' and b.v = a.v, format('revoke: %s then %s', a.v, b.v)) from tm_seen a, tm_seen b where a.k = 'rv_1' and b.k = 'rv_2';
select pg_temp.check((select count(*) from public.audit_log a, tm_seen s where s.k = 'inv_1' and a.event = 'invitation_revoked' and a.detail ->> 'invitation_id' = s.v ->> 'invitation_id') = 1,
                     'revoke: not exactly one audit row');
select pg_temp.check((select state from public.member_invitations i, tm_seen s where s.k = 'inv_b' and i.id = (s.v ->> 'invitation_id')::uuid) = 'pending',
                     'revoking A''s invitation touched B''s');
select pg_temp.fail(m) from (values
  (pg_temp.refused_svc(format('select public.resend_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', %L)', (select v ->> 'invitation_id' from tm_seen where k = 'inv_1')), 'QA410', 'revoked'))
) t(m) where m is not null;
-- an expired one
select pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000a1', 'late@new.example', 'viewer');
update public.member_invitations set expires_at = now() - interval '1 second', last_sent_at = now() - interval '8 days' where email = 'late@new.example';
select pg_temp.fail(m) from (values
  (pg_temp.refused_svc(format('select public.resend_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', %L)', (select id from public.member_invitations where email = 'late@new.example')), 'QA410', 'expired'))
) t(m) where m is not null;
-- ... and its address may be invited afresh (the stale one is closed first)
insert into tm_seen values ('late_again', pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000a1', 'late@new.example', 'reviewer'));
select pg_temp.check(v ->> 'created' = 'true' and (select state from public.member_invitations where email = 'late@new.example' and role = 'viewer') = 'expired',
                     format('an expired invitation blocked a new one: %s', v)) from tm_seen where k = 'late_again';
-- the owner's view lists its own; never B's
select pg_temp.check(jsonb_path_exists(pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.team_overview()'), '$.invitations[*] ? (@.email == "late@new.example" && @.state == "pending")')
                     and not jsonb_path_exists(pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.team_overview()'), '$.invitations[*] ? (@.email == "b-only@new.example")')
                     and not jsonb_path_exists(pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.team_overview()'), '$.invitations[*] ? (@.role == "viewer" && @.email == "new.person@example.test")'),
                     'the owner''s invitations are wrong');

-- ── 7. binding: only the link Auth emailed for THIS invitation binds, and only to its company ──
select pg_temp.new_hour();
-- 7a A invites invitee@new.example as reviewer; the account's user_metadata claims B's ownership — never read
insert into tm_seen values ('bind', pg_temp.invite('1e450000-0000-4000-8000-0000000000a1', 'Invitee@New.Example', 'reviewer'));
update auth.users set raw_user_meta_data = '{"tenant_id": "0e450000-0000-4000-8000-0000000000b1", "role": "owner"}' where id = (select (v ->> 'user_id')::uuid from tm_seen where k = 'bind');
select pg_temp.check(i.user_id = u.id and i.token_issued_at = u.invited_at, format('the email''s token was not recorded: %s', to_jsonb(i)))
  from tm_seen s join public.member_invitations i on i.id = (s.v ->> 'invitation_id')::uuid join auth.users u on u.id = (s.v ->> 'user_id')::uuid where s.k = 'bind';
select pg_temp.check(not exists (select 1 from public.profiles p, tm_seen s where s.k = 'bind' and p.user_id = (s.v ->> 'user_id')::uuid), 'a profile before the invitee clicked');
select pg_temp.check(pg_temp.auth_click(v ->> 'link') = (v ->> 'user_id')::uuid, 'the live link was refused') from tm_seen where k = 'bind';
select pg_temp.check(pg_temp.company_of((v ->> 'user_id')::uuid) = 'A:reviewer' and (select joined_at from public.profiles where user_id = (v ->> 'user_id')::uuid) is not null,
                     format('the invitee was not bound to the inviting company with the invited role: %s', pg_temp.company_of((v ->> 'user_id')::uuid))) from tm_seen where k = 'bind';
select pg_temp.check((select state from public.member_invitations where id = (v ->> 'invitation_id')::uuid) = 'accepted', 'the invitation was not accepted') from tm_seen where k = 'bind';
select pg_temp.check(exists (select 1 from public.audit_log a where a.event = 'invitation_accepted' and a.tenant_id = '0e450000-0000-4000-8000-0000000000a1'
                              and a.actor_uid = (v ->> 'user_id')::uuid and a.detail ->> 'invitation_id' = v ->> 'invitation_id'), 'the acceptance has no audit row')
  from tm_seen where k = 'bind';
select pg_temp.check(pg_temp.as_user(v ->> 'user_id', 'select to_jsonb(public.auth_role())') = '"reviewer"', 'the invitee has no role') from tm_seen where k = 'bind';
select pg_temp.fail(m) from (values
  (pg_temp.refused_svc(format('select public.resend_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', %L)', (select v ->> 'invitation_id' from tm_seen where k = 'bind')), 'QA410', 'accepted')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', format('select public.revoke_invitation(%L)', (select v ->> 'invitation_id' from tm_seen where k = 'bind')), 'QA410', 'accepted'))
) t(m) where m is not null;
-- a second confirmation (an email change confirmed later) changes nothing
update auth.users set email_confirmed_at = now() + interval '1 minute' where id = (select (v ->> 'user_id')::uuid from tm_seen where k = 'bind');
select pg_temp.check((select count(*) from public.profiles p, tm_seen s where s.k = 'bind' and p.user_id = (s.v ->> 'user_id')::uuid) = 1, 'a second profile');

-- 7b invitation_sent_as records only the token Auth issued for this invitation's own email
insert into tm_seen values ('rec', pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000a1', 'record@new.example', 'viewer'));
select pg_temp.auth_invite('record@new.example', now());
select pg_temp.auth_invite('record-other@new.example', now());
-- an account whose token Auth issued an hour before this invitation was sent (another invite, long ago)
select pg_temp.auth_invite('old-token@new.example', now() - interval '1 hour');
insert into tm_seen values ('rec_old', pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000a1', 'old-token@new.example', 'viewer'));
-- an account already confirmed
insert into tm_seen values ('rec_conf', pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000a1', 'confirmed@new.example', 'viewer'));
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, invited_at, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', 'confirmed@new.example', now(), now(), now(), now());
-- an account that has a company (owner SQL)
insert into tm_seen values ('rec_prof', pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000a1', 'has-company@new.example', 'viewer'));
select pg_temp.auth_invite('has-company@new.example', now());
insert into public.profiles (user_id, tenant_id, role) select pg_temp.account('has-company@new.example'), '0e450000-0000-4000-8000-0000000000b1', 'viewer';
-- a revoked invitation
insert into tm_seen values ('rec_rev', pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000a1', 'sent-revoked@new.example', 'viewer'));
select pg_temp.auth_invite('sent-revoked@new.example', now());
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', format('select public.revoke_invitation(%L)', (select v ->> 'invitation_id' from tm_seen where k = 'rec_rev')));
-- an account whose display data names another company (its first invite was another company's: Auth keeps those words)
insert into tm_seen values ('rec_words', pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000a1', 'words@new.example', 'viewer'));
select pg_temp.auth_invite('words@new.example', now());
select pg_temp.auth_words('words@new.example', '{"company": "Other Company B", "invited_by": "owner-b@test.local"}');
-- every other account carries this company's words, so each case below fails on its own condition only
select pg_temp.auth_words(e, (select v from tm_seen where k = 'rec'))
  from unnest(array['record@new.example', 'record-other@new.example', 'old-token@new.example', 'confirmed@new.example',
                    'has-company@new.example', 'sent-revoked@new.example']) e;
create temp table tm_sent (k text primary key, sql text, state text, hint text) on commit drop;
grant select on tm_sent to service_role;
insert into tm_sent
select x.k, format('select public.invitation_sent_as(%L, %L, %L, %L)', x.owner, s.v ->> 'invitation_id', pg_temp.account(x.email), x.at), x.state, x.hint
  from (values
    ('address',       'rec',      '1e450000-0000-4000-8000-0000000000a1', 'record-other@new.example', now(),                      'QA409', 'token_mismatch'),
    ('token',         'rec',      '1e450000-0000-4000-8000-0000000000a1', 'record@new.example',       now() + interval '1 second', 'QA409', 'token_mismatch'),
    ('older',         'rec_old',  '1e450000-0000-4000-8000-0000000000a1', 'old-token@new.example',    now() - interval '1 hour',   'QA409', 'token_mismatch'),
    ('confirmed',     'rec_conf', '1e450000-0000-4000-8000-0000000000a1', 'confirmed@new.example',    now(),                      'QA409', 'token_mismatch'),
    ('company',       'rec_prof', '1e450000-0000-4000-8000-0000000000a1', 'has-company@new.example',  now(),                      'QA409', 'token_mismatch'),
    ('revoked',       'rec_rev',  '1e450000-0000-4000-8000-0000000000a1', 'sent-revoked@new.example', now(),                      'QA410', 'revoked'),
    ('words',         'rec_words', '1e450000-0000-4000-8000-0000000000a1', 'words@new.example',       now(),                      'QA409', 'token_mismatch'),
    ('other company', 'rec',      '1e450000-0000-4000-8000-0000000000b1', 'record@new.example',       now(),                      'QA404', null)
  ) x(k, seen, owner, email, at, state, hint)
  join tm_seen s on s.k = x.seen;
with r as materialized (select k, pg_temp.refused_svc(sql, state, hint) as m from tm_sent)
insert into tm_failures select 'invitation_sent_as ' || k || ': ' || m from r where m is not null;
select pg_temp.check((select count(*) from tm_sent) = 8, 'the invitation_sent_as cases are missing');
insert into tm_seen values ('rec_ok', pg_temp.inv_sent('1e450000-0000-4000-8000-0000000000a1', (select v ->> 'invitation_id' from tm_seen where k = 'rec'), pg_temp.account('record@new.example'), now()));
select pg_temp.check(s.v ->> 'recorded' = 'true' and i.user_id = pg_temp.account('record@new.example') and i.token_issued_at = now(), format('the right token was not recorded: %s', s.v))
  from tm_seen s, tm_seen r, public.member_invitations i where s.k = 'rec_ok' and r.k = 'rec' and i.id = (r.v ->> 'invitation_id')::uuid;

-- 7c–7l the attacks and the edge cases, one scenario each (null: the rule held); §9 re-runs each with its guard removed
-- R2 with A's link surviving (as if this database had refused the kill): it still binds the invitee to no one
select pg_temp.mutate('public.invitation_kill_link(uuid)', 'delete from auth.one_time_tokens t', 'perform 1 from auth.one_time_tokens t');
select pg_temp.mutate('public.invitation_kill_link(uuid)', 'update auth.users u set confirmation_token = '''' where', 'perform 1 from auth.users u where');
select pg_temp.fail(m) from (values (pg_temp.scn_capture_survived('victim-survived@new.example'))) t(m) where m is not null;
select pg_temp.restore('public.invitation_kill_link(uuid)');
select pg_temp.fail(m) from (values
  (pg_temp.scn_unrecorded('unrecorded@new.example')),
  (pg_temp.scn_signup_hijack('target@new.example')),
  (pg_temp.scn_capture('victim@new.example')),
  (pg_temp.scn_unrecorded_reinvite('reinvite@new.example')),
  (pg_temp.scn_older_token('older@new.example')),
  (pg_temp.scn_oauth('oauth@new.example')),
  (pg_temp.scn_resend_window('window-begin@new.example', 'begin')),
  (pg_temp.scn_resend_window('window-resend@new.example', 'resend')),
  (pg_temp.scn_two_companies('shared@new.example')),
  (pg_temp.scn_two_companies_resend('shared2@new.example')),
  (pg_temp.scn_revoke('revoked@new.example')),
  (pg_temp.scn_revoke_other('revoked2@new.example')),
  (pg_temp.scn_expired('expired@new.example')),
  (pg_temp.scn_moved('moved@new.example')),
  (pg_temp.scn_revoked_live('revoked-live@new.example')),
  (pg_temp.scn_reinvite_after_revoke('again@new.example')),
  (pg_temp.scn_kill_confirm('kill@new.example')),
  (pg_temp.scn_lease_holds('lease@new.example')),
  (pg_temp.scn_lease_resend('lease-resend@new.example')),
  (pg_temp.scn_lease_released('lease-sent@new.example')),
  (pg_temp.scn_lease_aborted('lease-abort@new.example')),
  (pg_temp.scn_lease_expires('lease-expired@new.example')),
  (pg_temp.scn_race_late('race-late@new.example'))
) t(m) where m is not null;
-- the company whose invitation was superseded gets the generic refusal (it never learns which company)
select pg_temp.fail(m) from (values
  (pg_temp.refused_svc(format('select public.resend_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', %L)',
     (select id from public.member_invitations where email = 'shared@new.example' and tenant_id = '0e450000-0000-4000-8000-0000000000a1')), 'QA422', 'not_invitable')),
  (pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', ''shared@new.example'', ''reviewer'')', 'QA422', 'not_invitable'))
) t(m) where m is not null;
select pg_temp.check(exists (select 1 from public.audit_log a where a.event = 'invitation_revoked' and a.detail ->> 'link_revoked' = 'true'
                              and a.detail ->> 'invitation_id' = (select id::text from public.member_invitations where email = 'revoked@new.example')),
                     'the revoke''s audit row does not say the link is dead');
select pg_temp.check(not exists (select 1 from public.audit_log a where a.event in ('member_invited', 'invitation_resent', 'invitation_revoked', 'invitation_accepted') and a.detail ? 'email'
                                   and a.tenant_id in ('0e450000-0000-4000-8000-0000000000a1', '0e450000-0000-4000-8000-0000000000b1')),
                     'an invitation''s audit row carries the invitee''s address (every member reads audit_log)');

-- 7m the company's hourly cap and open cap
select pg_temp.new_hour();
insert into public.audit_log (tenant_id, event, actor_type, detail)
select '0e450000-0000-4000-8000-0000000000b1', 'member_invited', 'user', '{}'::jsonb from generate_series(1, 20);
select pg_temp.fail(m) from (values
  (pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000b1'', ''cap@new.example'', ''viewer'')', 'QA429', 'tenant_hourly'))
) t(m) where m is not null;
insert into public.member_invitations (tenant_id, email, role, expires_at, last_sent_at)
select '0e450000-0000-4000-8000-0000000000a1', format('bulk%s@new.example', g), 'viewer', now() + interval '1 day', now() - interval '2 hours'
  from generate_series(1, 50 - (select count(*) from public.member_invitations where tenant_id = '0e450000-0000-4000-8000-0000000000a1' and state = 'pending')) g;
select pg_temp.fail(m) from (values
  (pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', ''fifty-first@new.example'', ''viewer'')', 'QA429', 'too_many_pending'))
) t(m) where m is not null;
delete from public.member_invitations where email like 'bulk%@new.example';

-- ── 8. access ──
-- every team act serialises on the company BEFORE reading the caller's role (a concurrent demotion is seen): team_owner_of
-- is VOLATILE and takes the lock before it reads the role
create function pg_temp.lock_first() returns text language plpgsql as $f$
declare d text := pg_get_functiondef('public.team_owner_of(text, uuid)'::regprocedure);
begin
  if (select provolatile from pg_proc where oid = 'public.team_owner_of(text, uuid)'::regprocedure) <> 'v'
     or (select provolatile from pg_proc where oid = 'public.team_owner(text)'::regprocedure) <> 'v' then
    return 'team_owner / team_owner_of is not VOLATILE (it would read the role from the call''s snapshot)';
  end if;
  if position('pg_advisory_xact_lock' in d) = 0 or position('pg_advisory_xact_lock' in d) > position('v_role := (select p.role' in d) then
    return 'team_owner_of reads the caller''s role before it takes the company''s lock';
  end if;
  return null;
end $f$;
do $$
declare f text; r text;
begin
  if not (select relrowsecurity from pg_class where oid = 'public.member_invitations'::regclass) then
    perform pg_temp.fail('member_invitations has RLS off');
  end if;
  if exists (select 1 from pg_policy where polrelid = 'public.member_invitations'::regclass) then
    perform pg_temp.fail('member_invitations has a policy (only the functions read it)');
  end if;
  if has_table_privilege('authenticated', 'public.member_invitations', 'SELECT') or has_table_privilege('service_role', 'public.member_invitations', 'SELECT')
     or has_table_privilege('anon', 'public.member_invitations', 'SELECT') then
    perform pg_temp.fail('an API role reads member_invitations');
  end if;
  perform pg_temp.fail(format('%s is not SECURITY DEFINER with a pinned search_path', x))
    from unnest(array['public.begin_invitation_as(uuid, text, text)', 'public.resend_invitation_as(uuid, uuid)', 'public.invitation_sent_as(uuid, uuid, uuid, timestamptz)',
                      'public.revoke_invitation(uuid)', 'public.set_member_role(uuid, text)', 'public.remove_member(uuid)', 'public.restore_member(uuid)',
                      'public.team_overview()', 'public.accept_invited_user()', 'public.invitation_abort_as(uuid, uuid)']) x
   where not exists (select 1 from pg_proc p where p.oid = x::regprocedure and p.prosecdef and p.proconfig @> array['search_path=public']);
  -- the browser-callable invitation functions and the old link trigger are gone
  perform pg_temp.fail(format('%s still exists', x))
    from unnest(array['public.begin_invitation(text, text)', 'public.resend_invitation(uuid)', 'public.link_invited_user()']) x
   where to_regprocedure(x) is not null;
  if exists (select 1 from pg_trigger where tgrelid = 'auth.users'::regclass and tgname = 'quoteagent_link_invited_user') then
    perform pg_temp.fail('the old link trigger is still on auth.users');
  end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'auth.users'::regclass and tgname = 'quoteagent_accept_invited_user') then
    perform pg_temp.fail('trigger quoteagent_accept_invited_user on auth.users is missing');
  end if;
  r := pg_temp.lock_first();
  if r is not null then perform pg_temp.fail(r); end if;
  -- creating, renewing and recording: the service role only (the Edge Function), never a browser role
  foreach f in array array['public.begin_invitation_as(uuid, text, text)', 'public.resend_invitation_as(uuid, uuid)', 'public.invitation_sent_as(uuid, uuid, uuid, timestamptz)',
                           'public.invitation_abort_as(uuid, uuid)'] loop
    if has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE') or not has_function_privilege('service_role', f, 'EXECUTE') then
      perform pg_temp.fail(format('%s is not service-role only', f));
    end if;
  end loop;
  foreach f in array array['public.team_owner_of(text, uuid)', 'public.invitation_account(text)', 'public.invitation_kill_link(uuid)',
                           'public.invitation_address_free(uuid, text, text)', 'public.display_text(text, integer)'] loop
    if has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE') or has_function_privilege('service_role', f, 'EXECUTE') then
      perform pg_temp.fail(format('%s is callable by an API role (internal only)', f));
    end if;
  end loop;
end $$;
-- display text: a control character becomes a space; format characters (bidi override U+202E, zero-width, tags, soft
-- hyphen) go; the fixture's reviewer is named Reviewer + BEL + U+202E + A and the team page shows "Reviewer A" (§3)
select pg_temp.check(public.display_text(U&'Ada\202E evil\200B x\+0E0041y\00ADz', 80) = 'Ada evil xyz',
                     format('display_text kept a format character: %s', public.display_text(U&'Ada\202E evil\200B x\+0E0041y\00ADz', 80)));
select pg_temp.check(public.display_text(U&' \202E\200F\FEFF ', 80) is null and public.display_text('abcdef', 3) = 'abc' and public.display_text('a' || chr(10) || 'b', 80) = 'a b'
                     and public.display_text(null, 80) is null, 'display_text: nothing left, the cut or a control character');

-- the trigger never blocks Auth's write: a failure inside is a WARNING and the account simply gets no company
select pg_temp.mutate('public.accept_invited_user()', 'select * into v_inv', 'perform 1 / 0; select * into v_inv');
do $$
declare v jsonb := pg_temp.invite('1e450000-0000-4000-8000-0000000000a1', 'boom@new.example', 'viewer');
begin
  -- (the click in a statement of its own: a later statement sees its write)
  if pg_temp.auth_click(v ->> 'link') is null then
    perform pg_temp.fail('a failing trigger: the live link was refused');
  end if;
  if not exists (select 1 from auth.users where id = (v ->> 'user_id')::uuid and email_confirmed_at is not null) then
    perform pg_temp.fail('a failing trigger blocked Auth''s write');
  end if;
  if exists (select 1 from public.profiles where user_id = (v ->> 'user_id')::uuid) then
    perform pg_temp.fail('a failing trigger still bound the account');
  end if;
exception when others then
  perform pg_temp.fail(format('a failing trigger blocked Auth''s write: %s %s', sqlstate, sqlerrm));
end $$;
select pg_temp.restore('public.accept_invited_user()');

-- ── 9. every guard has teeth ──
-- A mutation run records its check's OUTCOME: 'ret:' and what the check returned ('ret:<null>' for nothing), or 'err:',
-- the SQLSTATE, the hint and the message it raised. Whatever the check did is undone (a subtransaction rolled back), so a
-- mutation that let an act through leaves the fixture as it was. A run is caught only when its outcome is the one
-- expected for THAT guard's removal (a LIKE pattern per run) — an unrelated error (a setup that raised, a broken check) is
-- reported as not caught, never counted.
create function pg_temp.outcome(p_check text) returns text language plpgsql as $f$
declare v text; r text; h text;
begin
  begin
    execute p_check into v;
    r := 'ret:' || coalesce(v, '<null>');
    raise exception 'undo' using errcode = 'QAUND';
  exception
    when sqlstate 'QAUND' then null;
    when others then
      get stacked diagnostics h = pg_exception_hint;
      r := 'err:' || sqlstate || ':' || coalesce(h, '') || ' ' || sqlerrm;
  end;
  return r;
end $f$;
-- the harness itself: a run whose setup raises is NOT a catch. R1's scenario on a member's address fails in its own begin
-- (QA409 already_member) — nothing to do with the token rule R1's run is about — so it must not match R1's expectation.
insert into tm_seen values ('harness', to_jsonb(pg_temp.outcome($q$select pg_temp.scn_signup_hijack('reviewer-a@test.local')$q$)));
select pg_temp.check(not ((v #>> '{}') like 'ret:R1:%') and (v #>> '{}') like 'err:QA409:already_member %',
                     format('the harness counts a setup error as a catch: %s', v)) from tm_seen where k = 'harness';
-- M1 the session guard
select pg_temp.mutate('public.team_owner_of(text, uuid)', 'if uid is null then', 'if false then');
insert into mut_runs select 'session', 'ret:%raised QA403 %', pg_temp.outcome($q$select pg_temp.refused_svc('select public.begin_invitation_as(null, ''m1@new.example'', ''viewer'')', 'QA401')$q$);
select pg_temp.restore('public.team_owner_of(text, uuid)');
-- M2 a member of the caller's company is already a member (not "removed")
select pg_temp.mutate('public.begin_invitation_as(uuid, text, text)', 'if v_prof.removed_at is null then', 'if false then');
insert into mut_runs select 'already member', 'ret:%raised QA409 %hint removed_member (%', pg_temp.outcome($q$select pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', ''reviewer-a@test.local'', ''viewer'')', 'QA409', 'already_member')$q$);
select pg_temp.restore('public.begin_invitation_as(uuid, text, text)');
-- M3 the owner guard
select pg_temp.mutate('public.team_owner_of(text, uuid)', 'if v_role is distinct from ''owner'' then', 'if false then');
insert into mut_runs select 'owner', 'ret:%was not refused%', pg_temp.outcome($q$select pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000a2'', ''m3@new.example'', ''viewer'')', 'QA403')$q$);
select pg_temp.restore('public.team_owner_of(text, uuid)');
-- M4 the removed flag in auth_tenant_id
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.remove_member(''1e450000-0000-4000-8000-0000000000a3'')');
select pg_temp.mutate('public.auth_tenant_id()', 'and removed_at is null', '');
insert into mut_runs select 'removed tenant', 'ret:reads', pg_temp.outcome($q$select case when (pg_temp.as_user('1e450000-0000-4000-8000-0000000000a3', 'select to_jsonb((select count(*) from public.quote_requests))'))::int <> 0 then 'reads' end$q$);
select pg_temp.restore('public.auth_tenant_id()');
-- M5 the removed flag in auth_role
select pg_temp.mutate('public.auth_role()', 'and removed_at is null', '');
insert into mut_runs select 'removed role', 'ret:has a role', pg_temp.outcome($q$select case when pg_temp.as_user('1e450000-0000-4000-8000-0000000000a3', 'select to_jsonb(public.auth_role())') <> 'null' then 'has a role' end$q$);
select pg_temp.restore('public.auth_role()');
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.restore_member(''1e450000-0000-4000-8000-0000000000a3'')');
-- M6 the last owner in set_member_role
select pg_temp.mutate('public.set_member_role(uuid, text)', 'if v_mem.role = ''owner'' and public.other_owners(v_me.tenant, v_mem.user_id) = 0 then', 'if false then');
insert into mut_runs select 'last owner role', 'ret:%was not refused%', pg_temp.outcome($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000a1'', ''viewer'')', 'QA409', 'last_owner')$q$);
select pg_temp.restore('public.set_member_role(uuid, text)');
-- M7 the last owner in remove_member
select pg_temp.mutate('public.remove_member(uuid)', 'if v_mem.role = ''owner'' and public.other_owners(v_me.tenant, v_mem.user_id) = 0 then', 'if false then');
insert into mut_runs select 'last owner remove', 'ret:%was not refused%', pg_temp.outcome($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.remove_member(''1e450000-0000-4000-8000-0000000000a1'')', 'QA409', 'last_owner')$q$);
select pg_temp.restore('public.remove_member(uuid)');
-- M8 the owner count only counts active owners (a removed owner would let the last active one go)
select pg_temp.mutate('public.other_owners(uuid, uuid)', 'and p.removed_at is null', '');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000a9', 'authenticated', 'authenticated', 'gone-owner-a@test.local', now(), now(), now());
insert into public.profiles (user_id, tenant_id, role, removed_at) values ('1e450000-0000-4000-8000-0000000000a9', '0e450000-0000-4000-8000-0000000000a1', 'owner', now());
insert into mut_runs select 'active owners', 'ret:%was not refused%', pg_temp.outcome($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000a1'', ''viewer'')', 'QA409', 'last_owner')$q$);
select pg_temp.restore('public.other_owners(uuid, uuid)');
delete from public.profiles where user_id = '1e450000-0000-4000-8000-0000000000a9';
-- M9 the member's company (set_member_role on another company's member)
select pg_temp.mutate('public.team_member(text, uuid, uuid)', 'where p.user_id = p_user_id and p.tenant_id = p_tenant', 'where p.user_id = p_user_id');
insert into mut_runs select 'member company', 'ret:%was not refused%', pg_temp.outcome($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000b2'', ''viewer'')', 'QA404')$q$);
select pg_temp.restore('public.team_member(text, uuid, uuid)');
-- M10 a removed member's role cannot be changed
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.remove_member(''1e450000-0000-4000-8000-0000000000a3'')');
select pg_temp.mutate('public.set_member_role(uuid, text)', 'if v_mem.removed_at is not null then', 'if false then');
insert into mut_runs select 'removed role change', 'ret:%was not refused%', pg_temp.outcome($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000a1', 'select public.set_member_role(''1e450000-0000-4000-8000-0000000000a3'', ''owner'')', 'QA409', 'removed_member')$q$);
select pg_temp.restore('public.set_member_role(uuid, text)');
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000a1', 'select public.restore_member(''1e450000-0000-4000-8000-0000000000a3'')');
-- M11 another company's member is not invitable
select pg_temp.mutate('public.begin_invitation_as(uuid, text, text)', 'raise exception ''begin_invitation: that address cannot be invited'' using errcode = ''QA422'', hint = ''not_invitable'';
    end if;
    -- no company', 'null;
    end if;
    -- no company');
insert into mut_runs select 'other company member', 'ret:%was not refused%', pg_temp.outcome($q$select pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', ''unconfirmed-b@test.local'', ''viewer'')', 'QA422', 'not_invitable')$q$);
select pg_temp.restore('public.begin_invitation_as(uuid, text, text)');
-- M12 invitations are per company: another company's open invitation is not the caller's
-- (B's open invitation written directly: B is at its hourly cap for M15)
insert into public.member_invitations (tenant_id, email, role, expires_at, last_sent_at)
values ('0e450000-0000-4000-8000-0000000000b1', 'm12@new.example', 'viewer', now() + interval '7 days', now());
select pg_temp.mutate('public.begin_invitation_as(uuid, text, text)', 'where i.tenant_id = v_me.tenant and i.email = v_email and i.state = ''pending'' for update', 'where i.email = v_email and i.state = ''pending'' for update');
insert into mut_runs select 'per company', 'err:QA409:invitation_pending %', pg_temp.outcome($q$select case when (pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000a1', 'm12@new.example', 'reviewer')) ->> 'created' = 'true' then null else 'joined' end$q$);
select pg_temp.restore('public.begin_invitation_as(uuid, text, text)');
-- M13 a confirmed (or never-invited) account with no company is not invitable
select pg_temp.mutate('public.begin_invitation_as(uuid, text, text)', 'if v_user.email_confirmed_at is not null or v_user.invited_at is null then', 'if false then');
insert into mut_runs select 'orphan account', 'ret:%was not refused%', pg_temp.outcome($q$select pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', ''nobody@test.local'', ''viewer'')', 'QA422', 'not_invitable')$q$);
select pg_temp.restore('public.begin_invitation_as(uuid, text, text)');
-- M14 the cooldown
select pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000a1', 'm14@new.example', 'viewer');
select pg_temp.mutate('public.invitation_send_allowed(uuid, timestamptz)', 'if p_last_sent is not null and p_last_sent > now() - interval ''60 seconds'' then', 'if false then');
insert into mut_runs select 'cooldown', 'ret:%was not refused%', pg_temp.outcome($q$select pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', ''m14@new.example'', ''viewer'')', 'QA429', 'cooldown')$q$);
select pg_temp.restore('public.invitation_send_allowed(uuid, timestamptz)');
-- M15 the company's hourly cap (B has 20 sends this hour)
select pg_temp.mutate('public.invitation_send_allowed(uuid, timestamptz)', 'and a.created_at > now() - interval ''1 hour'') >= 20 then', 'and a.created_at > now() - interval ''1 hour'') >= 2000 then');
insert into mut_runs select 'hourly cap', 'ret:%was not refused%', pg_temp.outcome($q$select pg_temp.refused_svc('select public.begin_invitation_as(''1e450000-0000-4000-8000-0000000000b1'', ''m15@new.example'', ''viewer'')', 'QA429', 'tenant_hourly')$q$);
select pg_temp.restore('public.invitation_send_allowed(uuid, timestamptz)');
-- M16 the hourly cap counts the caller's company only (A has its own few sends)
select pg_temp.mutate('public.invitation_send_allowed(uuid, timestamptz)', 'where a.tenant_id = p_tenant and', 'where');
insert into mut_runs select 'hourly cap company', 'err:QA429:tenant_hourly %', pg_temp.outcome($q$select case when pg_temp.inv_begin('1e450000-0000-4000-8000-0000000000a1', 'm16@new.example', 'viewer') is null then 'refused' end$q$);
select pg_temp.restore('public.invitation_send_allowed(uuid, timestamptz)');
-- (the two invitations M17 and M18 resend, and the address's other one, are moved past the cooldown and their leases,
-- so a mutated resend shows exactly what its guard stops)
update public.member_invitations set last_sent_at = now() - interval '61 seconds', sending_until = null
 where email in ('b-only@new.example', 'new.person@example.test');
-- M17 resend: the invitation must be the caller's company's
select pg_temp.mutate('public.resend_invitation_as(uuid, uuid)', 'and i.tenant_id = v_me.tenant', '');
insert into mut_runs select 'resend company', 'ret:%was not refused%', pg_temp.outcome(format($q$select pg_temp.refused_svc('select public.resend_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', ''%s'')', 'QA404')$q$,
  (select id from public.member_invitations where email = 'b-only@new.example')));
select pg_temp.restore('public.resend_invitation_as(uuid, uuid)');
-- M18 resend: a revoked invitation stays revoked
select pg_temp.mutate('public.resend_invitation_as(uuid, uuid)', 'if v_inv.state <> ''pending'' then', 'if false then');
insert into mut_runs select 'resend closed', 'ret:%was not refused%', pg_temp.outcome(format($q$select pg_temp.refused_svc('select public.resend_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', ''%s'')', 'QA410', 'revoked')$q$,
  (select v ->> 'invitation_id' from tm_seen where k = 'inv_1')));
select pg_temp.restore('public.resend_invitation_as(uuid, uuid)');
-- M19 binding needs the invite's own token consumed (an auto-confirmed sign-up leaves it: R1)
select pg_temp.mutate('public.accept_invited_user()', 'if exists (select 1 from auth.one_time_tokens', 'if false and exists (select 1 from auth.one_time_tokens');
insert into mut_runs select 'token consumed', 'ret:R1:%', pg_temp.outcome($q$select pg_temp.scn_signup_hijack('m19@new.example')$q$);
select pg_temp.restore('public.accept_invited_user()');
-- M20 binding needs the invitation still pending. The table's own constraint (a revoked row cannot become accepted) is a
-- second line; it is dropped for this run so the trigger's check is tested on its own.
alter table public.member_invitations drop constraint member_invitations_revoked;
select pg_temp.mutate('public.accept_invited_user()', 'i.state = ''pending'' and i.expires_at', 'i.expires_at');
insert into mut_runs select 'bind pending only', 'ret:revoked live: a revoked invitation bound the account', pg_temp.outcome($q$select pg_temp.scn_revoked_live('m20@new.example')$q$);
select pg_temp.restore('public.accept_invited_user()');
-- M21 binding needs the same address
select pg_temp.mutate('public.accept_invited_user()', 'and i.email = lower(new.email)', '');
insert into mut_runs select 'bind same address', 'ret:moved: an account whose address changed was bound', pg_temp.outcome($q$select pg_temp.scn_moved('m21@new.example')$q$);
select pg_temp.restore('public.accept_invited_user()');
-- M22 team_overview: invitations for owners only
select pg_temp.mutate('public.team_overview()', 'if v_owner then', 'if true then');
insert into mut_runs select 'invitations owner only', 'ret:a non-owner sees the invitations', pg_temp.outcome($q$select pg_temp.overview_shape(pg_temp.as_user('1e450000-0000-4000-8000-0000000000a3', 'select public.team_overview()'), false)$q$);
select pg_temp.restore('public.team_overview()');
-- M23 the company's lock before the role (a concurrent demotion would not be seen)
select pg_temp.mutate('public.team_owner_of(text, uuid)', 'perform pg_advisory_xact_lock(hashtextextended(''quoteagent.team:'' || tenant::text, 0));', 'null;');
insert into mut_runs select 'lock before role', 'ret:team_owner_of reads the caller''s role before it takes the company''s lock', pg_temp.outcome($q$select pg_temp.lock_first()$q$);
select pg_temp.restore('public.team_owner_of(text, uuid)');
-- M24 binding needs the token recorded for THIS invitation (B's unrecorded email would bind A's invitation)
select pg_temp.mutate('public.accept_invited_user()', 'and abs(extract(epoch from (new.invited_at - i.token_issued_at))) < 0.001', '');
insert into mut_runs select 'token match', 'ret:unrecorded re-invite: B''s unrecorded email bound%', pg_temp.outcome($q$select pg_temp.scn_unrecorded_reinvite('m24@new.example')$q$);
select pg_temp.restore('public.accept_invited_user()');
-- M25 binding needs a token issued after the invitation existed
select pg_temp.mutate('public.accept_invited_user()', 'and new.invited_at >= i.created_at - interval ''5 seconds''', '');
insert into mut_runs select 'token after invitation', 'ret:older token: a token issued before the invitation bound%', pg_temp.outcome($q$select pg_temp.scn_older_token('m25@new.example')$q$);
select pg_temp.restore('public.accept_invited_user()');
-- M26 binding needs an email identity only (no OAuth / SSO)
select pg_temp.mutate('public.accept_invited_user()', 'if exists (select 1 from auth.identities d where d.user_id = new.id and d.provider <> ''email'') then', 'if false then');
insert into mut_runs select 'email identity only', 'ret:oauth: an account with an OAuth identity was bound%', pg_temp.outcome($q$select pg_temp.scn_oauth('m26@new.example')$q$);
select pg_temp.restore('public.accept_invited_user()');
-- M27 the other companies' open invitations of the address are superseded
select pg_temp.mutate('public.accept_invited_user()', 'set state = ''superseded'' where', 'set state = i.state where');
insert into mut_runs select 'supersede', 'ret:two companies: B''s invitation not accepted, or A''s open one not superseded', pg_temp.outcome($q$select pg_temp.scn_two_companies('m27@new.example')$q$);
select pg_temp.restore('public.accept_invited_user()');
-- M28 begin kills the account's earlier link (R2: A's live link would bind after B took the address over)
select pg_temp.mutate('public.begin_invitation_as(uuid, text, text)', 'perform public.invitation_kill_link(v_account);', 'null;');
insert into mut_runs select 'begin kills the old link', 'ret:R2: A''s emailed link still signs in%', pg_temp.outcome($q$select pg_temp.scn_capture('m28@new.example')$q$);
select pg_temp.restore('public.begin_invitation_as(uuid, text, text)');
-- M29 resend kills the account's earlier link
select pg_temp.mutate('public.resend_invitation_as(uuid, uuid)', 'perform public.invitation_kill_link(v_account);', 'null;');
insert into mut_runs select 'resend kills the old link', 'ret:resend window (resend): the old link still signs in', pg_temp.outcome($q$select pg_temp.scn_resend_window('m29@new.example', 'resend')$q$);
select pg_temp.restore('public.resend_invitation_as(uuid, uuid)');
-- M32–M38 invitation_sent_as: each of its conditions on its own
create function pg_temp.sent_outcome(p_k text) returns text language sql as $f$
  select pg_temp.outcome(format('select pg_temp.refused_svc(%L, %L, %L)', sql, state, hint)) from tm_sent where k = p_k $f$;
select pg_temp.mutate('public.invitation_sent_as(uuid, uuid, uuid, timestamp with time zone)', 'and lower(u.email) = v_inv.email', '');
insert into mut_runs select 'sent: same address', 'ret:%was not refused%', pg_temp.sent_outcome('address');
select pg_temp.restore('public.invitation_sent_as(uuid, uuid, uuid, timestamp with time zone)');
select pg_temp.mutate('public.invitation_sent_as(uuid, uuid, uuid, timestamp with time zone)', 'and abs(extract(epoch from (u.invited_at - p_invited_at))) < 0.001', '');
insert into mut_runs select 'sent: same token', 'ret:%was not refused%', pg_temp.sent_outcome('token');
select pg_temp.restore('public.invitation_sent_as(uuid, uuid, uuid, timestamp with time zone)');
select pg_temp.mutate('public.invitation_sent_as(uuid, uuid, uuid, timestamp with time zone)', 'and u.email_confirmed_at is null', '');
insert into mut_runs select 'sent: never confirmed', 'ret:%was not refused%', pg_temp.sent_outcome('confirmed');
select pg_temp.restore('public.invitation_sent_as(uuid, uuid, uuid, timestamp with time zone)');
select pg_temp.mutate('public.invitation_sent_as(uuid, uuid, uuid, timestamp with time zone)', 'and not exists (select 1 from public.profiles p where p.user_id = u.id)', '');
insert into mut_runs select 'sent: no company', 'ret:%was not refused%', pg_temp.sent_outcome('company');
select pg_temp.restore('public.invitation_sent_as(uuid, uuid, uuid, timestamp with time zone)');
select pg_temp.mutate('public.invitation_sent_as(uuid, uuid, uuid, timestamp with time zone)', 'and u.invited_at >= v_inv.last_sent_at - interval ''5 seconds''', '');
insert into mut_runs select 'sent: after the send', 'ret:%was not refused%', pg_temp.sent_outcome('older');
select pg_temp.restore('public.invitation_sent_as(uuid, uuid, uuid, timestamp with time zone)');
select pg_temp.mutate('public.invitation_sent_as(uuid, uuid, uuid, timestamp with time zone)', 'if v_inv.state <> ''pending'' then', 'if false then');
insert into mut_runs select 'sent: pending only', 'ret:%was not refused%', pg_temp.sent_outcome('revoked');
select pg_temp.restore('public.invitation_sent_as(uuid, uuid, uuid, timestamp with time zone)');
select pg_temp.mutate('public.invitation_sent_as(uuid, uuid, uuid, timestamp with time zone)', 'and i.tenant_id = v_me.tenant for update', ' for update');
insert into mut_runs select 'sent: own company', 'ret:%was not refused%', pg_temp.sent_outcome('other company');
select pg_temp.restore('public.invitation_sent_as(uuid, uuid, uuid, timestamp with time zone)');
-- M39 revoke kills the emailed link
select pg_temp.mutate('public.revoke_invitation(uuid)', 'v_dead := public.invitation_kill_link(v_inv.user_id);', 'null;');
insert into mut_runs select 'revoke kills the link', 'ret:revoke: the revoked invitation''s link still signs in', pg_temp.outcome($q$select pg_temp.scn_revoke('m39@new.example')$q$);
select pg_temp.restore('public.revoke_invitation(uuid)');
-- M40 ... only its own: another company's later (live) link survives
select pg_temp.mutate('public.revoke_invitation(uuid)', 'where u.id = v_inv.user_id and abs(extract(epoch from (u.invited_at - v_inv.token_issued_at))) < 0.001', 'where u.id = v_inv.user_id');
insert into mut_runs select 'revoke kills its own link only', 'ret:revoke other: A''s revoke killed B''s live link', pg_temp.outcome($q$select pg_temp.scn_revoke_other('m40@new.example')$q$);
select pg_temp.restore('public.revoke_invitation(uuid)');
-- M41 binding needs the invitation unexpired
select pg_temp.mutate('public.accept_invited_user()', 'and i.expires_at > now() and i.email', 'and i.email');
insert into mut_runs select 'bind unexpired only', 'ret:expired: an expired invitation bound the account', pg_temp.outcome($q$select pg_temp.scn_expired('m41@new.example')$q$);
select pg_temp.restore('public.accept_invited_user()');
-- M42 a superseded invitation answers with the generic refusal (names no company, no state)
select pg_temp.mutate('public.resend_invitation_as(uuid, uuid)', 'if v_inv.state = ''superseded'' then', 'if false then');
insert into mut_runs select 'resend superseded', 'ret:%raised QA410 %hint superseded (%', pg_temp.outcome(format($q$select pg_temp.refused_svc('select public.resend_invitation_as(''1e450000-0000-4000-8000-0000000000a1'', ''%s'')', 'QA422', 'not_invitable')$q$,
  (select id from public.member_invitations where email = 'shared@new.example' and tenant_id = '0e450000-0000-4000-8000-0000000000a1')));
select pg_temp.restore('public.resend_invitation_as(uuid, uuid)');
-- M43 display text removes EVERY format character (not just the first)
select pg_temp.mutate('public.display_text(text, integer)', '''''' || ', ''g'')), p_max)', '''''' || ', ''i'')), p_max)');
insert into mut_runs select 'display text', 'ret:kept', pg_temp.outcome($q$select case when public.display_text(U&'Ada\202E evil\200B x', 80) = 'Ada evil x' then null else 'kept' end$q$);
select pg_temp.restore('public.display_text(text, integer)');
-- M44 a kill forgets every company's recorded token for the account (else a confirmation after another company's begin
-- binds to the company whose link was killed)
select pg_temp.mutate('public.invitation_kill_link(uuid)', 'update public.member_invitations i set token_issued_at = null where i.user_id = p_user_id and i.state = ''pending'';', 'null;');
insert into mut_runs select 'kill forgets every token', 'ret:kill confirm: an account confirmed after another company''s begin was bound%', pg_temp.outcome($q$select pg_temp.scn_kill_confirm('m44@new.example')$q$);
select pg_temp.restore('public.invitation_kill_link(uuid)');
-- M45 begin waits while another company's email to the address is in flight (the lease)
select pg_temp.mutate('public.begin_invitation_as(uuid, text, text)', 'perform public.invitation_address_free(v_me.tenant, v_email, ''begin_invitation'');', 'null;');
insert into mut_runs select 'lease holds a begin', 'ret:lease: another company''s begin went through during the lease', pg_temp.outcome($q$select pg_temp.scn_lease_holds('m45@new.example')$q$);
select pg_temp.restore('public.begin_invitation_as(uuid, text, text)');
-- M46 ... and so does resend
select pg_temp.mutate('public.resend_invitation_as(uuid, uuid)', 'perform public.invitation_address_free(v_me.tenant, v_email, ''resend_invitation'');', 'null;');
insert into mut_runs select 'lease holds a resend', 'ret:lease (resend): another company''s resend went through during the lease', pg_temp.outcome($q$select pg_temp.scn_lease_resend('m46@new.example')$q$);
select pg_temp.restore('public.resend_invitation_as(uuid, uuid)');
-- M47 recording the email ends the lease
select pg_temp.mutate('public.invitation_sent_as(uuid, uuid, uuid, timestamp with time zone)', ', sending_until = null where i.id = v_inv.id', ' where i.id = v_inv.id');
insert into mut_runs select 'the record ends the lease', 'ret:lease: still held after the email was recorded (QA429)', pg_temp.outcome($q$select pg_temp.scn_lease_released('m47@new.example')$q$);
select pg_temp.restore('public.invitation_sent_as(uuid, uuid, uuid, timestamp with time zone)');
-- M48 an abort ends it
select pg_temp.mutate('public.invitation_abort_as(uuid, uuid)', 'set sending_until = null where', 'set sending_until = i.sending_until where');
insert into mut_runs select 'an abort ends the lease', 'ret:lease: still held after the abort (QA429)', pg_temp.outcome($q$select pg_temp.scn_lease_aborted('m48@new.example')$q$);
select pg_temp.restore('public.invitation_abort_as(uuid, uuid)');
-- M49 the lease lapses after its 60 s
select pg_temp.mutate('public.invitation_address_free(uuid, text, text)', 'and i.sending_until > now()', 'and i.sending_until is not null');
insert into mut_runs select 'the lease lapses', 'ret:lease: an expired lease still blocks (QA429)', pg_temp.outcome($q$select pg_temp.scn_lease_expires('m49@new.example')$q$);
select pg_temp.restore('public.invitation_address_free(uuid, text, text)');
-- M50 the record needs the account's display words to be this invitation's (the email named the binding company)
select pg_temp.mutate('public.invitation_sent_as(uuid, uuid, uuid, timestamp with time zone)', 'and (u.raw_user_meta_data ->> ''company'') is not distinct from (v_inv.email_words ->> ''company'')', 'and true');
select pg_temp.mutate('public.invitation_sent_as(uuid, uuid, uuid, timestamp with time zone)', 'and (u.raw_user_meta_data ->> ''invited_by'') is not distinct from (v_inv.email_words ->> ''invited_by'')', 'and true');
insert into mut_runs select 'sent: the email''s words', 'ret:%was not refused%', pg_temp.sent_outcome('words');
select pg_temp.restore('public.invitation_sent_as(uuid, uuid, uuid, timestamp with time zone)');

do $$
begin
  insert into tm_failures select format('mutation "%s" not caught: expected %s, got %s', guard, expect, left(coalesce(outcome, '-'), 240))
    from mut_runs where outcome is null or outcome not like expect;
  if (select count(*) from mut_runs) <> 48 then
    insert into tm_failures values (format('expected 48 mutation runs, got %s', (select count(*) from mut_runs)));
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

select 'PASS: the team and invitations — owner-only, last-owner safe, removal reversible and immediate; invitations per company, created only by the invite function; bound database-side only by the link Auth emailed for that invitation, to its company; every guard is load-bearing' as result;
