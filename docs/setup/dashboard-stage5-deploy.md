# Deploying dashboard Stage 5 — Team, invitations, live updates, alerts and activity (migration 0045 + `invite-member`)

For the owner. Applies to the hosted Supabase project (database, one Edge Function, Auth settings) and the dashboard
(Vercel). The worker (Trigger.dev), the rates CLI and the ingest path keep working unchanged and need no new grant.

**What 0045 does** (one file, after 0044).
- **Members can be removed — reversibly.** `profiles.removed_at` / `removed_by`, plus `joined_at` for new members.
  `auth_tenant_id()` and `auth_role()` return nothing for a removed member, so on their next request every page, every
  read, every act and every live update refuses them. Their Auth sessions are deleted, so they are signed out
  everywhere. Restoring clears the flag; they sign in again by magic link with the role they had. Nobody is removed by
  the migration: until an owner removes someone, the two functions behave exactly as before.
- **The owner's acts.** Each is a role-checked SECURITY DEFINER function (`QA401` no session, `QA403` not an owner).
  - From the dashboard: `set_member_role`, `remove_member`, `restore_member`, `revoke_invitation`.
  - Creating, resending and recording an invitation: `begin_invitation_as`, `resend_invitation_as`,
    `invitation_sent_as` and `invitation_abort_as`. Only the service role may call them, which means only the
    `invite-member` function. No browser role can, so no invitation exists without its email. The function passes the
    uid Auth confirmed for the owner's token, and the database works out the company and the role from that uid.

  A company always keeps an active owner (`QA409 last_owner`). Every team act of a company waits on one lock taken
  before the caller's role is read, so two owners demoting each other cannot both pass. Every act is an audit row: role
  changes, removals, restores, invitations sent, resent, revoked and accepted.
- **Invitations** (`member_invitations`; no API role reads or writes it).
  - At most one open invitation per (company, address). Companies do not block each other: an owner cannot hold an
    address against other companies.
  - Expiry and limits: 7 days, renewed by a resend; 60 s between sends; 20 sends per company per hour; 50 open.
  - Refusals: a member's address (`QA409`). Another company's member, or an account without a company, gets one
    generic refusal (`QA422`) that names no company.
  - Auth keeps one live link per account. A new email (another company's invitation, or a resend) replaces the earlier
    link, and the database clears that earlier link at once — and forgets every company's recorded token for the
    account, so an account confirmed any other way afterwards binds nobody. Only the link actually clicked can bind,
    and only to the company that sent it. The other company's open invitation for the address is then marked superseded.
  - **One email to an address at a time.** While one company's email is in flight (its begin ran, its record has not —
    at most 60 s), another company's invite or resend of that address answers "An invitation to that address is being
    sent right now — try again in a minute" (`QA429 address_busy`, naming no company). Without this, a second company
    could create the account in between with its own words, and the first email would name the wrong company.
  - A token is recorded only if the account's display words (company, inviter) are this invitation's — so the company
    the email names is the company the link binds to.
  - Revoking clears the invitation's live link. No account is ever deleted.
- **Binding happens in the database**, in one trigger on `auth.users`, on an account's first email confirmation. It
  binds only when all four hold:
  1. the confirmation used up the invite's one-time token;
  2. the token is the one Auth issued for this invitation's email (the function records it right after sending, only
     if the email named this company), and it is not older than the invitation;
  3. the invitation is pending and unexpired, for the same address and account;
  4. the account has no OAuth or SSO identity.

  Then the account gets the invitation's company and role. Nothing a client sends, user metadata included, decides
  either. The trigger never blocks Auth's own write: a failure is a `WARNING` and the account simply has no company.
- **Alerts.** `dashboard_alerts()` lists active rate snapshots whose last valid day is within N days (the company's
  days), and escalations waiting at least H hours.
  - N and H are two new company settings, `alert_snapshot_days` (default 14) and `alert_escalation_hours` (default 4).
  - They are versioned like every setting: a new version, a history row and an audit row.
  - Stale FX and fuel alerts come with P3a-2/3. None is shown before then.
- **Activity.** `activity_feed(…)` returns the company's audit timeline:
  - allowlisted fields only (never a cost, a model, a hash or an email body);
  - an invitee's address for owners only;
  - keyset pages, with filters by type, person and local days.

  Three partial indexes on `audit_log` cover activity rows only.
- **Live updates.** `audit_log` joins the `supabase_realtime` publication (with `quote_requests` and `drafts`). Realtime
  checks each change against the subscriber's RLS (`audit_log` has RLS on, and its one policy is
  `tenant_id = auth_tenant_id()`), so a member hears only their own company, and a removed member nothing. Members could
  already read these rows (ASSUMPTIONS Q28).

**What changes for users.**
- **Team** and **Activity** appear in the sidebar under Company. Owners invite, change roles, remove and restore
  members, and resend or revoke invitations. Everyone else sees the team read-only.
- **A bell** in the sidebar's head:
  - alerts, plus new requests, quotes ready for review and escalations as they happen;
  - one toast per burst;
  - an optional desktop notification, which shows counts only.
- **The Overview** opens with the alerts. **Settings** has an Alerts section (owners).
- **An invitation email** names who invited and the company. Its link opens an accept page (the link's token moves into
  a short-lived cookie, so the page's address carries none). Pressing Accept signs the invitee in and shows "Is this
  you? You're signed in as <address> and joined <company> as <role>", with **Continue** and **This isn't me — sign out**
  (immediate). Someone else's link opened in your browser is seen, and undone, before any work is done in their account.
- **Sign-out** accepts only a POST from the dashboard itself (another site cannot sign you out).

## Required Auth settings
These are part of the security of invitations, not preferences. The database cannot see how an account came to be
confirmed, so it relies on Auth confirming an invited address only through the invite link.

| Setting (Supabase dashboard → Authentication) | Required | Read by the check as |
|---|---|---|
| Sign In / Providers → **Allow new users to sign up** | **off** | `disable_signup = true` |
| Providers → Email → **Confirm email** | **on** | `mailer_autoconfirm = false` |
| **Anonymous sign-ins** | off | `external_anonymous_users_enabled` not true |
| **OAuth providers** (Google, Azure, GitHub, …) and **SAML SSO** | none enabled | no `external_<provider>_enabled`, no `saml_enabled` |
| Email Templates → **Invite user** | the body of `supabase/templates/invite.html` | `mailer_templates_invite_content` contains `/auth/callback?token_hash=` |

- **Why.** With sign-ups on and Confirm email off, anyone can sign up with an invited address and Auth itself hands them
  a confirmed session for it. This was reproduced against Auth on the local stack. 0045's binding rules keep such an
  account out of the company (rule 1: a sign-up does not use up the invite's token). That was also reproduced. Auth's
  own session for the address is still something these settings must prevent.
- **Do not enable any OAuth or SSO provider without re-reviewing invitation binding.** An account confirmed by a
  provider is not bound (rule 4), but a provider changes how accounts appear for an invited address, and the binding
  was reviewed without one.
- **Links other than the invite link, as they really behave** (observed on Auth, GoTrue v2.197):
  - A signup-type confirmation link (after Auth's `/resend`) or a password-reset link, opened from the invitee's own
    mailbox, also binds them — to the company that invited them, with the invited role. It needs the mailbox, and it
    changes neither the company nor the role. (A check on Auth's `confirmation_sent_at` was tried to tell these apart:
    Auth clears that field before it confirms on both the invite path and the signup path, so it cannot.)
  - Anyone can kill an invite link without the mailbox: Auth's `/resend` for an invited, unconfirmed address replaces
    its one confirmation token, so the emailed invite link stops working. The owner resends.
- **The check.** `scripts/check-auth-config.sh` is read-only: one `GET /v1/projects/{ref}/config/auth` to the Management
  API, using `SUPABASE_PROJECT_REF` and `SUPABASE_ACCESS_TOKEN` from `.env` (as `scripts/db.sh` does). The token never
  appears in a process's arguments (the shell's `printf` builtin hands the header to curl on stdin, `-H @-`). It prints
  the settings it checked and its verdicts — never a value, the response (which holds provider and SMTP settings) or the
  token. It exits 0 only when every row above holds, the template included (a template it cannot read is a problem).
  Run it before the function goes live, and again after any change to Auth settings.

## Order
| Order | During the window | Ends when |
|---|---|---|
| **Recommended: 0045, then the Auth settings (checked), then the function, then the dashboard** | Nothing changes for users: the running dashboard calls none of the new functions. | the new dashboard is promoted |
| Dashboard first | Team and Activity show "could not be read"; the bell has no alerts; inviting answers "Invitations are not available right now". Everything else works. | 0045 and the function are live |

Never deploy the function before `scripts/check-auth-config.sh` prints OK.

## Apply
1. **Back up** the database (Supabase dashboard → Database → Backups).
2. **Check the platform allows what 0045 relies on.** This is read-only, in the SQL editor:
   ```sql
   select has_table_privilege('postgres', 'auth.users', 'TRIGGER') as triggers_on_auth_users,
          has_table_privilege('postgres', 'auth.one_time_tokens', 'SELECT')
            and has_table_privilege('postgres', 'auth.identities', 'SELECT') as can_read_tokens,
          has_table_privilege('postgres', 'auth.sessions', 'DELETE') as can_end_sessions,
          has_table_privilege('postgres', 'auth.one_time_tokens', 'DELETE')
            and has_table_privilege('postgres', 'auth.users', 'UPDATE') as can_kill_invite_links,
          (select count(*) from pg_publication where pubname = 'supabase_realtime') = 1 as realtime_publication;
   ```
   - `triggers_on_auth_users` and `can_read_tokens` must be true. **If either is false, stop:** invitations could not
     bind (the trigger fails closed, so nobody would join).
   - `can_end_sessions` and `can_kill_invite_links` may be false on a restricted platform. Then removal still refuses
     everything at once, but sign-ins end only when they expire (within the JWT expiry, 1 h). A replaced or revoked link
     may still confirm the account, which then gets no company. The dashboard's messages say so in that case.
3. **Apply `supabase/migrations/0045_team_alerts_activity.sql`** as the owner, as one file:
   `scripts/db.sh supabase/migrations/0045_team_alerts_activity.sql`.
   - The three `audit_log` indexes cover activity rows only. They take seconds at today's sizes.
   - `auth_tenant_id()` and `auth_role()` are restated with the removed-member check. The cost is one more column test
     on a primary-key lookup.
4. **Check it landed** (read-only):
   ```sql
   select to_regprocedure('public.begin_invitation_as(uuid, text, text)') is not null as invitations,
          has_function_privilege('authenticated', 'public.team_overview()', 'EXECUTE')
            and has_function_privilege('authenticated', 'public.dashboard_alerts()', 'EXECUTE')
            and has_function_privilege('authenticated', 'public.activity_feed(text[], text, date, date, timestamptz, bigint, integer)', 'EXECUTE') as members_read,
          has_function_privilege('service_role', 'public.begin_invitation_as(uuid, text, text)', 'EXECUTE')
            and not has_function_privilege('authenticated', 'public.begin_invitation_as(uuid, text, text)', 'EXECUTE')
            and not has_function_privilege('authenticated', 'public.resend_invitation_as(uuid, uuid)', 'EXECUTE')
            and not has_function_privilege('authenticated', 'public.invitation_sent_as(uuid, uuid, uuid, timestamptz)', 'EXECUTE')
            and not has_function_privilege('authenticated', 'public.invitation_abort_as(uuid, uuid)', 'EXECUTE') as function_only,
          not has_table_privilege('authenticated', 'public.member_invitations', 'SELECT') as invitations_internal,
          exists (select 1 from pg_trigger where tgrelid = 'auth.users'::regclass and tgname = 'quoteagent_accept_invited_user')
            and not exists (select 1 from pg_trigger where tgrelid = 'auth.users'::regclass and tgname = 'quoteagent_link_invited_user') as binding_trigger,
          exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'audit_log') as live_audit,
          (select relrowsecurity from pg_class where oid = 'public.audit_log'::regclass) as audit_rls,
          (select count(*) from public.profiles where role = 'owner' and removed_at is null) >= 1 as an_owner_exists;
   ```
   All eight must be `true`. If `an_owner_exists` is false, set one first (docs/setup/p3a-deploy.md): nobody can invite
   without an owner.
5. **Auth settings** (Supabase dashboard → Authentication).
   - **The required settings** in the table above: sign-ups off, Confirm email on, no anonymous sign-ins, no OAuth or
     SSO provider.
   - **Email Templates → Invite user:**
     - subject `You have been invited to QuoteAgent`;
     - body: the contents of `supabase/templates/invite.html`.

     Its link is `{{ .SiteURL }}/auth/callback?token_hash=…&type=invite`. The default template sends a link the
     dashboard cannot use, so the template is required.
   - **URL Configuration → Site URL:** the dashboard's URL (e.g. `https://dashboard.example.com`). Invite links go there,
     never to a caller's redirect.
   - **Providers → Email → Email OTP expiration: 86400** (24 h, the maximum). The email and the Team page say "within a
     day"; a resend sends a fresh link.
   - **SMTP — set it up first.** On the Free plan, Supabase refuses to change any email template while the project uses
     its built-in email service (the Management API answers 400 `entitlement_required`; seen on 2026-12-01). The built-in
     service also delivers only to the Supabase organisation's own members, a few emails an hour. So add the company's
     SMTP (Authentication → SMTP Settings) **before** the Invite user template. Over Auth's limit, an invite answers
     "Your company has sent many invitations in the last hour".
   - **Without SMTP yet:** stop at this step and go on to step 7. Everything else in this release works without email:
     Team roles, removal and restore, live updates, alerts and activity. Leave invite-member undeployed. The Team page's
     invite form then answers "Invitations are not switched on yet…" (the platform's 404), and no email leaves. Come
     back to step 5 → 6 when SMTP is in place.
   - **Then run the check:** `scripts/check-auth-config.sh`. It must end with
     `OK: sign-ups off, email confirmation on, no anonymous sign-ins, no OAuth / SSO provider, the Invite user template
     links to /auth/callback?token_hash=`. If it prints a `PROBLEM` line, fix that setting and run it again. Do not go
     on until it prints OK.
6. **Deploy the Edge Function** from the repository root, with the Supabase CLI logged in to the account:
   ```bash
   supabase functions deploy invite-member --project-ref <your project ref>
   ```
   - **No secret needs adding.** The function reads `SUPABASE_URL`, `SUPABASE_ANON_KEY` and
     `SUPABASE_SERVICE_ROLE_KEY` (or the new `SUPABASE_PUBLISHABLE_KEYS` / `SUPABASE_SECRET_KEYS`), which the platform
     provides to every function.
   - The function first confirms the caller's token with Auth, and only then reads the request (2 KB at most). The
     service role exists only inside the function. It calls the invitation functions with the uid Auth confirmed, and
     Auth's admin API to send the invite (and to set an earlier account's display words for the email). Any failure
     after its begin ends the address's lease at once (`invitation_abort_as`).
   - Its dependency is pinned by `supabase/functions/invite-member/deno.lock` (frozen by the folder's `deno.json`); CI
     refuses any drift.
   - `supabase/config.toml` keeps the gateway's JWT check on (`verify_jwt = true`), and the function checks the token
     again with Auth.
   - If the project uses the new asymmetric JWT signing keys and the gateway refuses valid owner tokens (every invite
     answers 401), redeploy with `--no-verify-jwt`. The function's own `getUser` check still refuses any call without a
     valid session.
7. **Build and promote the dashboard** of this release on Vercel. No new environment variable is needed.

## After deploying
- **Team** (as the owner): invite a colleague's address as Reviewer. Then:
  - the email arrives naming you and the company;
  - its link opens "Join your team on QuoteAgent"; pressing Accept shows "Is this you?" with their address, the company
    and Reviewer; Continue opens the dashboard;
  - the pending row turns into a member.
- **Change their role**: it applies on their next page. Try to demote yourself as the only owner: the database refuses
  ("A company keeps at least one owner").
- **Remove and restore** them. Removing signs them out at once; restoring lets them sign in again with the same role.
- **Bell**: with the dashboard open, a new request appears in the inbox and in the bell without a reload. If the bell's
  panel says "Live updates paused", Realtime is not reachable and the page refreshes every 10 s instead.
- **Settings → Alerts**: change the window. The Overview's alerts follow, and the change is a new settings version.
- **Activity**: the invitation, the acceptance and the role change are there, with filters and older pages.
- **After any change to Auth settings**, run `scripts/check-auth-config.sh` again.

**Known limits.**
- Two companies inviting one address replace each other's link (Auth keeps one per account). Each company's Team page
  still shows its invitation as pending until one is accepted; a resend sends a working link again. While the other
  company's email is in flight (up to 60 s), inviting the address answers "being sent right now".
- Anyone can kill an emailed invite link through Auth's `/resend`; the owner resends. A signup-confirmation or
  password-reset link opened from the invitee's own mailbox also joins them to the inviting company, with the invited
  role (see Required Auth settings).
- "The email went out, but its link could not be confirmed" (the function could not record the token): that link will
  not bind. Resend within a minute. If the invitee already opened it, their account is confirmed without a company and
  the address answers "cannot be invited". Delete that account in Authentication → Users (it has no company), then
  invite again.

## Roll back
Redeploy the previous dashboard and delete the function (`supabase functions delete invite-member`). Then:
```sql
drop trigger if exists quoteagent_accept_invited_user on auth.users;
drop trigger if exists profiles_access_audited on public.profiles;
alter publication supabase_realtime drop table public.audit_log;
drop index if exists public.audit_log_activity, public.audit_log_activity_kind, public.audit_log_activity_actor, public.quote_requests_escalated;
drop function if exists public.activity_feed(text[], text, date, date, timestamptz, bigint, int), public.activity_detail(uuid, text, jsonb, boolean),
  public.activity_member(uuid, text), public.activity_kind(text, text, text, text), public.activity_kinds(),
  public.dashboard_alerts(), public.dashboard_alerts_at(uuid, timestamptz), public.team_overview(),
  public.set_member_role(uuid, text), public.remove_member(uuid), public.restore_member(uuid), public.team_member(text, uuid, uuid),
  public.other_owners(uuid, uuid), public.begin_invitation_as(uuid, text, text), public.resend_invitation_as(uuid, uuid),
  public.invitation_sent_as(uuid, uuid, uuid, timestamptz), public.revoke_invitation(uuid),
  public.invitation_send_allowed(uuid, timestamptz), public.team_owner(text), public.team_owner_of(text, uuid),
  public.invitation_sender(uuid, text), public.invitation_account(text), public.invitation_kill_link(uuid),
  public.invitation_abort_as(uuid, uuid), public.invitation_address_free(uuid, text, text),
  public.invitation_result(public.member_invitations, boolean), public.invitation_email(text), public.display_text(text, int),
  public.accept_invited_user(), public.audit_profile_access_change();
drop table if exists public.member_invitations;
-- restore 0043's settings functions and 0040's auth helpers from those migrations (re-run their create-or-replace blocks:
-- company_settings_problems_0043 renamed back, company_settings_doc, update_company_settings, auth_tenant_id, auth_role).
-- The added columns (profiles.joined_at / removed_at / removed_by, company_settings.alert_*) may stay: nothing else reads them.
```
Removed members, if any, must be restored before the rollback. The old `auth_tenant_id()` ignores `removed_at` and would
let them back in.

## Proof
- `supabase/tests/dash_members_invitations.sql`. Auth is emulated as it behaves (one confirmation token per account,
  replaced by a later invite; a click uses up the token, then confirms). It covers:
  - who may act: the invitation functions refuse every browser role (`42501`), including an owner going straight to
    PostgREST; as the service role they still check the uid;
  - the address rule's case table, shared with `apps/web` `team.test.ts`;
  - roles and the last owner (a demoted owner is refused on the next call);
  - removal: immediate, reversible and audited, with sessions deleted;
  - invitations per company: idempotency, the cooldown, the hourly and open caps, and the generic refusal that never
    names the other company; resend and revoke;
  - recording the token: another address, another or an older token, a confirmed account, one with a company, or one
    whose display words name another company are refused;
  - the lease: another company's begin or resend waits while an email is in flight; the record, an abort or 60 s end
    it; the reviewer's race past the lease records nothing and binds nobody;
  - after another company's begin killed A's link and its email never went out, an admin's confirm or an
    auto-confirmed sign-up binds nobody (the kill forgets every company's recorded token);
  - binding: the click binds the inviting company with the invited role (user metadata ignored); an auto-confirmed
    sign-up binds nothing (R1); the reviewer's four-step capture (R2) fails twice over; an unrecorded token, an older
    token, an OAuth identity, an expired or revoked invitation and a changed address bind nothing; a resend kills the
    old link and nothing binds until the new token is recorded; two companies, one address: only the clicked link binds,
    to its company, and the other invitation is superseded; revoke kills its own link only and deletes nothing; the
    trigger never blocks Auth;
  - display names: control and format characters (bidi overrides such as U+202E) removed;
  - the lock taken before the role; access;
  - **48 mutation runs**. Each counts only when its check reports the outcome expected for that guard (a message
    pattern, or a SQLSTATE and hint); any other outcome — a setup that raised, a broken check — is reported as not
    caught. The proof checks this on its own harness.
- `dash_alerts_activity.sql`. It covers:
  - the two settings and their versions;
  - the day maths' case table, shared with `alerts.test.ts`;
  - snapshot and escalation alerts in the company's days and hours;
  - the activity allowlist and canaries, every kind reachable and labelled, and the invitee's address from the
    invitation, for owners only;
  - keyset paging with ties; filters by kind, person and local days; refusals;
  - Realtime isolation: `audit_log` RLS on with exactly one read policy (`tenant_id = auth_tenant_id()`), and direct
    reads across companies return nothing;
  - **24 mutation runs**, under the same harness.
- `dash_activity_perf.sql`: 100,000 audit rows (plus 50,000 for another company). Every page answers in under 8 ms on a
  local stack.
- Matrices: `hardening_function_privileges.sql` (the three invitation functions: service role only) and
  `hardening_table_privileges.sql`.
- The function: `deno test` with the folder's `deno.json` and `--frozen` (23 tests, no network or keys), which CI's
  `functions` job runs.
- The Auth check: `scripts/check-auth-config.test.ts` (the template rule, and that the token never reaches an argument).
- The accept and sign-out routes: `apps/web/app/auth/routes.test.ts` (Accept lands on "Is this you?"; a cross-site
  sign-out or Accept is refused).

Run the SQL proofs on a local stack with `bash scripts/db-test-local.sh`, never against the hosted project.
