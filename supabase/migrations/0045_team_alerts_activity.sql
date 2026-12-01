-- 0045 — dashboard Stage 5 (spec docs/superpowers/specs/2026-11-29-dashboard-adaptive-design.md items 10–13): the team,
-- invitations (fulfilled by the Edge Function supabase/functions/invite-member — owner decision 2026-11-29), live
-- updates, alerts and activity. Apply after 0044 (docs/setup/dashboard-stage5-deploy.md).
--
-- Every new read and write is a role-checked, tenant-scoped SECURITY DEFINER function with a pinned search_path. No
-- function takes a company id: the company is the caller's own (auth_tenant_id). No session → QA401; no company role (or
-- a removed member) → QA403; out-of-range input → 22023. Refusals that name a reason carry it as the HINT, and the Edge
-- Function and the dashboard map (SQLSTATE, hint) to fixed sentences — never the database's text.
--
-- ── 1. Members: joined, removed ──────────────────────────────────────────────────────────────────────────────────────
--   profiles.joined_at   when the profile was created (default now(); null for members who predate 0045 — the reads
--                        then show the account's creation, auth.users.created_at, and say so).
--   profiles.removed_at / removed_by   a removed member: the safest REVERSIBLE removal. auth_tenant_id() and auth_role()
--                        (restated here) return null for a removed profile, so on the member's very next request every
--                        RLS policy, every RPC and every Realtime event refuses them (Realtime checks each change against
--                        the subscriber's RLS); nothing is deleted. remove_member also deletes the member's Auth sessions
--                        (their refresh tokens go with them), so the browser cannot renew its token; the access token
--                        it holds (≤ jwt_expiry) grants nothing, since every read goes through those two functions.
--                        restore_member clears the flag: they sign in again by magic link with the role they had.
--                        A trigger audits both moves (member_removed / member_restored), whatever the path.
--
-- ── 2. Roles ─────────────────────────────────────────────────────────────────────────────────────────────────────────
--   set_member_role(p_user_id, p_role) → jsonb  the owner's act. The member must be of the caller's company (else QA404 —
--     another company's member is indistinguishable from none) and not removed (QA409 hint removed_member). A company
--     always keeps an owner: demoting its last active owner is QA409 hint last_owner. Every team change of a company
--     takes one advisory lock (the company), so two owners demoting each other cannot both pass the count. The role is
--     read from profiles on every request (auth_role), so the change takes effect on the member's next request: there is
--     no role in the JWT or a cookie to go stale. 0040's trigger audits it (profile_role_changed).
--   remove_member(p_user_id) / restore_member(p_user_id) → jsonb  the owner's act; the same company and last-owner rules;
--     idempotent (removing a removed member, or restoring an active one, changes nothing).
--
-- ── 3. Invitations ───────────────────────────────────────────────────────────────────────────────────────────────────
--   member_invitations  one row per invitation: company, address (normalised), role, state (pending | accepted | revoked |
--     expired | superseded), who invited (uid + address snapshot), created / expires (7 days) / last sent, sends, and — once
--     the email is out — the Auth account it went to (user_id) and when Auth issued that email's token (token_issued_at);
--     the words of the last email (email_words: company, invited_by) and the address's in-flight lease (sending_until).
--     At most one open invitation per (company, address); companies do not block each other (an owner cannot hold an
--     address against other companies). No API role reads or writes the table (RLS on, no policy): only the functions.
--   invitation_email(text)  the one address rule (apps/web src/lib/team.ts mirrors it; a shared case table proves they
--     agree): surrounding whitespace trimmed, ASCII only (an international domain is given in its xn-- form), a local part
--     of the RFC 5322 atom characters and single dots, one @, a domain of two or more DNS labels whose last starts with a
--     letter and has at least two characters; 6–254 characters; lowercased. Anything else → 22023.
--   Creating, renewing and recording an invitation is the invite-member Edge Function's alone (service_role; no browser
--   role may call them), with the uid Auth confirmed for the owner's token — the function re-derives nothing from the
--   request: every invitation comes with its email.
--   begin_invitation_as(p_uid, p_email, p_role) → jsonb   p_uid must be an owner (team_owner_of: QA401 / QA403, the company's
--     lock taken before the role is read); the address and role valid (22023). One address at a time across companies (an
--     advisory lock). Stale pending invitations of the address become expired. Then:
--       a member of the caller's company          → QA409 hint already_member (removed: hint removed_member)
--       a member of ANOTHER company, or an account that signed in without a company
--                                                  → QA422 hint not_invitable — ONE generic refusal for both, naming no
--                                                    company (the address being known somewhere is all it tells)
--       the caller's company's open invitation:    another role → QA409 hint invitation_pending; the same role → that
--                                                    same invitation, resent (idempotent per company and address)
--       another company's email to the address in flight (its 60 s lease, below)
--                                                  → QA429 hint address_busy — names no company; try again in a minute
--       otherwise                                  → a new invitation (state pending)
--     The begin takes the address's lease (sending_until = now + 60 s) and stores the email's words (email_words); the
--     record or an abort ends the lease. Without it, another company's begin landing between this begin and its email
--     could create the account with ITS words — Auth keeps an account's first words, so this email would name the wrong
--     company (reproduced on the local stack).
--     When the address's account exists (Auth created it for an earlier invite, never confirmed), its emailed link is
--     killed at once (invitation_kill_link) — and first, every company's recorded token for that account is forgotten, so
--     "no token left" can never read as "the token was used up": an account confirmed any other way afterwards (an
--     admin's confirm, an auto-confirmed sign-up) binds nobody (reproduced, then fixed). The email the function then sends
--     carries the only live link; the account's id is returned (account_id) so the function can set the email's words.
--     Rate limits: one send per invitation per 60 s (QA429 hint cooldown), 20 sends per company per rolling hour (QA429 hint
--     tenant_hourly), 50 open invitations per company (QA429 hint too_many_pending). Each send is an audit row
--     (member_invited / invitation_resent) naming the invitation and the role — never the invitee's address: every member
--     reads audit_log directly (as before 0045); owners read the address through the invitation. A resend renews the 7
--     days. Returns invitation_result: invitation_id, email (normalised — the only address invite-member ever invites),
--     role, state, expires_at, created, account_id, and for the email's words company (the tenant's name when it is plain
--     text) and invited_by (the owner's address) — display only.
--   resend_invitation_as(p_uid, p_invitation_id) → jsonb   the owner's; not the company's (or unknown) → QA404; superseded
--     (the address joined through another invitation) → the generic QA422; accepted / revoked / expired → QA410 hint
--     accepted | revoked | expired; the same cooldown and hourly cap, then the lease (address_busy); the account's old link
--     killed as above.
--   invitation_sent_as(p_uid, p_invitation_id, p_user_id, p_invited_at) → jsonb   the function reports, after Auth sent the
--     email, the account and the invited_at Auth returned. Recorded (user_id, token_issued_at) only if the account has the
--     invitation's address, was never confirmed, has no company, its invited_at is that one (within 1 ms) and its display
--     data carries THIS invitation's words (the email named this company); QA409 hint token_mismatch otherwise — and then
--     the link cannot bind (the owner resends). The lease ends.
--   invitation_abort_as(p_uid, p_invitation_id) → jsonb   the function's email failed (or could not be recorded): the
--     lease ends now rather than after 60 s. Service role only, the owner's own company, idempotent.
--   revoke_invitation(p_invitation_id) → jsonb   the owner's dashboard act (authenticated); QA404 as above; accepted or
--     expired → QA410; revoking a revoked invitation returns it unchanged (idempotent). When the account's live token is
--     this invitation's, it is cleared (link_revoked in the result and the audit row; false only if this database refused
--     the write). A revoked invitation never binds. No account is ever deleted.
--   Every team act takes one advisory lock on the company before reading the caller's role: two owners demoting each
--   other, or an owner acting while being demoted, cannot both pass; the invitation caps count every send.
--   Binding, database-side and never from client input: one trigger on auth.users, accept_invited_user, AFTER UPDATE OF
--   email_confirmed_at, on an account's FIRST confirmation. It binds only when (1) the confirmation consumed the invite's
--   one-time token — an invite verify deletes it before it confirms; an auto-confirmed sign-up on the same address leaves
--   it (both observed on GoTrue v2.197) — (2) the account's invited_at is the token_issued_at recorded for the invitation
--   (Auth issued that token for THIS invitation's email, not before the invitation existed), (3) the invitation is pending,
--   unexpired, for the same address and account, and (4) the account has an email identity only (no OAuth / SSO). Then: a
--   profile with the invitation's company and role, the invitation accepted, the address's other open invitations (other
--   companies') superseded, an audit row (invitation_accepted). user_metadata is never read. The trigger never raises — a
--   failure is a WARNING and the account simply gets no company (fail closed; Auth's own write always succeeds).
--   What the database cannot tell apart: the invite link from another of Auth's links that uses the same token up.
--     * A signup-type confirmation link or a recovery (password reset) link, opened from the INVITEE'S OWN MAILBOX, also
--       binds them — to the company that invited them, with the invited role (observed on GoTrue v2.197): rule (1) holds
--       because Auth used the token up, rule (2) because Auth does not move invited_at. It needs the mailbox, and it
--       changes neither the company nor the role. A check on confirmation_sent_at was considered and does not hold: Auth
--       clears it before it confirms, on the invite path and the signup path alike (observed), so it cannot tell them
--       apart; the recovery path keeps it equal to invited_at.
--     * Anyone can kill an invite link without the mailbox: Auth's /resend (type signup) on an invited, unconfirmed
--       address replaces the account's one confirmation token, so the emailed invite link stops working (observed). The
--       owner resends.
--   The project's Auth settings are therefore REQUIRED, not optional (docs/setup/dashboard-stage5-deploy.md, verified
--   read-only by scripts/check-auth-config.sh): sign-ups disabled, email confirmation on (no autoconfirm), no OAuth / SSO
--   provider enabled without re-reviewing this binding, and the Invite user template linking to /auth/callback. With
--   sign-ups open and autoconfirm on, Auth itself hands an attacker a session for an invited address (reproduced on the
--   local stack); rule (1) — with the kill forgetting every recorded token — keeps that session out of the company.
--   team_overview() → jsonb   any role: the company's members (user_id, email, name — user_metadata full_name / name, at
--     most 80 characters, control and format (bidi) characters removed: the member's own words, shown as text — role,
--     joined_at, joined_known, last_sign_in_at, removed_at, you), the active owner count; owners also get the removed
--     members and the open and expired invitations (id, email, role, state, invited_by_email, created_at, expires_at,
--     last_sent_at, send_count) and the limits. Reviewers and viewers get invitations = null. Allowlisted keys only.
--
-- ── 4. Alert settings (versioned like every setting) ─────────────────────────────────────────────────────────────────
--   company_settings.alert_snapshot_days (1–90, default 14) and alert_escalation_hours (1–168, default 4) are the 14th and
--   15th keys of the settings document: company_settings_doc returns them, company_settings_problems requires and checks
--   them (0043's check for the other thirteen is kept, renamed company_settings_problems_0043, and called for them),
--   update_company_settings stores them (restated from 0043 but for those lines) — so the owner changes them like any
--   setting: a new version, a history row, an audit row naming them. The worker does not read them.
--
-- ── 5. Alerts ────────────────────────────────────────────────────────────────────────────────────────────────────────
--   dashboard_alerts() → jsonb   any role; runs dashboard_alerts_at(the caller's company, now()) (internal: no API role —
--     the proof pins "now"). Days are the company's calendar days (company_settings.time_zone):
--       snapshots     active tariff snapshots whose last valid day (valid_to, inclusive — the matcher's rule) is at most
--                     alert_snapshot_days after today, local; one that is past its last day but still active is listed too.
--                     total, items (the 20 soonest): id, import_id, tariff_id, version, modes, valid_to.
--       escalations   escalated, unarchived requests that have waited at least alert_escalation_hours since they were
--                     escalated (their latest transition into 'escalated'; their receipt when none is recorded). total,
--                     items (the 6 longest waiting): id, subject (160 — the email's, untrusted), reason, escalated_at.
--     Returns as_of, tz, today, settings {snapshot_days, escalation_hours}, snapshots, escalations. Stale FX / fuel alerts
--     come with P3a-2/3 (nothing stores them yet): none is invented here.
--
-- ── 6. Activity ──────────────────────────────────────────────────────────────────────────────────────────────────────
--   activity_kind(event, actor_type, from, to)  which audit rows are activity, and as what (activity_kinds() lists them):
--     transitions into sending by a person (approved), back from sending to review (send_returned), into sent, into
--     received by a person (rerun), into awaiting_review (drafted), escalated, error (run_error); archived, unarchived;
--     rate imports activated / rejected; settings versions; role changes; invitations sent, resent, revoked, accepted;
--     members removed, restored. The run's usage rows (quote / escalate: model, tokens, cost, extraction) are NEVER
--     activity, nor are the pipeline's own intermediate moves.
--   activity_feed(p_kinds, p_actor, p_from, p_to, p_before_at, p_before_seq, p_limit) → jsonb   any role. Newest first,
--     keyset-paged on (created_at, seq): p_before_at and p_before_seq together or neither. p_kinds: null or known kinds;
--     p_actor: null, 'system' or a user id; p_from / p_to: local dates of the company (inclusive); p_limit 1–100. The SQL is
--     built from fixed fragments for the filters given; every value is a bound parameter. Returns tz, items, next.
--     An item: seq, at, kind, actor {type, id, email}, request {id, subject (160), archived} or null, detail — per kind,
--     allowlisted:
--       rerun {from}; escalated {reason (a code)}; rate_import_activated {import_id, mapping_id, snapshots (a count)};
--       rate_import_rejected {import_id, mapping_id, reason (the reviewer's words, 200)}; settings_updated {version_from,
--       version_to, changed (known setting names)}; role_changed {member {id, email}, from, to}; member_removed /
--       member_restored {member {id, email}}; the invitation kinds {invitation_id, role, email — the invitee's address, read
--       from the invitation of the caller's company, for owners only; null for anyone else}; the rest {}.
--     Never returned: a cost, a model, tokens, an extraction or outcome, a file or diff hash, a snapshot's hashes, a body.
--
-- ── 7. Live updates ──────────────────────────────────────────────────────────────────────────────────────────────────
--   audit_log joins the supabase_realtime publication (quote_requests and drafts are in it since 0012), so the dashboard
--   hears a request's transitions as they are written. Realtime checks every change against each subscriber's RLS
--   (audit_log_by_tenant: tenant_id = auth_tenant_id()), so a member hears their own company only and a removed member
--   nothing. That isolation rests on audit_log keeping RLS on with that one read policy — dash_alerts_activity.sql proves
--   both and reads across companies directly. The dashboard subscribes to INSERT and UPDATE only: Realtime does not
--   RLS-check DELETE events, and none of these tables' rows is deleted by the product (audit_log is append-only).
--
-- Indexes: member_invitations (open per company and address — unique; open by address; company; linked account);
-- audit_log activity rows by company and time, by company + kind and by company + person (partial: activity rows only);
-- escalated unarchived requests.
-- activity_kind is IMMUTABLE and the three activity indexes are built on it: a later change to it must REINDEX them.
-- Proofs: supabase/tests/dash_members_invitations.sql, dash_alerts_activity.sql (mutation runs on every guard),
-- dash_activity_perf.sql (100,000 audit rows); matrices hardening_function_privileges.sql, hardening_table_privileges.sql;
-- the two settings: dash_alerts_activity.sql §1. ASSUMPTIONS Q23–Q30.

-- ── 1. members: joined, removed ───────────────────────────────────────────────────────────────────────────────────────
alter table public.profiles add column if not exists joined_at timestamptz;
alter table public.profiles alter column joined_at set default now();
alter table public.profiles add column if not exists removed_at timestamptz;
alter table public.profiles add column if not exists removed_by uuid;

create or replace function public.auth_tenant_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select tenant_id from public.profiles where user_id = auth.uid() and removed_at is null
$$;

create or replace function public.auth_role()
returns public.tenant_role
language sql
stable
security definer
set search_path = public
as $$
  select role from public.profiles where user_id = auth.uid() and removed_at is null
$$;

-- Removing or restoring a member is an audit row, whatever the path (the RPCs, owner SQL).
create or replace function public.audit_profile_access_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.audit_log (tenant_id, request_id, event, actor_id, actor_type, actor_uid, actor_email, detail)
  values (new.tenant_id, null, case when new.removed_at is null then 'member_restored' else 'member_removed' end,
          auth.uid(), case when auth.uid() is null then 'system' else 'user' end, auth.uid(),
          (select u.email from auth.users u where u.id = auth.uid()),
          jsonb_build_object('user_id', new.user_id));
  return null;
end;
$$;
drop trigger if exists profiles_access_audited on public.profiles;
create trigger profiles_access_audited
  after update of removed_at on public.profiles
  for each row when (old.removed_at is distinct from new.removed_at) execute function public.audit_profile_access_change();

-- ── 2. invitations ────────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.member_invitations (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id),
  email             text not null check (email = lower(email) and length(email) between 6 and 254),
  role              public.tenant_role not null,
  state             text not null default 'pending' check (state in ('pending', 'accepted', 'revoked', 'expired', 'superseded')),
  invited_by        uuid,
  invited_by_email  text,
  created_at        timestamptz not null default now(),
  expires_at        timestamptz not null,
  last_sent_at      timestamptz not null,
  send_count        int not null default 1 check (send_count >= 1),
  -- the account Auth's last invite email for THIS invitation went to, and when Auth issued that email's token (its
  -- invited_at): recorded by invitation_sent_as once the email is out. Only that token can bind (accept_invited_user)
  user_id           uuid,
  token_issued_at   timestamptz,
  -- the words of the last email for this invitation (company, invited_by: invitation_sender), as the function is told to
  -- send them; invitation_sent_as records a token only if the account's display data carries exactly these words
  email_words       jsonb,
  -- an email to this address is in flight (begin / resend ran, the record has not): until then, or this time, another
  -- company cannot begin one (QA429 address_busy). Cleared by invitation_sent_as and invitation_abort_as
  sending_until     timestamptz,
  accepted_at       timestamptz,
  revoked_at        timestamptz,
  revoked_by        uuid,
  constraint member_invitations_accepted check ((state = 'accepted') = (accepted_at is not null)),
  constraint member_invitations_revoked check ((state = 'revoked') = (revoked_at is not null))
);
-- one open invitation per (company, address); companies do not block each other
create unique index if not exists member_invitations_open on public.member_invitations (tenant_id, email) where state = 'pending';
create index if not exists member_invitations_by_email on public.member_invitations (email) where state = 'pending';
create index if not exists member_invitations_by_tenant on public.member_invitations (tenant_id, created_at desc);
create index if not exists member_invitations_by_user on public.member_invitations (user_id) where user_id is not null;
alter table public.member_invitations enable row level security;
revoke all on table public.member_invitations from public, anon, authenticated, service_role;

-- The one address rule (apps/web src/lib/team.ts INVITE_EMAIL mirrors the pattern).
create or replace function public.invitation_email(p_email text)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare a text := btrim(coalesce(p_email, ''), E' \t\r\n');
begin
  if length(a) between 6 and 254
     and a ~ '^[A-Za-z0-9!#$%&''*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&''*+/=?^_`{|}~-]+)*@[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.[A-Za-z][A-Za-z0-9-]{0,61}[A-Za-z0-9]$' then
    return lower(a);
  end if;
  return null;
end;
$$;

-- What begin / resend / revoke return (the address is the normalised one: the only one invite-member invites).
create or replace function public.invitation_result(i public.member_invitations, p_created boolean)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select jsonb_build_object('invitation_id', i.id, 'email', i.email, 'role', i.role, 'state', i.state, 'expires_at', i.expires_at,
                            'created', p_created)
$$;

-- Who invites, for the invite email's words only (the function passes it to Auth as display data; nothing reads it back
-- for a decision): the company's name when it is plain text (letters, digits, spaces and & . , ' ( ) -, ≤ 80), and the
-- owner's address.
create or replace function public.invitation_sender(p_tenant uuid, p_email text)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'company', (select t.name from public.tenants t where t.id = p_tenant and t.name ~ '^[[:alnum:] &.,''()-]{1,80}$'),
    'invited_by', p_email)
$$;

-- The owner check for a given account: their uid, company and address; QA401 without one, QA403 for anyone who is not an
-- owner of a company (no profile, a removed one, another role). Every team act of a company — roles, removals,
-- invitations — is serialised by ONE advisory lock on the company, taken here BEFORE the role is read: an owner demoted, or
-- removed, by an act that committed while this one waited is seen as such (VOLATILE, so the role is read after the lock,
-- not from the call's snapshot), and the invitation caps count every send of the company. (Internal: it runs inside the
-- functions below, as their owner.)
create or replace function public.team_owner_of(p_fn text, p_uid uuid, out uid uuid, out tenant uuid, out email text)
returns record
language plpgsql
volatile
set search_path = public
as $$
declare v_role public.tenant_role;
begin
  uid := p_uid;
  if uid is null then
    raise exception '%: sign in as an owner of your company', p_fn using errcode = 'QA401';
  end if;
  tenant := (select p.tenant_id from public.profiles p where p.user_id = uid and p.removed_at is null);
  if tenant is not null then
    perform pg_advisory_xact_lock(hashtextextended('quoteagent.team:' || tenant::text, 0));
  end if;
  v_role := (select p.role from public.profiles p where p.user_id = uid and p.removed_at is null);
  -- no company role (no profile, or a removed one) is no owner either
  if v_role is distinct from 'owner' then
    raise exception '%: only an owner of your company can manage the team (your role: %)', p_fn, coalesce(v_role::text, 'none') using errcode = 'QA403';
  end if;
  email := (select u.email from auth.users u where u.id = uid);
end;
$$;

-- The signed-in caller as an owner (the dashboard's RPCs).
create or replace function public.team_owner(p_fn text, out uid uuid, out tenant uuid, out email text)
returns record
language sql
volatile
set search_path = public
as $$
  select * from public.team_owner_of(p_fn, auth.uid())
$$;

-- One send of an invitation: the per-invitation cooldown and the company's hourly cap.
create or replace function public.invitation_send_allowed(p_tenant uuid, p_last_sent timestamptz)
returns void
language plpgsql
stable
set search_path = public
as $$
begin
  if p_last_sent is not null and p_last_sent > now() - interval '60 seconds' then
    raise exception 'invitation: one was sent to this address less than a minute ago' using errcode = 'QA429', hint = 'cooldown';
  end if;
  if (select count(*) from public.audit_log a
       where a.tenant_id = p_tenant and a.event in ('member_invited', 'invitation_resent')
         and public.activity_kind(a.event, a.actor_type, a.detail ->> 'from', a.detail ->> 'to') in ('member_invited', 'invitation_resent')
         and a.created_at > now() - interval '1 hour') >= 20 then
    raise exception 'invitation: this company sent 20 invitations in the last hour' using errcode = 'QA429', hint = 'tenant_hourly';
  end if;
end;
$$;

-- The address's account Auth created for an invite and nobody ever confirmed — the one a new invite email will go to.
create or replace function public.invitation_account(p_email text)
returns uuid
language sql
stable
set search_path = public
as $$
  select u.id from auth.users u
   where lower(u.email) = p_email and u.email_confirmed_at is null and u.invited_at is not null
     and not exists (select 1 from public.profiles p where p.user_id = u.id)
   order by u.created_at limit 1
$$;

-- Kill an account's live invite link: Auth keeps one confirmation token per account, in users.confirmation_token and in
-- one_time_tokens (GoTrue v2.197, verified on the local stack: a cleared token is refused). FIRST every company's recorded
-- token for the account is forgotten: once the live token is gone, "no token left" must never read as "the token was used
-- up" for any pending invitation (accept_invited_user rule 1) — otherwise an account confirmed some other way afterwards
-- (an admin's confirm, an auto-confirmed sign-up) would bind to the company whose link was killed. Returns false when this
-- database refuses the writes (none of them happens; the link stays live, so rule 1 still holds; the caller says so).
create or replace function public.invitation_kill_link(p_user_id uuid)
returns boolean
language plpgsql
volatile
set search_path = public
as $$
begin
  update public.member_invitations i set token_issued_at = null where i.user_id = p_user_id and i.state = 'pending';
  update auth.users u set confirmation_token = '' where u.id = p_user_id and u.email_confirmed_at is null;
  delete from auth.one_time_tokens t where t.user_id = p_user_id and t.token_type = 'confirmation_token';
  return true;
exception when others then
  raise warning 'invitation_kill_link: the invite link of account % may still sign in (%: %)', p_user_id, sqlstate, sqlerrm;
  return false;
end;
$$;

-- Another company's email to this address is in flight: its begin / resend ran and its record (or abort) has not, within
-- the 60 s lease. Refused with one answer that names no company (QA429 address_busy: try again in a minute). Without the
-- lease, a begin landing between another company's begin and its email could create the account with ITS words, and the
-- other company's email — Auth keeps the first words of an account — would name the wrong company.
create or replace function public.invitation_address_free(p_tenant uuid, p_email text, p_fn text)
returns void
language plpgsql
stable
set search_path = public
as $$
begin
  if exists (select 1 from public.member_invitations i
              where i.email = p_email and i.state = 'pending' and i.tenant_id <> p_tenant and i.sending_until > now()) then
    raise exception '%: an invitation to that address is being sent right now', p_fn using errcode = 'QA429', hint = 'address_busy';
  end if;
end;
$$;

-- begin_invitation_as(p_uid, p_email, p_role): called ONLY by the invite-member Edge Function (service_role), with the uid
-- Auth confirmed for the caller's token — never from the browser, so no invitation exists without its email being sent.
create or replace function public.begin_invitation_as(p_uid uuid, p_email text, p_role text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me      record;
  v_email   text := public.invitation_email(p_email);
  v_user    record;
  v_prof    public.profiles;
  v_open    public.member_invitations;
  v_inv     public.member_invitations;
  v_account uuid;
  v_words   jsonb;
begin
  select * into v_me from public.team_owner_of('begin_invitation', p_uid);
  if v_email is null then
    raise exception 'begin_invitation: that is not an email address an invitation can go to' using errcode = '22023';
  end if;
  if p_role is null or p_role not in ('owner', 'reviewer', 'viewer') then
    raise exception 'begin_invitation: the role is owner, reviewer or viewer' using errcode = '22023';
  end if;
  -- one address at a time, across every company
  perform pg_advisory_xact_lock(hashtextextended('quoteagent.invite:' || v_email, 0));
  update public.member_invitations set state = 'expired' where email = v_email and state = 'pending' and expires_at <= now();

  -- the address's account, if one exists
  select u.id, u.email_confirmed_at, u.invited_at into v_user from auth.users u where lower(u.email) = v_email order by u.created_at limit 1;
  if found then
    select * into v_prof from public.profiles p where p.user_id = v_user.id;
    if found then
      if v_prof.tenant_id = v_me.tenant then
        if v_prof.removed_at is null then
          raise exception 'begin_invitation: that address is already a member of your team' using errcode = 'QA409', hint = 'already_member';
        end if;
        raise exception 'begin_invitation: that address belongs to a member you removed' using errcode = 'QA409', hint = 'removed_member';
      end if;
      raise exception 'begin_invitation: that address cannot be invited' using errcode = 'QA422', hint = 'not_invitable';
    end if;
    -- no company: invitable only if Auth created it for an invitation and it was never confirmed
    if v_user.email_confirmed_at is not null or v_user.invited_at is null then
      raise exception 'begin_invitation: that address cannot be invited' using errcode = 'QA422', hint = 'not_invitable';
    end if;
    v_account := v_user.id;
  end if;
  perform public.invitation_address_free(v_me.tenant, v_email, 'begin_invitation');

  v_words := public.invitation_sender(v_me.tenant, v_me.email);
  select * into v_open from public.member_invitations i where i.tenant_id = v_me.tenant and i.email = v_email and i.state = 'pending' for update;
  if found and v_open.role::text <> p_role then
    raise exception 'begin_invitation: that address has a pending invitation as %', v_open.role using errcode = 'QA409', hint = 'invitation_pending';
  end if;
  if found then
    -- the same invitation again: resent (its old token is dead below; until the new email's is recorded, none binds)
    perform public.invitation_send_allowed(v_me.tenant, v_open.last_sent_at);
    update public.member_invitations i
       set last_sent_at = now(), send_count = i.send_count + 1, expires_at = now() + interval '7 days',
           email_words = v_words, sending_until = now() + interval '60 seconds'
     where i.id = v_open.id
    returning * into v_inv;
    insert into public.audit_log (tenant_id, request_id, event, actor_id, actor_type, actor_uid, actor_email, detail)
    values (v_me.tenant, null, 'invitation_resent', v_me.uid, 'user', v_me.uid, v_me.email,
            jsonb_build_object('invitation_id', v_inv.id, 'role', v_inv.role, 'send_count', v_inv.send_count));
  else
    perform public.invitation_send_allowed(v_me.tenant, null);
    if (select count(*) from public.member_invitations i where i.tenant_id = v_me.tenant and i.state = 'pending') >= 50 then
      raise exception 'begin_invitation: this company has 50 open invitations' using errcode = 'QA429', hint = 'too_many_pending';
    end if;
    insert into public.member_invitations (tenant_id, email, role, invited_by, invited_by_email, expires_at, last_sent_at, email_words, sending_until)
    values (v_me.tenant, v_email, p_role::public.tenant_role, v_me.uid, v_me.email, now() + interval '7 days', now(), v_words,
            now() + interval '60 seconds')
    returning * into v_inv;
    insert into public.audit_log (tenant_id, request_id, event, actor_id, actor_type, actor_uid, actor_email, detail)
    values (v_me.tenant, null, 'member_invited', v_me.uid, 'user', v_me.uid, v_me.email,
            jsonb_build_object('invitation_id', v_inv.id, 'role', v_inv.role));
  end if;
  -- an account an earlier invite created (this company's, or another's): its emailed link dies now, and every company's
  -- recorded token for it with the link; the email the function is about to send carries the only live one
  if v_account is not null then
    perform public.invitation_kill_link(v_account);
  end if;
  return public.invitation_result(v_inv, v_open.id is null) || v_words || jsonb_build_object('account_id', v_account);
end;
$$;

create or replace function public.resend_invitation_as(p_uid uuid, p_invitation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me      record;
  v_email   text;
  v_inv     public.member_invitations;
  v_account uuid;
  v_words   jsonb;
begin
  select * into v_me from public.team_owner_of('resend_invitation', p_uid);
  select i.email into v_email from public.member_invitations i where i.id = p_invitation_id and i.tenant_id = v_me.tenant;
  if not found then
    raise exception 'resend_invitation: no such invitation in your company' using errcode = 'QA404';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('quoteagent.invite:' || v_email, 0));
  select * into v_inv from public.member_invitations i where i.id = p_invitation_id and i.tenant_id = v_me.tenant for update;
  if v_inv.state = 'pending' and v_inv.expires_at <= now() then
    v_inv.state := 'expired';
  end if;
  -- the address joined a company through another invitation: the same generic answer as begin's
  if v_inv.state = 'superseded' then
    raise exception 'resend_invitation: that address cannot be invited' using errcode = 'QA422', hint = 'not_invitable';
  end if;
  if v_inv.state <> 'pending' then
    raise exception 'resend_invitation: that invitation is %', v_inv.state using errcode = 'QA410', hint = v_inv.state;
  end if;
  perform public.invitation_send_allowed(v_me.tenant, v_inv.last_sent_at);
  perform public.invitation_address_free(v_me.tenant, v_email, 'resend_invitation');
  v_words := public.invitation_sender(v_me.tenant, v_me.email);
  update public.member_invitations i
     set last_sent_at = now(), send_count = i.send_count + 1, expires_at = now() + interval '7 days',
         email_words = v_words, sending_until = now() + interval '60 seconds'
   where i.id = v_inv.id
  returning * into v_inv;
  insert into public.audit_log (tenant_id, request_id, event, actor_id, actor_type, actor_uid, actor_email, detail)
  values (v_me.tenant, null, 'invitation_resent', v_me.uid, 'user', v_me.uid, v_me.email,
          jsonb_build_object('invitation_id', v_inv.id, 'role', v_inv.role, 'send_count', v_inv.send_count));
  v_account := public.invitation_account(v_inv.email);
  if v_account is not null then
    perform public.invitation_kill_link(v_account);
  end if;
  return public.invitation_result(v_inv, false) || v_words || jsonb_build_object('account_id', v_account);
end;
$$;

-- invitation_sent_as(p_uid, p_invitation_id, p_user_id, p_invited_at): the Edge Function reports, once Auth sent the email,
-- which account it went to and when Auth issued its token (the invited_at Auth returned). Recorded only if the database
-- agrees: the account has the invitation's address, was never confirmed, belongs to no company, its invited_at is that
-- token's (within a millisecond), and its display data — the words Auth put in that email — are THIS invitation's
-- (email_words: company and invited_by). Only that token can then bind (accept_invited_user), to the company the email
-- named. QA409 hint token_mismatch otherwise. Either way the address's in-flight lease ends.
create or replace function public.invitation_sent_as(p_uid uuid, p_invitation_id uuid, p_user_id uuid, p_invited_at timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me  record;
  v_inv public.member_invitations;
  v_at  timestamptz;
begin
  select * into v_me from public.team_owner_of('invitation_sent', p_uid);
  select * into v_inv from public.member_invitations i where i.id = p_invitation_id and i.tenant_id = v_me.tenant for update;
  if not found then
    raise exception 'invitation_sent: no such invitation in your company' using errcode = 'QA404';
  end if;
  if v_inv.state <> 'pending' then
    raise exception 'invitation_sent: that invitation is %', v_inv.state using errcode = 'QA410', hint = v_inv.state;
  end if;
  select u.invited_at into v_at from auth.users u
   where u.id = p_user_id and lower(u.email) = v_inv.email and u.email_confirmed_at is null
     and abs(extract(epoch from (u.invited_at - p_invited_at))) < 0.001
     and u.invited_at >= v_inv.last_sent_at - interval '5 seconds'
     and (u.raw_user_meta_data ->> 'company') is not distinct from (v_inv.email_words ->> 'company')
     and (u.raw_user_meta_data ->> 'invited_by') is not distinct from (v_inv.email_words ->> 'invited_by')
     and not exists (select 1 from public.profiles p where p.user_id = u.id);
  if not found then
    raise exception 'invitation_sent: the account or its token does not match this invitation' using errcode = 'QA409', hint = 'token_mismatch';
  end if;
  update public.member_invitations i set user_id = p_user_id, token_issued_at = v_at, sending_until = null where i.id = v_inv.id;
  return jsonb_build_object('invitation_id', v_inv.id, 'recorded', true);
end;
$$;

-- invitation_abort_as(p_uid, p_invitation_id): the Edge Function's email did not go out, or could not be recorded: the
-- address's in-flight lease ends now instead of after 60 s. Idempotent; the owner's own company only.
create or replace function public.invitation_abort_as(p_uid uuid, p_invitation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me record;
begin
  select * into v_me from public.team_owner_of('invitation_abort', p_uid);
  update public.member_invitations i set sending_until = null where i.id = p_invitation_id and i.tenant_id = v_me.tenant;
  return jsonb_build_object('invitation_id', p_invitation_id, 'released', found);
end;
$$;

create or replace function public.revoke_invitation(p_invitation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me   record;
  v_inv  public.member_invitations;
  v_dead boolean := true;
begin
  select * into v_me from public.team_owner('revoke_invitation');
  select * into v_inv from public.member_invitations i where i.id = p_invitation_id and i.tenant_id = v_me.tenant for update;
  if not found then
    raise exception 'revoke_invitation: no such invitation in your company' using errcode = 'QA404';
  end if;
  if v_inv.state = 'revoked' then
    return public.invitation_result(v_inv, false) || jsonb_build_object('link_revoked', true);
  end if;
  if v_inv.state <> 'pending' then
    raise exception 'revoke_invitation: that invitation is %', v_inv.state using errcode = 'QA410', hint = v_inv.state;
  end if;
  update public.member_invitations i set state = 'revoked', revoked_at = now(), revoked_by = v_me.uid where i.id = v_inv.id
  returning * into v_inv;
  -- the emailed link stops working: when the account's live token is this invitation's (no later invite replaced it), it
  -- is cleared. A revoked invitation never binds anyway (accept needs it pending); the account is never deleted.
  if exists (select 1 from auth.users u
              where u.id = v_inv.user_id and abs(extract(epoch from (u.invited_at - v_inv.token_issued_at))) < 0.001) then
    v_dead := public.invitation_kill_link(v_inv.user_id);
  end if;
  insert into public.audit_log (tenant_id, request_id, event, actor_id, actor_type, actor_uid, actor_email, detail)
  values (v_me.tenant, null, 'invitation_revoked', v_me.uid, 'user', v_me.uid, v_me.email,
          jsonb_build_object('invitation_id', v_inv.id, 'role', v_inv.role, 'link_revoked', v_dead));
  return public.invitation_result(v_inv, false) || jsonb_build_object('link_revoked', v_dead);
end;
$$;

-- ── 3. binding: the invited account gets its company and role from the invitation, database-side ─────────────────────
-- On an account's FIRST email confirmation. Binds only when all of these hold — never from anything a client sends:
--   * the confirmation consumed the invite's one-time token: an invite verify deletes it before it confirms the account;
--     an auto-confirmed sign-up on the same address (sign-ups on, confirmations off) leaves it in place (both observed
--     on GoTrue v2.197 on the local stack) — so a sign-up never binds;
--   * the token is the one Auth issued for THIS invitation's last email: the account's invited_at is the invitation's
--     recorded token_issued_at (within a millisecond) and not earlier than the invitation itself;
--   * the invitation is pending and unexpired, for the account's address, linked to this account;
--   * the account has a password-free email identity only (no OAuth / SSO identity linked to it).
-- Then: a profile with the invitation's company and role, the invitation accepted, the address's other open invitations
-- (other companies') superseded, an audit row. A failure is a WARNING and the account simply has no company.
create or replace function public.accept_invited_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare v_inv public.member_invitations;
begin
  begin
    if exists (select 1 from auth.one_time_tokens t where t.user_id = new.id and t.token_type = 'confirmation_token') then
      return null;
    end if;
    if exists (select 1 from auth.identities d where d.user_id = new.id and d.provider <> 'email') then
      return null;
    end if;
    select * into v_inv from public.member_invitations i
     where i.user_id = new.id and i.state = 'pending' and i.expires_at > now() and i.email = lower(new.email)
       and abs(extract(epoch from (new.invited_at - i.token_issued_at))) < 0.001
       and new.invited_at >= i.created_at - interval '5 seconds'
     order by i.token_issued_at desc
     limit 1
     for update;
    -- (an account that already has a company — owner SQL — hits the profile's key: a WARNING, nothing changes)
    if found then
      insert into public.profiles (user_id, tenant_id, role, joined_at) values (new.id, v_inv.tenant_id, v_inv.role, now());
      update public.member_invitations i set state = 'accepted', accepted_at = now() where i.id = v_inv.id;
      update public.member_invitations i set state = 'superseded' where i.email = v_inv.email and i.state = 'pending' and i.id <> v_inv.id;
      insert into public.audit_log (tenant_id, request_id, event, actor_id, actor_type, actor_uid, actor_email, detail)
      values (v_inv.tenant_id, null, 'invitation_accepted', new.id, 'user', new.id, new.email,
              jsonb_build_object('invitation_id', v_inv.id, 'role', v_inv.role, 'user_id', new.id));
    end if;
  exception when others then
    raise warning 'accept_invited_user: account % got no company (%: %)', new.id, sqlstate, sqlerrm;
  end;
  return null;
end;
$$;

drop trigger if exists quoteagent_link_invited_user on auth.users;
drop function if exists public.link_invited_user();
drop trigger if exists quoteagent_accept_invited_user on auth.users;
create trigger quoteagent_accept_invited_user
  after update of email_confirmed_at on auth.users
  for each row when (old.email_confirmed_at is null and new.email_confirmed_at is not null) execute function public.accept_invited_user();

-- Text a person typed, for display: control characters (Cc) become a space, format characters (Cf: bidi overrides such as
-- U+202E, zero-width and tag characters) are removed — the class below is Unicode 15's Cf, written as escapes so this file
-- holds no invisible character (apps/web team.ts displayText mirrors it; a test compares both with Unicode's \p{Cf}) —
-- surrounding space trimmed, cut to p_max; null when nothing is left.
create or replace function public.display_text(p text, p_max int)
returns text
language sql
immutable
set search_path = public
as $$
  select nullif(left(btrim(regexp_replace(regexp_replace(coalesce(p, ''), '[[:cntrl:]]', ' ', 'g'),
    '[\u00ad\u0600-\u0605\u061c\u06dd\u070f\u0890-\u0891\u08e2\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb\U000110bd\U000110cd\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0001\U000e0020-\U000e007f]',
    '', 'g')), p_max), '')
$$;

-- ── 4. roles and removal ──────────────────────────────────────────────────────────────────────────────────────────────
-- The member (of the caller's company) and the company's team lock; QA404 for anyone else.
create or replace function public.team_member(p_fn text, p_tenant uuid, p_user_id uuid)
returns public.profiles
language plpgsql
set search_path = public
as $$
declare v public.profiles;
begin
  perform pg_advisory_xact_lock(hashtextextended('quoteagent.team:' || p_tenant::text, 0));
  select * into v from public.profiles p where p.user_id = p_user_id and p.tenant_id = p_tenant for update;
  if not found then
    raise exception '%: no such member in your company', p_fn using errcode = 'QA404';
  end if;
  return v;
end;
$$;

-- The company's active owners other than p_user_id.
create or replace function public.other_owners(p_tenant uuid, p_user_id uuid)
returns int
language sql
stable
set search_path = public
as $$
  select count(*)::int from public.profiles p
   where p.tenant_id = p_tenant and p.role = 'owner' and p.removed_at is null and p.user_id <> p_user_id
$$;

create or replace function public.set_member_role(p_user_id uuid, p_role text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me  record;
  v_mem public.profiles;
begin
  select * into v_me from public.team_owner('set_member_role');
  if p_role is null or p_role not in ('owner', 'reviewer', 'viewer') then
    raise exception 'set_member_role: the role is owner, reviewer or viewer' using errcode = '22023';
  end if;
  v_mem := public.team_member('set_member_role', v_me.tenant, p_user_id);
  if v_mem.removed_at is not null then
    raise exception 'set_member_role: that member was removed — restore them first' using errcode = 'QA409', hint = 'removed_member';
  end if;
  if v_mem.role::text = p_role then
    return jsonb_build_object('user_id', v_mem.user_id, 'role', v_mem.role, 'changed', false);
  end if;
  if v_mem.role = 'owner' and public.other_owners(v_me.tenant, v_mem.user_id) = 0 then
    raise exception 'set_member_role: a company keeps at least one owner — make another member an owner first' using errcode = 'QA409', hint = 'last_owner';
  end if;
  update public.profiles p set role = p_role::public.tenant_role where p.user_id = v_mem.user_id;
  return jsonb_build_object('user_id', v_mem.user_id, 'role', p_role, 'changed', true);
end;
$$;

create or replace function public.remove_member(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me       record;
  v_mem      public.profiles;
  v_sessions boolean := false;
begin
  select * into v_me from public.team_owner('remove_member');
  v_mem := public.team_member('remove_member', v_me.tenant, p_user_id);
  if v_mem.removed_at is not null then
    return jsonb_build_object('user_id', v_mem.user_id, 'removed', true, 'changed', false, 'sessions_revoked', false);
  end if;
  if v_mem.role = 'owner' and public.other_owners(v_me.tenant, v_mem.user_id) = 0 then
    raise exception 'remove_member: a company keeps at least one owner — make another member an owner first' using errcode = 'QA409', hint = 'last_owner';
  end if;
  update public.profiles p set removed_at = now(), removed_by = v_me.uid where p.user_id = v_mem.user_id;
  -- revoke: their sessions (and refresh tokens) end; the flag above already refuses every request
  begin
    delete from auth.sessions s where s.user_id = v_mem.user_id;
    v_sessions := true;
  exception when others then
    raise warning 'remove_member: the sessions of % were not revoked (%: %) — the member is refused anyway', v_mem.user_id, sqlstate, sqlerrm;
  end;
  return jsonb_build_object('user_id', v_mem.user_id, 'removed', true, 'changed', true, 'sessions_revoked', v_sessions);
end;
$$;

create or replace function public.restore_member(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me  record;
  v_mem public.profiles;
begin
  select * into v_me from public.team_owner('restore_member');
  v_mem := public.team_member('restore_member', v_me.tenant, p_user_id);
  if v_mem.removed_at is null then
    return jsonb_build_object('user_id', v_mem.user_id, 'removed', false, 'changed', false);
  end if;
  update public.profiles p set removed_at = null, removed_by = null where p.user_id = v_mem.user_id;
  return jsonb_build_object('user_id', v_mem.user_id, 'removed', false, 'changed', true);
end;
$$;

-- ── 5. the team page's read ───────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.team_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_tenant  uuid := public.auth_tenant_id();
  v_role    public.tenant_role := public.auth_role();
  v_owner   boolean;
  v_members jsonb;
  v_invites jsonb;
begin
  if v_uid is null then
    raise exception 'team_overview: sign in to see your team' using errcode = 'QA401';
  end if;
  if v_tenant is null or v_role is null then
    raise exception 'team_overview: your account has no company role' using errcode = 'QA403';
  end if;
  v_owner := v_role = 'owner';
  select coalesce(jsonb_agg(jsonb_build_object(
           'user_id', p.user_id, 'email', u.email,
           'name', public.display_text(coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name'), 80),
           'role', p.role, 'joined_at', coalesce(p.joined_at, u.created_at), 'joined_known', p.joined_at is not null,
           'last_sign_in_at', u.last_sign_in_at, 'removed_at', p.removed_at, 'you', p.user_id = v_uid)
         order by p.removed_at is not null, array_position(array['owner', 'reviewer', 'viewer']::public.tenant_role[], p.role), lower(u.email)), '[]'::jsonb)
    into v_members
    from (select * from public.profiles p where p.tenant_id = v_tenant and (v_owner or p.removed_at is null) limit 1000) p
    join auth.users u on u.id = p.user_id;
  if v_owner then
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', i.id, 'email', i.email, 'role', i.role, 'state', case when i.state = 'pending' and i.expires_at <= now() then 'expired' else i.state end,
             'invited_by_email', i.invited_by_email, 'created_at', i.created_at, 'expires_at', i.expires_at,
             'last_sent_at', i.last_sent_at, 'send_count', i.send_count)
           order by i.created_at desc), '[]'::jsonb)
      into v_invites
      from (select * from public.member_invitations i
             where i.tenant_id = v_tenant and i.state in ('pending', 'expired')
             order by i.created_at desc limit 100) i;
  end if;
  return jsonb_build_object(
    'you', jsonb_build_object('user_id', v_uid, 'role', v_role),
    'members', v_members,
    'owners', public.other_owners(v_tenant, '00000000-0000-0000-0000-000000000000'::uuid),
    'invitations', v_invites,
    'limits', jsonb_build_object('expiry_days', 7, 'cooldown_seconds', 60, 'hourly', 20, 'open', 50));
end;
$$;

-- ── 6. the alert settings: the 14th and 15th keys of the settings document ────────────────────────────────────────────
alter table public.company_settings add column if not exists alert_snapshot_days int not null default 14;
alter table public.company_settings add column if not exists alert_escalation_hours int not null default 4;

do $$
begin
  if to_regprocedure('public.company_settings_problems_0043(jsonb)') is null then
    alter function public.company_settings_problems(jsonb) rename to company_settings_problems_0043;
  end if;
end $$;

create or replace function public.company_settings_problems(p jsonb)
returns text[]
language plpgsql
stable
set search_path = public
as $$
declare v text[];
begin
  if p is null or jsonb_typeof(p) is distinct from 'object' then
    return array['the settings must be one JSON object'];
  end if;
  v := public.company_settings_problems_0043(p - 'alert_snapshot_days' - 'alert_escalation_hours');
  if not p ? 'alert_snapshot_days' then
    v := v || 'missing setting "alert_snapshot_days"'::text;
  elsif not coalesce(jsonb_typeof(p -> 'alert_snapshot_days') = 'number' and (p ->> 'alert_snapshot_days') ~ '^[0-9]{1,2}$'
                     and (p ->> 'alert_snapshot_days')::int between 1 and 90, false) then
    v := v || 'alert_snapshot_days must be a whole number of days from 1 to 90'::text;
  end if;
  if not p ? 'alert_escalation_hours' then
    v := v || 'missing setting "alert_escalation_hours"'::text;
  elsif not coalesce(jsonb_typeof(p -> 'alert_escalation_hours') = 'number' and (p ->> 'alert_escalation_hours') ~ '^[0-9]{1,3}$'
                     and (p ->> 'alert_escalation_hours')::int between 1 and 168, false) then
    v := v || 'alert_escalation_hours must be a whole number of hours from 1 to 168'::text;
  end if;
  return v;
end;
$$;

-- The settings document: the fifteen settings, as update_company_settings takes them and the history keeps them.
create or replace function public.company_settings_doc(s public.company_settings)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select jsonb_build_object(
    'quote_currency', s.quote_currency, 'reply_languages', to_jsonb(s.reply_languages), 'terms_ref', s.terms_ref,
    'show_carriers', s.show_carriers, 'carrier_labels', s.carrier_labels, 'quote_validity_days', s.quote_validity_days, 'margin_rules', s.margin_rules,
    'fx_source', s.fx_source, 'fuel_sources', s.fuel_sources, 'llm_caps', s.llm_caps, 'llm_enabled', s.llm_enabled,
    'retention', s.retention, 'time_zone', s.time_zone,
    'alert_snapshot_days', s.alert_snapshot_days, 'alert_escalation_hours', s.alert_escalation_hours)
$$;

-- update_company_settings: verbatim from 0043, plus the two alert settings.
create or replace function public.update_company_settings(p_settings jsonb, p_expected_version int)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid      uuid := auth.uid();
  v_tenant   uuid := public.auth_tenant_id();
  v_role     public.tenant_role := public.auth_role();
  v_problems text[];
  v_old      public.company_settings;
  v_new      public.company_settings;
  v_olddoc   jsonb;
  v_newdoc   jsonb;
  v_changed  text[];
begin
  if v_uid is null then
    raise exception 'update_company_settings: only a signed-in owner can change the company settings' using errcode = 'check_violation';
  end if;
  if v_tenant is null then
    raise exception 'update_company_settings: caller has no tenant' using errcode = 'check_violation';
  end if;
  if v_role is distinct from 'owner' then
    raise exception 'update_company_settings: the % role cannot change the company settings — only the owner can', coalesce(v_role::text, 'unknown')
      using errcode = 'QA403';
  end if;
  if p_expected_version is null then
    raise exception 'update_company_settings: the version the owner edited is required' using errcode = 'check_violation';
  end if;
  v_problems := public.company_settings_problems(p_settings);
  if cardinality(v_problems) > 0 then
    raise exception 'update_company_settings: the settings are invalid: %', array_to_string(v_problems[1:10], '; ')
      || case when cardinality(v_problems) > 10 then format(' (and %s more)', cardinality(v_problems) - 10) else '' end
      using errcode = 'check_violation';
  end if;
  select * into v_old from public.company_settings s where s.tenant_id = v_tenant for update;
  if not found then
    raise exception 'update_company_settings: this company has no settings row yet — the operator creates it (docs/setup/p3a-deploy.md)'
      using errcode = 'check_violation';
  end if;
  if v_old.version <> p_expected_version then
    raise exception 'update_company_settings: the settings changed since you opened them (version % is current, you edited version %) — reload and edit again',
      v_old.version, p_expected_version using errcode = 'QA409';
  end if;
  v_olddoc := public.company_settings_doc(v_old);
  if v_olddoc = p_settings then
    -- nothing changed: no new version, no audit row
    return jsonb_build_object('version', v_old.version, 'changed', '[]'::jsonb, 'settings', v_olddoc);
  end if;

  update public.company_settings s
     set quote_currency         = p_settings ->> 'quote_currency',
         reply_languages        = array(select e from jsonb_array_elements_text(p_settings -> 'reply_languages') with ordinality x(e, ord) order by ord),
         terms_ref              = p_settings ->> 'terms_ref',
         show_carriers          = p_settings -> 'show_carriers',
         carrier_labels         = p_settings -> 'carrier_labels',
         quote_validity_days    = (p_settings ->> 'quote_validity_days')::int,
         margin_rules           = p_settings -> 'margin_rules',
         fx_source              = p_settings ->> 'fx_source',
         fuel_sources           = p_settings -> 'fuel_sources',
         llm_caps               = p_settings -> 'llm_caps',
         llm_enabled            = (p_settings ->> 'llm_enabled')::boolean,
         retention              = p_settings -> 'retention',
         time_zone              = p_settings ->> 'time_zone',
         alert_snapshot_days    = (p_settings ->> 'alert_snapshot_days')::int,
         alert_escalation_hours = (p_settings ->> 'alert_escalation_hours')::int,
         version                = v_old.version + 1
   where s.tenant_id = v_tenant
  returning * into v_new;
  v_newdoc := public.company_settings_doc(v_new);
  v_changed := array(select k from jsonb_object_keys(v_newdoc) k where v_newdoc -> k is distinct from v_olddoc -> k order by 1);

  insert into public.audit_log (tenant_id, request_id, event, actor_id, actor_type, actor_uid, actor_email, detail)
  values (v_tenant, null, 'company_settings_updated', v_uid, 'user', v_uid, v_new.updated_by_email,
          jsonb_build_object('version_from', v_old.version, 'version_to', v_new.version, 'changed', to_jsonb(v_changed)));
  return jsonb_build_object('version', v_new.version, 'changed', to_jsonb(v_changed), 'settings', v_newdoc);
end; $$;

-- ── 7. alerts ─────────────────────────────────────────────────────────────────────────────────────────────────────────
create index if not exists quote_requests_escalated on public.quote_requests (tenant_id, created_at)
  where status = 'escalated' and archived_at is null;

create or replace function public.dashboard_alerts_at(p_tenant uuid, p_now timestamptz)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_tz     text := coalesce((select s.time_zone from public.company_settings s where s.tenant_id = p_tenant), 'UTC');
  v_days   int  := coalesce((select s.alert_snapshot_days from public.company_settings s where s.tenant_id = p_tenant), 14);
  v_hours  int  := coalesce((select s.alert_escalation_hours from public.company_settings s where s.tenant_id = p_tenant), 4);
  v_today  date := (p_now at time zone v_tz)::date;
  v_snaps  jsonb;
  v_nsnap  int;
  v_escs   jsonb;
  v_nesc   int;
begin
  select count(*) into v_nsnap from public.tariff_snapshots s
   where s.tenant_id = p_tenant and s.status = 'active' and s.valid_to <= v_today + v_days;
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'import_id', s.import_id, 'tariff_id', s.tariff_id, 'version', s.version,
                                               'modes', to_jsonb(s.modes), 'valid_to', s.valid_to)
                            order by s.valid_to, s.tariff_id, s.id), '[]'::jsonb)
    into v_snaps
    from (select * from public.tariff_snapshots s
           where s.tenant_id = p_tenant and s.status = 'active' and s.valid_to <= v_today + v_days
           order by s.valid_to, s.tariff_id, s.id limit 20) s;

  with esc as (
    select q.id, left(q.subject, 160) as subject, q.escalation_reason as reason,
           coalesce((select max(a.created_at) from public.audit_log a
                      where a.request_id = q.id and a.tenant_id = p_tenant and a.event = 'transition' and a.detail ->> 'to' = 'escalated'),
                    q.created_at) as escalated_at
      from public.quote_requests q
     where q.tenant_id = p_tenant and q.status = 'escalated' and q.archived_at is null
  ), waiting as (
    select * from esc where esc.escalated_at <= p_now - make_interval(hours => v_hours)
  )
  select (select count(*) from waiting),
         coalesce((select jsonb_agg(jsonb_build_object('id', w.id, 'subject', w.subject,
                                                       'reason', case when w.reason ~ '^[a-z][a-z0-9_]{0,59}$' then w.reason end,
                                                       'escalated_at', w.escalated_at) order by w.escalated_at, w.id)
                     from (select * from waiting order by escalated_at, id limit 6) w), '[]'::jsonb)
    into v_nesc, v_escs;

  return jsonb_build_object(
    'as_of', p_now, 'tz', v_tz, 'today', v_today,
    'settings', jsonb_build_object('snapshot_days', v_days, 'escalation_hours', v_hours),
    'snapshots', jsonb_build_object('total', v_nsnap, 'items', v_snaps),
    'escalations', jsonb_build_object('total', v_nesc, 'items', v_escs));
end;
$$;

create or replace function public.dashboard_alerts()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_tenant uuid := public.auth_tenant_id();
  v_role   public.tenant_role := public.auth_role();
begin
  if v_uid is null then
    raise exception 'dashboard_alerts: sign in to see your alerts' using errcode = 'QA401';
  end if;
  if v_tenant is null or v_role is null then
    raise exception 'dashboard_alerts: your account has no company role' using errcode = 'QA403';
  end if;
  return public.dashboard_alerts_at(v_tenant, now());
end;
$$;

-- ── 8. activity ───────────────────────────────────────────────────────────────────────────────────────────────────────
-- Every kind the timeline shows (apps/web src/lib/activity.ts labels each one; a test keeps the two lists equal).
create or replace function public.activity_kinds()
returns text[]
language sql
immutable
set search_path = public
as $$
  select array['approved', 'send_returned', 'sent', 'rerun', 'drafted', 'escalated', 'run_error', 'archived', 'unarchived',
               'rate_import_activated', 'rate_import_rejected', 'settings_updated', 'role_changed', 'member_invited',
               'invitation_resent', 'invitation_revoked', 'invitation_accepted', 'member_removed', 'member_restored']
$$;

create or replace function public.activity_kind(p_event text, p_actor_type text, p_from text, p_to text)
returns text
language sql
immutable
parallel safe
set search_path = public
as $$
  select case
    when p_event = 'transition' then case
      when p_to = 'sending' and p_actor_type = 'user' then 'approved'
      when p_to = 'awaiting_review' and p_from = 'sending' then 'send_returned'
      when p_to = 'sent' then 'sent'
      when p_to = 'received' and p_actor_type = 'user' then 'rerun'
      when p_to = 'awaiting_review' then 'drafted'
      when p_to = 'escalated' then 'escalated'
      when p_to = 'error' then 'run_error'
    end
    when p_event in ('archived', 'unarchived', 'rate_import_activated', 'rate_import_rejected', 'member_invited', 'invitation_resent',
                     'invitation_revoked', 'invitation_accepted', 'member_removed', 'member_restored') then p_event
    when p_event = 'company_settings_updated' then 'settings_updated'
    when p_event = 'profile_role_changed' then 'role_changed'
  end
$$;

create index if not exists audit_log_activity on public.audit_log (tenant_id, created_at, seq)
  where public.activity_kind(event, actor_type, detail ->> 'from', detail ->> 'to') is not null;
create index if not exists audit_log_activity_kind
  on public.audit_log (tenant_id, (public.activity_kind(event, actor_type, detail ->> 'from', detail ->> 'to')), created_at, seq)
  where public.activity_kind(event, actor_type, detail ->> 'from', detail ->> 'to') is not null;
create index if not exists audit_log_activity_actor on public.audit_log (tenant_id, actor_uid, created_at, seq)
  where public.activity_kind(event, actor_type, detail ->> 'from', detail ->> 'to') is not null;

-- A member named in a detail: their id and current address (the company's own members only).
create or replace function public.activity_member(p_tenant uuid, p_id text)
returns jsonb
language sql
stable
set search_path = public
as $$
  select case when p_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    jsonb_build_object('id', p_id::uuid,
                       'email', (select u.email from public.profiles p join auth.users u on u.id = p.user_id
                                  where p.user_id = p_id::uuid and p.tenant_id = p_tenant))
  end
$$;

-- An activity row's detail, per kind, allowlisted (never a cost, a hash, an extraction or a body).
create or replace function public.activity_detail(p_tenant uuid, p_kind text, d jsonb, p_owner boolean)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  c_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  c_id   constant text := '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$';   -- a mapping id (rate_mappings' own rule)
  c_role constant text[] := array['owner', 'reviewer', 'viewer'];
  c_keys constant text[] := array['carrier_labels', 'fuel_sources', 'fx_source', 'llm_caps', 'llm_enabled', 'margin_rules', 'quote_currency',
                                  'quote_validity_days', 'reply_languages', 'retention', 'show_carriers', 'terms_ref', 'time_zone',
                                  'alert_snapshot_days', 'alert_escalation_hours'];
begin
  if jsonb_typeof(d) is distinct from 'object' then
    d := '{}'::jsonb;
  end if;
  return case
    when p_kind = 'rerun' then jsonb_build_object('from', case when d ->> 'from' in ('escalated', 'error') then d ->> 'from' end)
    when p_kind = 'escalated' then jsonb_build_object('reason', case when d ->> 'reason' ~ '^[a-z][a-z0-9_]{0,59}$' then d ->> 'reason' end)
    when p_kind in ('rate_import_activated', 'rate_import_rejected') then jsonb_build_object(
      'import_id', case when d ->> 'import_id' ~ c_uuid then d ->> 'import_id' end,
      'mapping_id', case when d ->> 'mapping_id' ~ c_id then d ->> 'mapping_id' end)
      || case when p_kind = 'rate_import_activated'
              then jsonb_build_object('snapshots', case when jsonb_typeof(d -> 'snapshots') = 'array' then jsonb_array_length(d -> 'snapshots') end)
              else jsonb_build_object('reason', case when jsonb_typeof(d -> 'reason') = 'string' then public.display_text(d ->> 'reason', 200) end) end
    when p_kind = 'settings_updated' then jsonb_build_object(
      'version_from', case when jsonb_typeof(d -> 'version_from') = 'number' then (d ->> 'version_from')::numeric::bigint end,
      'version_to', case when jsonb_typeof(d -> 'version_to') = 'number' then (d ->> 'version_to')::numeric::bigint end,
      'changed', coalesce((select jsonb_agg(k order by k) from jsonb_array_elements_text(case when jsonb_typeof(d -> 'changed') = 'array' then d -> 'changed' else '[]' end) k
                            where k = any (c_keys)), '[]'::jsonb))
    when p_kind = 'role_changed' then jsonb_build_object(
      'member', public.activity_member(p_tenant, d ->> 'user_id'),
      'from', case when d ->> 'from' = any (c_role) then d ->> 'from' end,
      'to', case when d ->> 'to' = any (c_role) then d ->> 'to' end)
    when p_kind in ('member_removed', 'member_restored') then jsonb_build_object('member', public.activity_member(p_tenant, d ->> 'user_id'))
    when p_kind in ('member_invited', 'invitation_resent', 'invitation_revoked', 'invitation_accepted') then jsonb_build_object(
      'invitation_id', case when d ->> 'invitation_id' ~ c_uuid then d ->> 'invitation_id' end,
      'role', case when d ->> 'role' = any (c_role) then d ->> 'role' end,
      'email', case when p_owner and d ->> 'invitation_id' ~ c_uuid then
                 (select i.email from public.member_invitations i where i.id = (d ->> 'invitation_id')::uuid and i.tenant_id = p_tenant) end)
    else '{}'::jsonb
  end;
end;
$$;

create or replace function public.activity_feed(p_kinds text[], p_actor text, p_from date, p_to date, p_before_at timestamptz,
                                                p_before_seq bigint, p_limit int)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_tenant uuid := public.auth_tenant_id();
  v_role   public.tenant_role := public.auth_role();
  v_tz     text;
  v_actor  uuid;
  v_kind   constant text := 'public.activity_kind(a.event, a.actor_type, a.detail ->> ''from'', a.detail ->> ''to'')';
  v_sql    text;
  v_rows   jsonb;
  v_n      int;
  v_next   jsonb;
  v_items  jsonb;
begin
  if v_uid is null then
    raise exception 'activity_feed: sign in to see your company''s activity' using errcode = 'QA401';
  end if;
  if v_tenant is null or v_role is null then
    raise exception 'activity_feed: your account has no company role' using errcode = 'QA403';
  end if;
  if p_limit is null or p_limit not between 1 and 100 then
    raise exception 'activity_feed: a page is 1–100 items' using errcode = '22023';
  end if;
  if p_kinds is not null and (cardinality(p_kinds) = 0 or not p_kinds <@ public.activity_kinds()) then
    raise exception 'activity_feed: unknown activity kind' using errcode = '22023';
  end if;
  if p_actor is not null and p_actor <> 'system' then
    if p_actor !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'activity_feed: the person is a member id or system' using errcode = '22023';
    end if;
    v_actor := p_actor::uuid;
  end if;
  if (p_before_at is null) <> (p_before_seq is null) then
    raise exception 'activity_feed: the cursor is a time and a sequence number together' using errcode = '22023';
  end if;
  if p_from is not null and p_to is not null and p_from > p_to then
    raise exception 'activity_feed: the first day is after the last' using errcode = '22023';
  end if;
  v_tz := coalesce((select s.time_zone from public.company_settings s where s.tenant_id = v_tenant), 'UTC');

  v_sql := 'select a.seq, a.created_at, a.actor_type, a.actor_uid, a.actor_email, a.request_id, a.detail, ' || v_kind || ' as kind'
        || ' from public.audit_log a where a.tenant_id = $1 and ' || v_kind || ' is not null';
  if p_kinds is not null then v_sql := v_sql || ' and ' || v_kind || ' = any ($2)'; end if;
  if p_actor = 'system' then v_sql := v_sql || ' and a.actor_type = ''system'''; end if;
  if v_actor is not null then v_sql := v_sql || ' and a.actor_uid = $3'; end if;
  if p_from is not null then v_sql := v_sql || ' and a.created_at >= $4'; end if;
  if p_to is not null then v_sql := v_sql || ' and a.created_at < $5'; end if;
  if p_before_at is not null then v_sql := v_sql || ' and (a.created_at, a.seq) < ($6, $7)'; end if;
  v_sql := v_sql || ' order by a.created_at desc, a.seq desc limit $8';

  execute 'select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc, r.seq desc), ''[]''::jsonb), count(*) from (' || v_sql || ') r'
    into v_rows, v_n
    using v_tenant, p_kinds, v_actor,
          case when p_from is not null then p_from::timestamp at time zone v_tz end,
          case when p_to is not null then (p_to + 1)::timestamp at time zone v_tz end,
          p_before_at, p_before_seq, p_limit + 1;

  select coalesce(jsonb_agg(jsonb_build_object(
           'seq', (r ->> 'seq')::bigint, 'at', r -> 'created_at', 'kind', r ->> 'kind',
           'actor', jsonb_build_object('type', r ->> 'actor_type', 'id', r -> 'actor_uid',
                                       'email', case when r ->> 'actor_type' = 'user' then r -> 'actor_email' end),
           'request', case when r ->> 'request_id' is not null then jsonb_build_object('id', r -> 'request_id')
                        || coalesce((select jsonb_build_object('subject', left(q.subject, 160), 'archived', q.archived_at is not null)
                                       from public.quote_requests q where q.id = (r ->> 'request_id')::uuid and q.tenant_id = v_tenant),
                                    '{"subject": null, "archived": false}'::jsonb) end,
           'detail', public.activity_detail(v_tenant, r ->> 'kind', r -> 'detail', v_role = 'owner'))
         order by x.o), '[]'::jsonb)
    into v_items
    from jsonb_array_elements(v_rows) with ordinality x(r, o)
   where x.o <= p_limit;

  -- the cursor: the last item shown, when there is more
  if v_n > p_limit then
    v_next := jsonb_build_object('at', (v_rows -> (p_limit - 1)) -> 'created_at', 'seq', ((v_rows -> (p_limit - 1)) ->> 'seq')::bigint);
  end if;
  return jsonb_build_object('tz', v_tz, 'items', v_items, 'next', v_next);
end;
$$;

-- ── 9. live updates: the request transitions reach the dashboard (RLS-checked per subscriber) ─────────────────────────
do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'audit_log') then
    alter publication supabase_realtime add table public.audit_log;
  end if;
end $$;

-- ── 10. access ────────────────────────────────────────────────────────────────────────────────────────────────────────
-- the browser's reads and the owner's acts: authenticated only (each checks the session, the company and the role)
revoke all on function public.revoke_invitation(uuid) from public, anon, service_role;
revoke all on function public.set_member_role(uuid, text) from public, anon, service_role;
revoke all on function public.remove_member(uuid) from public, anon, service_role;
revoke all on function public.restore_member(uuid) from public, anon, service_role;
revoke all on function public.team_overview() from public, anon, service_role;
revoke all on function public.dashboard_alerts() from public, anon, service_role;
revoke all on function public.activity_feed(text[], text, date, date, timestamptz, bigint, int) from public, anon, service_role;
-- creating, renewing and recording an invitation: ONLY the invite-member Edge Function (service_role), with the uid Auth
-- confirmed — never the browser, so every invitation comes with its email
revoke all on function public.begin_invitation_as(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.resend_invitation_as(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.invitation_sent_as(uuid, uuid, uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.invitation_abort_as(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.begin_invitation_as(uuid, text, text) to service_role;
grant execute on function public.resend_invitation_as(uuid, uuid) to service_role;
grant execute on function public.invitation_sent_as(uuid, uuid, uuid, timestamptz) to service_role;
grant execute on function public.invitation_abort_as(uuid, uuid) to service_role;
grant execute on function public.revoke_invitation(uuid) to authenticated;
grant execute on function public.set_member_role(uuid, text) to authenticated;
grant execute on function public.remove_member(uuid) to authenticated;
grant execute on function public.restore_member(uuid) to authenticated;
grant execute on function public.team_overview() to authenticated;
grant execute on function public.dashboard_alerts() to authenticated;
grant execute on function public.activity_feed(text[], text, date, date, timestamptz, bigint, int) to authenticated;
-- internal: no API role (the triggers run as their owner; the helpers only inside the functions above)
revoke all on function public.invitation_email(text) from public, anon, authenticated, service_role;
revoke all on function public.invitation_result(public.member_invitations, boolean) from public, anon, authenticated, service_role;
revoke all on function public.team_owner(text) from public, anon, authenticated, service_role;
revoke all on function public.invitation_sender(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.invitation_send_allowed(uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.team_owner_of(text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.invitation_account(text) from public, anon, authenticated, service_role;
revoke all on function public.invitation_kill_link(uuid) from public, anon, authenticated, service_role;
revoke all on function public.invitation_address_free(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.display_text(text, int) from public, anon, authenticated, service_role;
revoke all on function public.accept_invited_user() from public, anon, authenticated, service_role;
revoke all on function public.audit_profile_access_change() from public, anon, authenticated, service_role;
revoke all on function public.team_member(text, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.other_owners(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.company_settings_problems_0043(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.company_settings_problems(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.company_settings_doc(public.company_settings) from public, anon, authenticated, service_role;
revoke all on function public.dashboard_alerts_at(uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.activity_kinds() from public, anon, authenticated, service_role;
revoke all on function public.activity_kind(text, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.activity_member(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.activity_detail(uuid, text, jsonb, boolean) from public, anon, authenticated, service_role;
-- restated, grants as before (create or replace keeps them; stated again for the record)
revoke all on function public.update_company_settings(jsonb, int) from public, anon, service_role;
grant execute on function public.update_company_settings(jsonb, int) to authenticated;
revoke all on function public.auth_role() from public, anon, service_role;
grant execute on function public.auth_role() to authenticated;
revoke all on function public.auth_tenant_id() from public;
grant execute on function public.auth_tenant_id() to anon, authenticated, service_role;
