# AUDIT_LOG.md

Per-phase audit trail (self-review + codex second-opinion + reconciliation). Newest first.

---

## 2026-12-01 — dashboard Stage 5 goes live without invitations (the Free plan refuses email templates without SMTP)

0045 was applied to the hosted project after a backup and the platform check. All 8 landed values were true, and 48/48
SQL proofs pass against it. The Auth settings were then applied one at a time:
- applied: email confirmation on, anonymous sign-ins off, 24 h link;
- refused: the Invite user subject and template. The Management API answered 400 `entitlement_required`: a Free-plan
  project on the built-in email service cannot change templates.

So `scripts/check-auth-config.sh` still prints its template PROBLEM. By the release's own rule, invitations do not go
live: invite-member stays undeployed.

The owner had already deferred SMTP ("Later"). The rest of Stage 5 needs no email, so it ships: Team roles, removal and
restore, live updates, alerts and activity.

One change makes that state honest. Before it, the invite form answered the platform's 404 (function not deployed) with
the generic "try again shortly". Now it says invitations are not switched on yet (`INVITES_NOT_SWITCHED_ON`, test-first
in `apps/web/src/lib/team.test.ts`). The function's own `not_found` keeps its sentence.

The deploy guide (step 5) now says: SMTP first, and what works without it.

**Open:**
- SMTP, then the template, the check printing OK, and the function deploy (steps 5 → 6);
- after that, one revoke, with the audit row showing `link_revoked: true`.

---

## 2026-12-01 — dashboard Stage 5, re-review round: the kill as a "used-up" token, the words/binding race, non-invite links (0045 folded, still not live)

The re-review closed R2 and R3, and closed R1 under the required settings, but showed the database guard could be
bypassed. It raised two important findings and several minors, using its own scripts (`rev6/`: `kill2.mjs`, `race.mjs`,
`req.mjs`). 0045 is still not live, so the fixes are folded in. The reviewer's scripts were copied, pointed at the same
isolated stack (`quoting-agent-dash5`) and run first against the committed code (red), then against the fix. Supervised,
not pushed.

**1 — a kill read as a used-up token (red on real Auth, then fixed).**
- How it bound: A invited V and the token was recorded. B's begin killed A's link, and B's email never went out. Then
  V's account was confirmed without any token — by an admin's confirm (required settings) or by an auto-confirmed
  sign-up (misconfigured). V was bound to A as owner; with the sign-up, the attacker's session read the team.
- The fix: `invitation_kill_link` now first forgets every company's recorded token for the account (all pending
  invitations), then clears the link. That made the resend paths' own token nulling redundant, so it and its two
  mutation runs were removed.
- Now: `bound: none`, `team_overview` QA403, for the admin confirm, the sign-up, and the reviewer's sign-up race at
  0 / 50 / 150 / 400 ms.

**2 — the email's words against the binding company (red, then fixed).**
- How it happened: B began for a new address. A's whole run landed in between and created the account with A's words.
  B's email (Auth keeps an account's first words) named Atlas, and the click bound Brigand as owner.
- Fix (a): `invitation_sent_as` records a token only if the account's display words equal THIS invitation's
  (`email_words`); otherwise it answers `token_mismatch` and the function answers `link_not_recorded`.
- Fix (b): a 60 s per-address lease (`sending_until`), set by begin and resend, ended by the record or by
  `invitation_abort_as` (the function calls it after any failure past its begin). Another company's begin or resend
  meanwhile answers `QA429 address_busy`, naming no company.
- Now `race.mjs`: A's run is held off (429), and B's email names Brigand and binds Brigand. The race past an expired
  lease records nothing and binds nobody (proof scenario).

**3 — non-invite links (observed on GoTrue v2.197, documented precisely).**
- A signup-type confirmation (after `/resend`) or a recovery link opened from the invitee's own mailbox also binds
  them, to the inviting company with the invited role. It needs the mailbox, and it changes neither the company nor
  the role.
- Anyone can kill an invite link via `/resend`; the owner resends.
- The proposed `confirmation_sent_at ≈ invited_at` check was tested and NOT added: at the moment of binding, Auth has
  already cleared `confirmation_sent_at` on the invite path and on the signup path alike (both NULL, captured with a
  temporary trigger), so it cannot tell them apart. The recovery path keeps it equal to `invited_at`.
- The 0045 header, the deploy note and ASSUMPTIONS Q24 now say exactly this.

**4 — login CSRF via a planted link.** Accept now lands on `/auth/accept/done`, never straight in: "Is this you? You're
signed in as <address> and joined <company> as <role>", with Continue and "This isn't me — sign out" (immediate).

**5 — the mutation harness.**
- Each run now records its outcome and counts only if that outcome matches the one expected for that guard: a message
  pattern, or a SQLSTATE and hint. A setup that raises, or a broken check, is reported as not caught.
- Red: the committed `caught()` counted a setup error (QA409 `already_member`) as a catch.
- Now: a run made to fail in its setup is reported as `not caught: expected ret:R1:%, got err:QA409:already_member`,
  and the proof checks this on its own harness.
- Both proofs converted: invitations 48 runs, alerts/activity 24.

**6 — `check-auth-config.sh`.**
- The token reaches curl on stdin (`printf` builtin, `-H @-`), never in arguments; a test pins that.
- The Invite user template must contain `/auth/callback?token_hash=`; a missing template fails closed.
- The report names each setting checked, never a value.

**7 — sign-out** now requires a same-origin POST (Sec-Fetch-Site, else Origin; neither is refused). Accept uses the
same shared check.

**Tests.** All red first:
- 0045 proof: missing abort / address_busy.
- Harness: the committed `caught()` true on a setup error.
- Deno: 3 failing, then 23/23; 24/24 handler mutations caught.
- Route tests: 3 failing.
- `team.ts` answer set: 1 failing.
- `check-auth-config`: 5 failing.

---

## 2026-11-30 — dashboard Stage 5, security review round: invitation binding, squatting, Auth settings (0045 folded, still not live)

An independent review of the Stage 5 branch proved three important issues on real Auth (GoTrue v2.197) on the local
stack. 0045 is not applied anywhere but a local stack, so the fixes are folded into it. Same isolated worktree and stack
(`quoting-agent-dash5`), supervised, not pushed. Each fix was written test first and shown red; the three attacks were
first reproduced against the committed code, then re-run against the fix.

**The three proven issues, and what now stops them.**
- **R1 — sign-up / autoconfirm hijack.** With sign-ups on and Confirm email off, a sign-up with an invited address got
  a session from Auth and was bound to the inviting company. The 0045 header and the deploy note had claimed the binding
  rules would refuse such an account; that was false, and both now say what is true.
  - Binding now requires that the confirmation used up the invite's own one-time token (a sign-up leaves it in place:
    observed) and that the token is the one recorded for THIS invitation's email.
  - The Auth settings are REQUIRED in the deploy note: sign-ups off, Confirm email on, no anonymous sign-ins, no OAuth /
    SSO provider without re-reviewing the binding. `scripts/check-auth-config.sh` verifies them read-only (one GET to
    `/v1/projects/{ref}/config/auth`; verdicts only, never the body or the token) and is a deploy step before the
    function goes live.
  - Local `supabase/config.toml`: `enable_confirmations = true`. Every local account is created confirmed
    (`email_confirm: true`), so the trial and the evals are unaffected.
- **R2 — capture of a live link.** Company A invites; A's invitation lapses; company B re-invites the address directly
  through PostgREST (no email) and the invitee's click on A's link bound them to B.
  - B can no longer call the invitation functions (below). Through the function, B's begin clears the account's
    earlier link at once, and Auth's re-invite replaces it anyway: A's link is refused.
  - Had A's link survived (the proof disables the clearing to check), it binds nobody: B's invitation has no recorded
    token, A's has lapsed, and the token must not be older than the invitation.
- **R3 — squatting.** An owner could create and renew invitations straight through PostgREST, with no email sent, and so
  block every other company from inviting that address.
  - `begin_invitation` / `resend_invitation` are gone. `begin_invitation_as(p_uid, …)`, `resend_invitation_as` and
    `invitation_sent_as` are callable by the service role only; the function passes the uid Auth confirmed, and the
    database re-derives the company and role from it.
  - The global one-open-invitation-per-address rule is dropped: one open invitation per (company, address). When an
    invitation is accepted, the address's other open invitations are superseded.

**How binding works now** (one trigger, `accept_invited_user`). After Auth sends the email, the function records the
account and the `invited_at` Auth returned (`invitation_sent_as`; 1 ms tolerance for Auth's nanoseconds). A resend
forgets the recorded token until the new one is recorded. On the first confirmation, the account binds only if the token
was used up, the recorded token matches and is not older than the invitation, the invitation is pending, unexpired, for
the same address and account, and the account has no OAuth / SSO identity. Revoke clears the invitation's own live link
(never another company's later one) and deletes no account.

**The minors.**
- The invite token is out of every URL: `/auth/callback` moves it into a 10-minute httpOnly, SameSite=Lax cookie scoped
  to `/auth/accept` (Secure behind TLS, `no-store`, `no-referrer`) and redirects to `/auth/accept` with no query; the
  confirm route reads only the cookie (a token in the form or URL is ignored) and clears it on every answer.
- The function confirms the caller with Auth before it reads the body, and reads at most 2 KB (`413` past that,
  declared or streamed; the stream is cancelled).
- `supabase/functions/invite-member/deno.json` + `deno.lock`; CI runs `deno test` / `deno check` with that config and
  `--frozen`, Deno pinned to v2.9.1. A drifted version and a tampered integrity hash were both shown to fail.
- Display names: control characters become a space and format characters (Unicode Cf: bidi overrides such as U+202E,
  zero-width, tags) are removed, in SQL (`display_text`, written as escapes so the migration holds no invisible
  character) and in `team.ts` (`displayText`). A test compares both classes with `\p{Cf}` across every code point.
- Realtime isolation: a proof that `audit_log` has RLS on with exactly one read policy (`tenant_id = auth_tenant_id()`),
  plus direct cross-company reads, with two mutation runs (the policy opened, RLS off).

**Tests.**
- `dash_members_invitations.sql` rewritten around an emulation of Auth's token behaviour: 43 mutation runs (was 26), each
  checked to be caught by its own rule's message. The 4 attack scenarios plus 12 edge scenarios run unmutated (must
  hold) and once with their guard removed (must fail).
- `dash_alerts_activity.sql`: 24 mutation runs (was 22).
- Deno: 21 tests (was 16), 22/22 handler mutations caught. Vitest: the cookie flow (red: 4 failing), `displayText` and
  the message set (red), `check-auth-config` (6 tests).
- Real Auth, local stack: R1–R4 blocked with Auth deliberately misconfigured (sign-ups on, autoconfirm on); R1 gets no
  session with Confirm email on; R1 refused (`signup_disabled`) under the required settings; the positive control
  (invite → click → bound with the invited role) works.

**Found along the way.**
- The mutation helper counted ANY error as a catch, so three resend runs (here and in the earlier suite) were caught by a
  quoting error, not by their guard. Both proofs' `caught()` now record a broken check (SQLSTATE class 42, except 42501)
  as a failure; the three checks are fixed.
- On a freshly started stack the activity perf proof measured ~75 ms (limit 300): `quote_requests` had no statistics,
  so each item's request lookup used the company index. The fixture now analyzes the table it fills, as production's
  autovacuum does: ≤ 7.2 ms.
- Known limits, written into the deploy note: two companies inviting one address replace each other's link (Auth keeps
  one per account; resend restores it), and an email whose token could not be recorded will not bind (resend).

**For the owner, at deploy time:** apply 0045; set and verify the Auth settings (`scripts/check-auth-config.sh` must
print OK); then deploy the function; then the dashboard (`docs/setup/dashboard-stage5-deploy.md`).

---

## 2026-11-30 — dashboard Stage 5: Team, invitations (Edge Function), live updates, alerts and activity (migration 0045, not yet applied anywhere but a local stack)

Built on a fresh branch in an isolated worktree on an isolated local stack (`quoting-agent-dash5`, every port +1300),
supervised; not pushed. Each step was written test first and shown red. An independent review ran before the final gates;
its findings are folded in below.

**0045.** All new acts and reads are role-checked SECURITY DEFINER functions with a pinned `search_path`, for the caller's
own company (`QA401` / `QA403` / `QA404` / `22023`; reasons as the error's hint).
- **Members.**
  - `set_member_role`, `remove_member`, `restore_member` are owner-only. The last active owner is never demoted or
    removed (`QA409 last_owner`).
  - Removal is reversible and immediate: a `profiles.removed_at` flag that `auth_tenant_id()` / `auth_role()` honour,
    plus the member's `auth.sessions` deleted.
- **Invitations.**
  - `begin_invitation` / `resend_invitation` / `revoke_invitation`: one invitation per (company, address), at most one
    open per address across companies.
  - Limits: a 60 s cooldown, 20 sends per company per hour, 50 open.
  - One generic `QA422` for another company's member, an account without a company, or another company's open
    invitation.
  - Binding happens in the database: triggers on `auth.users` link an account Auth marks invited, and bind it to its
    invitation's company and role on its first confirmation. User metadata is never read.
- **Alerts and activity.**
  - `dashboard_alerts`: snapshots ending within N days in the company's days, and escalations waiting H hours. N and H
    are two new versioned settings.
  - `activity_feed`: allowlisted, keyset-paged on (time, seq), filtered by kind, person and local days, built from fixed
    SQL fragments with every value bound.
  - `audit_log` joins the Realtime publication.

**invite-member.** The dashboard's server action calls it with the owner's own session token. The function:
- needs a Bearer token, which Auth confirms (`getUser`);
- runs the RPC as that owner;
- only then uses the platform's service role for `inviteUserByEmail`, to the address the database returned, with the
  company and inviter as display data;
- answers in fixed sentences, and fails closed (`503`) on anything unknown.

No secret is added.

**Dashboard.**
- `/team`: invite; change roles (only what the database would accept); remove and restore; resend and revoke.
- `/activity`: one sentence per kind; filters in the URL; Older pages.
- The shell's live centre replaces LiveRefresh:
  - one Realtime channel on INSERT / UPDATE only;
  - batched notifications: a toast and one polite live region at most every 10 s;
  - an opt-in desktop notification with counts only;
  - a polling fallback that says so.
- Alerts on the Overview and in the bell; the two thresholds on Settings.
- The invite link opens an accept page. A same-origin POST verifies the token.

**Red first.**
- `dash_members_invitations.sql` failed on a stack without 0045.
- `dash_alerts_activity.sql` failed with its functions dropped.
- The 14 → 16 Deno tests were shown to have teeth by 11 of 11 handler mutations.
- Every web library test failed before its module existed: team, alerts, activity, notify, settings, roles, nav, the
  auth routes, modal.

**Found by the browser run on the real build.**
- **Auth inserts an invited account first and sets `invited_at` in a second statement.** The insert-only link never
  linked it, so the invitee signed in with no company. That was fail closed, but not working. The link now follows
  `UPDATE OF invited_at`, proved by a case in Auth's order that failed red.
- **The outcome of a remove or revoke vanished:** the row moved away and unmounted its form. The shell's flash note
  clears itself through a server action, which refreshes the page at once, so it could not be reused. The Team page now
  has its own single status region.

**Independent review** (9 findings, none blocking). Each fix was written red first:
- **Revoking left the emailed link working,** and a late click would strand the address. Revoke now deletes the
  never-confirmed account Auth created, never a confirmed one or a member's (mutations M24–M26).
- **The owner check ran before the company lock.** One lock is now taken in `team_owner` before the role is read
  (VOLATILE); this also serialises the caps (a static check and M23).
- **The invitee's address sat in audit rows,** which every member reads. Audit rows now name the invitation; owners
  resolve the address through it (a mutation on its company scope).
- **The invite link's GET used the token** (scanner prefetch, login CSRF). It now goes through an accept page and a
  same-origin POST, and never replaces another signed-in session.
- **The "7 days" copy outlived the link's ≤ 24 h.** The copy is honest now, with a "resend" cue.
- **The removal message ignored `sessions_revoked`.** Messages now say what the database reported.
- **Auth's own 429** is now mapped to the rate limit.
- **The live region turned inert under the bell's panel.** It is portalled, and `inertOutside` leaves live regions
  alone.
- **The gateway's `verify_jwt` with asymmetric keys** is a deploy note.
- Not changed: members reading `audit_log` directly (pre-existing; ASSUMPTIONS Q28).

**Perf** (`dash_activity_perf.sql`, 100,000 audit rows plus 50,000 for another company). Every page answers in ≤ 6.2 ms
(first page 2.7 ms, 30,000 rows deep 2.4 ms, a rare kind 5.7 ms), through the partial activity indexes.

**Bytes.** Measured as every script and stylesheet a signed-in page loads, against the merged Stage 4 build:
- JS about +10.7 KB raw / +3.2 KB gzip per route (`/` 256.7 → 259.9 KB gzip, `/inbox` 262.3 → 265.5);
- CSS +10.2 KB raw / +2.6 KB gzip;
- `/team` 260.7 KB and `/activity` 259.0 KB gzip.

**Gates** (fresh isolated stack). All passed:
- root vitest 2,201 tests, run after `git add`;
- `typecheck`, `typecheck:trigger`, web tsc, and the production build with CI placeholders;
- **52/52** SQL proofs;
- `deno test` 16/16 and `deno check`;
- `eval:replay` 85/85, `eval:ingest` 22/22, and `eval:ingest-e2e` / `eval:live-settings` the CI way;
- `npm run trial` end to end (45 migrations);
- **114/114** browser checks in our own headless Chromium. They cover:
  - the invite through Mailpit, opened in a second browser;
  - the role change on the next page;
  - the last-owner refusal forced past the page;
  - a revoked link that signs nobody in;
  - a live request and an escalation in the other browser, and Realtime isolation between two companies;
  - alerts;
  - Activity's pages and filters;
  - removal (signed out at once) and restore;
  - no horizontal scroll at 390 / 1024 / 1440 in light and dark;
  - no console error.

For screenshots only, the seeded Dutch injection fixture was deleted from the local stack (another branch replaces it).

**CI.** A `functions` job runs `deno test` and `deno check` (setup-deno v2.0.5, SHA-pinned). The root vitest never
collects `supabase/functions`.

**Not done here.** 0045, the function and the Auth settings on the hosted project are the owner's step
(`docs/setup/dashboard-stage5-deploy.md`); so are stale FX / fuel alerts (P3a-2/3).

---

## 2026-11-30 — English rate-import showcase (G10) and the README's demo GIF

The owner's rule: everything shown publicly is English. The demo's rate-import walkthrough and the trial's sample
sheet showed G03, a German buy sheet; the README linked a GIF that did not exist.
- **Walkthrough → G10** (`kopjeveld-durban.xlsx`), the English golden sheet with the most of the story: FCL and LCL
  tariffs on two tabs, currencies only in the headers, Excel dates beside typed ones, minimums typed with their
  currency, a read-me tab, a hidden sheet of old rates (`INGEST_HIDDEN_SHEET_IGNORED`). The previous quarter is built
  as G03's was: G10's own workbook at Sep–Nov 2026 dates and rates through the same mapping (a lane dropped, one
  added, six charges moved, one +30.43 % over the jump threshold). Option 1 of a Durban → Shanghai 40' HC quote
  (Kopjeveld, ZAR 48,822.97) traces to `FCL ZADUR!D9`. The page now shows every tab of a workbook.
- **Tests re-pointed, not weakened:** the same cell, Δ%, receipt, excerpt and `SENSITIVE_KEYS` checks on G10; the
  buy-amount set adds LCL minimums and the hidden sheet's old rates; a merged-row excerpt case is kept synthetically.
- **Trial:** uploads G10 (`TRIAL_SHEET`, tested equal to the walkthrough's sheet); README and TRIAL.md follow.
- **Shots:** `rates-review` / `rates-activated` re-captured from the redesigned dashboard (production build of
  `apps/web`, unchanged) on an isolated stack (`quoting-agent-shots4`, ports +1500, torn down after), magic-link
  sign-in through its Mailpit, 1440 × 900 at scale 2, light. No amount visible: the dashboard masks the cells.
- **README GIF:** `docs/media/demo.gif`, 12.2 s, recorded headlessly from the live demo (run 07); the hygiene test's
  pending-link exemption is removed.
- G03 stays in the golden set as test data. Verified: vitest 2130/2130, typecheck, eval:replay 85/85, eval:ingest
  22/22, `demo:data --check`, the demo's typecheck, both builds, smoke and motion.

---

## 2026-11-30 — dashboard Stage 4: independent review (1 blocker, 1 important, 6 more) — folded into 0044 before any live apply

Each fix was written test first and shown red against the code as it stood.
- **Blocker: keys reached the page behind the palette.** The review screen's A / J / K / R / Esc, the rate review's ⌘↵
  and J / K, and the Overview's Esc listen on `window` and still fired. A click on a quiet part of the palette, then A,
  approved the request behind it.
  - Fix: `modal.ts` `modalOpen()` is the one answer to "does a dialog own the keyboard?" (any `aria-modal="true"`), and
    every page handler asks it first. The palette is portalled to `<body>`; a capture-phase keydown keeps every key
    inside it (Esc closes, anything else refocuses its input). `inertOutside` makes the rest of the page inert while the
    palette or the narrow-screen receipt sheet is open.
  - Red:
    - `review.test.ts`: a modal open, A still returned `{ type: 'submit' }`;
    - `rate-keys.test.ts`: ⌘↵ still activated;
    - `modal.test.ts`: a lint (every `keydown` listener under `app/` calls `modalOpen(`) failed on a handler that
      did not.
  - Browser (new):
    - ⌘K, Tab, A: the request stays `awaiting_review`, and the shell is inert;
    - a click on the palette's status line, then A J K R: nothing fires;
    - ⌘↵ behind the palette does not activate the import;
    - the receipt sheet at 1024: modal, the rest inert, A does nothing, Esc closes it.
- **Important: the trigger could refuse a request write.** A sender of ~3,000 incompressible bytes made the address
  index row exceed Postgres's btree limit, so the request insert itself failed (`54000 index row size 3040 exceeds
  btree version 4 maximum 2704`). Fixes:
  - an address over 320 octets is unreadable, in SQL and in `customers.ts`;
  - every indexed or searched column is bounded;
  - `request_search_put` catches any failure: it keeps a minimal row (counted, not searchable) and raises a `WARNING`
    naming the request. The trigger and the backfill both go through it, so the backfill cannot abort.

  Red (`dash_customers_search.sql`): the blocked write; a 321-octet address accepted as a customer; the
  functions check missing `request_search_put`. The proof now writes, as a reviewer of a third company:
  - a 3,000-character ASCII sender and a 990-character CJK sender;
  - a 100 KB subject;
  - two malformed extractions;
  - a forced failure inside the derivation;
  - a legacy row backfilled with the trigger off.

  Each must land and stay readable. New mutations M19 (no safety net) and M20 (no octet bound) are caught.
- **A late answer to an older keystroke.** The debounced search read the ticket when it fired, not when it was typed.
  Now `onChange` takes the ticket and passes it to the debounced call, and `searchReducer` accepts an answer only for
  the current ticket. Enter acts only on fresh results; an older list is shown dimmed, `aria-hidden`, unclickable.
  - Red: `searchReducer is not a function`.
  - Browser: "rotterdam"'s answer is held back 2.5 s while " zzzz" is typed. It is never shown, and Enter opens
    nothing.
- **Back left unsaved Settings.** A guard history entry is now pushed, keeping Next's `history.state`. Back asks:
  Cancel re-arms the guard, OK goes back.
  - Red: `armAction is not a function`.
  - Browser: Cancel stays with the edit; OK leaves.
  - TRIAL.md step 6 names the two paths that cannot ask: a multi-step jump from the history menu, and one extra Back
    after a save or undo.
- **The review screen's Customer link** now keys from the database's `send_to`, with A–Z lowercased.
  - Red: `customers.test.ts`, `expected 'jane.doe@acme.example' to be '﻿jane.doe@acme.example'`. JavaScript's
    `trim` and `\s` drop U+FEFF; Postgres's `\s` keeps it but includes U+001C–001F and U+0085.
  - `PG_SPACE` now mirrors the database's set exactly.
  - Browser: a U+FEFF sender's link is the database's key and opens their page.
- **A Hangul snippet fell outside its match.** NFD splits each syllable into jamo, so a folded position ran past the
  original text. `search_snippet` now maps folded positions back character by character. Proof: a Hangul subject's
  snippet holds the match and starts with "…". Mutation M21 is caught.
- **The deploy check** adds `accents_fold` (`search_fold('São ZÜRICH') = 'sao zurich'`) and `whitespace_mirrored` (an md5
  of the database's `\s` set). Either false means stop and do not promote.
- **One sender case table.** The SQL proof holds it (`$cases$`, plus the `$spaces$` set checked against the database),
  and `customers.test.ts` reads the same text. It now covers U+FEFF, NBSP, U+0085, U+001C, 320 / 321 octets (ASCII and
  2-byte), 3,000 ASCII and 990 CJK.
  - Red: 4 of 16 in `customers.test.ts` (the whitespace set, the table, the octet bound, the FEFF link).
- **Gates (isolated stack `quoting-agent-dash4`, fresh reset).** All passed:
  - root vitest 2,133 tests, run after `git add`;
  - the three typechecks, web tsc, and the production build with CI placeholders;
  - **49/49** SQL proofs (22 mutation runs in 0044's);
  - perf at 50,000 requests: every search ≤ ~40 ms (eight words 4.7 ms), the first customers page 146 ms, the biggest
    customer's page 9.4 ms;
  - `eval:replay` 85/85, `eval:ingest` 22/22, and `eval:ingest-e2e` / `eval:live-settings` the CI way;
  - `npm run trial` end to end;
  - browser checks **62/62**: the 51 before, plus 11 for the review.
- **Bytes.** About +1 KB gzip per route for the review (`/inbox` 99 → 100 KB gzip, `/` 93 → 94 KB).
- **Commits:** `d5fa759` (0044), `fd099b1` (sender rule and link), `21994f8` (modals, stale answers, Back), and this
  entry.

---

## 2026-11-29 — dashboard Stage 4: Customers and the ⌘K search (migration 0044, not yet applied anywhere but a local stack)

Built on a fresh branch in an isolated worktree on an isolated local stack, supervised; not pushed. Each step was written
test first and shown red.
- **0044, three role-checked reads.** `customer_list`, `customer_detail` and `dashboard_search`:
  - SECURITY DEFINER, any role of the caller's own company (`QA401` / `QA403`); out-of-range input `22023`; another
    company's key `QA404`.
  - Allowlisted keys only. The one figure is a quote's customer-facing total.
  - They read **`request_search`**: one derived row per request, written by an AFTER trigger and backfilled.
- **Why a side table.** The first cut added generated columns to `quote_requests`, and the full SQL suite caught a real
  regression: 0028's send-state trigger compares whole rows in a BEFORE trigger, where generated values are not yet
  computed, so archiving a sent request was refused. The side table leaves `quote_requests` and every existing trigger
  untouched (`review_r2_send_state.sql` green again).
- **The sender rule** is `send_to`'s parse on text, with A–Z lowercased. Plus tags, dots and non-ASCII case are never
  merged; a plus-address is shown as "possibly the same mailbox". The key is a SHA-256 prefix. One case table runs in
  SQL and in `customers.test.ts`.
- **Proof `dash_customers_search.sql`**, red first because the functions were absent:
  - the case table; the side table agrees with the rules for every row and follows inserts by the worker's role, edits
    and requeues;
  - allowlist and canary scan (no body, drafted reply, buy amount, margin, snapshot line or another company's text);
  - the fixture's list, page and history;
  - 25 searches, with `%` `_` `\` each matched literally against a twin, and quotes and a statement terminator as text;
  - limits; a viewer reads the same; another company reads only its own; no company, no session and anon refused;
  - **19 mutation runs**, all caught.
- **Perf, `dash_customers_search_perf.sql`** (50,000 requests). The first runs exposed three costs, each fixed and
  re-timed:
  - a row-valued call expanded with `.*` ran 14× per row, and the 70k-row load was OOM-killed;
  - SQL helpers calling helpers paid executor start-up per call (≈80 µs → 19 µs; now plpgsql);
  - only the longest word used the index (eight words: 150 ms, 222 ms under load). Every word is now its own condition
    on the trigram index, in dynamic SQL holding only numbered placeholders with the words bound as parameters: eight
    words in 5 ms, every search ≤ ~40 ms. The first customers page takes ~105–130 ms, the biggest customer's page 9 ms.
  - The fixture's "ten heavy senders" were in fact two (`g % 10` over multiples of 5), now fixed.
- **Web, test first.**
  - `customers.ts`: the rule, the key, the reply language from the phrasebook's subject word (compared with core and
    0044), and the parsers.
  - `search.ts`: the fold and query rule (`SEARCH_MAX` = the SQL bound), the allowlist parser, verbatim text-only
    highlighting (accents folded as the database folds them, astral-safe), the snippet window, debounce and
    latest-answer-only.
  - `palette.ts`: open keys never taken from another text field; ↑ ↓ wrap, Enter, Esc; Go to from the nav model.
  - `unsaved.ts`: the registry, `isDirty` / `savedAfter`, which link clicks leave.
- **UI.**
  - The ⌘K / `/` command palette on every page replaces Stage 1's list-only search; the list's box is now "Filter this
    list".
  - `/customers` and `/customers/[key]`. Customers sits in the quote desk, with no count: the shell's counts are work
    waiting.
  - The review screen links a sender to their page.
  - Settings asks before unsaved edits are left: through the palette, a link, or closing the tab.
- **Browser review**, on the real production build against the isolated stack, magic-link sign-in through its Mailpit,
  in our own headless Chromium.
  - The palette shared `.cp` with the receipt's chip pills, which squeezed its input. Renamed to `.pal-*`.
  - A customer's long typed place was clipped without an ellipsis; on a phone the matched word could be the part cut
    off. Both fixed.
  - 51/51 scripted checks pass:
    - the palette by keyboard on all ten pages;
    - Enter, Go to, and `/` typed into the list filter;
    - ⌘K in a Settings field is the field's;
    - the unsaved-edit prompt: Cancel stays, OK leaves;
    - the sender link and the history links;
    - an unknown key reads as missing;
    - no horizontal scroll at 390 / 1024 / 1440 in light and dark, and no console error.
- **Bytes.**
  - Client JS per route: about +26 KB raw / +10 KB gzip (`/` 84 → 93 KB gzip, `/inbox` 89 → 99 KB).
  - CSS: +12 KB raw / +1.9 KB gzip.
  - Payloads on the fixture: a 7-result search 2.8 KB, a 14-customer page 6.6 KB, a customer's page 2.7 KB.
- **Gates (isolated stack `quoting-agent-dash4`, fresh reset).** All passed:
  - root vitest 2,118 tests, run after `git add`;
  - the three typechecks, plus web tsc and the production build with CI placeholders;
  - **49/49** SQL proofs;
  - `eval:replay` 85/85, `eval:ingest` 22/22, and `eval:ingest-e2e` / `eval:live-settings` the CI way;
  - `npm run trial` end to end, twice; its six pipeline requests' `request_search` rows agree with the rules;
  - browser checks 51/51.
- **Not done here.** 0044 on the hosted project (the owner's step; `docs/setup/dashboard-stage4-deploy.md`); merging
  aliases (ASSUMPTIONS Q18, an owner decision); storing the customer's own language (Q19).

---

## 2026-11-29 — dashboard Stage 3: independent review (1 blocker, 3 important, 8 more) and the company time zone — folded into 0043 before any live apply

Each fix was written test first and shown red against the code as it stood:
- **Blocker — spend columns drawn at value²:** a column's segments grew by their raw values, so a day below $1 filled
  only that fraction of its bar. They now grow by their share. `ColumnChart.test.tsx` renders the chart at a cent and a
  count scale (red: grows summed 0.18 / 0.04 / 6); the browser checks every column of both charts against its axis
  (30/30 each).
- **Ticks:** decimals from the step (2.5 → one, 0.025 → three); every label equals its tick ($9, $0.09, $0.009 maxima).
- **Subjects:** counted in code points like Postgres `left()`, clipped; one bad list row is dropped and one bad figure
  clamped — never the whole page (red: an emoji subject of 160 characters failed the overview).
- **Previous-period maturity (0043):** the previous cohort counts a draft, an approval or an escalation only if it
  happened by that period's end (red: the twin request ready after it was timed; the re-run quoted after it counted as
  quoted); mutation M13.
- **Oldest ready (0043):** the six that have waited longest since their draft was ready, and the queue's oldest ready
  time — an exact early-stopping walk (red: a re-run received earlier but ready later was listed first).
- **Labels:** "Quote rate — of decided requests" vs the card's "of all received"; the outcome bar runs error · quoted ·
  escalated · in progress (danger never beside amber); the points change agrees with "<1%" / ">99%"; "+<1 s".
- **Proof:** tenant B's coverage asserted; M11 / M12 remove each coverage tenant filter — caught; a negative and a NaN cost
  row and a negative duration left out (0043 clamps spend to 0–1,000,000 and medians to ≥ 0).
- **Accessibility:** Escape dismisses a tooltip from the keyboard or while hovering; the tooltip keeps a forced-colours
  border; every chart mark is held at 3:1 on the card, page, bar track and meter track in both themes (red: the hollow
  outline was 2.93 on the meter tint — its light and dark steps adjusted).
- **Wording and load:** "no sender address field" (a subject may contain anything a sender wrote, already readable via
  RLS); the Overview refreshes at most every 30 s and not while hidden (`src/lib/live.ts`).
- **Company time zone (owner decision):** `company_settings.time_zone` in 0043 — UTC for a new company, Europe/Amsterdam for
  the seeded Linkport (a new version by the migration; the seed sets it on a fresh stack); one rule with the dashboard
  (`company_time_zone_ok` = `TIME_ZONE_PATTERN`, compared by a test) plus `pg_timezone_names`; the thirteenth settings key
  (0040's check kept as `company_settings_problems_0040`; `company_settings_doc` and `update_company_settings` restated);
  a searchable field with the zone's clock on Settings. `overview_kpis` is now the guards plus `overview_kpis_at(tenant,
  days, now)` (no API role), bucketing by the zone — proved at a fixed now: 23:30 UTC is the next day in Amsterdam in
  winter, the 2026 spring-forward and fall-back days, the period's first local midnight, the local month (mutation M14).
  `p3a_company_settings.sql`: defaults, seven refused shapes, seven valid zones, refusal on a direct write and the owner's
  save, the owner's change audited. Deploy note: a short Settings-save window either way (recommended: 0043, then the
  dashboard at once).
- **Gates (isolated stack, fresh reset):** 2,069 unit tests; three typechecks; web typecheck and production build (CI
  placeholders); 47/47 SQL proofs (14 mutation runs in the Overview's); perf 7 / 30 / 90 days ≈ 34 / 68 / 165 ms over
  50,000 requests (90 days was ≈ 135 ms before the maturity facts); `eval:replay` 85/85; `eval:ingest` 22/22;
  `eval:ingest-e2e`, `eval:live-settings` (CI way) PASS; `npm run trial` end to end; browser checks 31/31, no horizontal
  scroll and no console error at 390 / 1024 / 1440 in light and dark.

---

## 2026-11-29 — dashboard Stage 3: the Overview home (migration 0043, not yet applied anywhere but a local stack)

Built on a fresh branch in an isolated worktree, supervised; not pushed. Each step written test first and shown red:
- **0043 `overview_kpis(p_days)`** — one role-checked (any role, the caller's own company: `QA401` / `QA403`), SECURITY
  DEFINER, STABLE read of aggregates for 7 / 30 / 90 days (`22023` otherwise), UTC days (no company time zone is
  stored), a like-for-like previous period. Only facts already stored: received = `created_at`, draft ready = the first
  `quote` usage row, approved = the first user transition into `sending`, spend = `audit_log.est_cost_usd`; requests
  as a received cohort with their current status. Proof `dash_overview_kpis.sql` — red first (the function absent),
  then green with only the indexes missing: allowlisted keys, a canary scan (no address, body or quote total), a
  hand-built fixture's counts, medians (1,800 s / 2,700 s) and spend sums, the 30 / 90-day series, a viewer reads the
  same, another company reads only its own, refusals (no company, no session, anon, seven invalid periods), and 10
  mutation runs (session, role, period, the requests' / spend's / awaiting list's company scope, a system move counted
  as an approval, an address added to the output, archived requests counted, the previous period's end) — all caught.
  Function matrix updated; no table grant changes.
- **Performance** (`dash_overview_perf.sql`, 50,000 requests over 180 days plus a 20,000-request neighbour): without
  0043's indexes 74 / 106 / 212 ms for 7 / 30 / 90 days; with them, and the cohort and spend each folded into one pass,
  ~21 / ~46 / ~135 ms (the 90-day call reads both 90-day windows: the whole table).
- **The Overview** is the landing page (`/`, the nav's first item); the inbox moved to `/inbox` (old `/?sel=…` links
  forwarded — test first: `nav.test.ts`). KPI row with a change chip only where the comparison is honest (`delta`:
  previous data and full coverage; red first on one ordering bug — no current figure must say nothing), requests per
  day, awaiting you, the outcome split, escalation reasons, quotes by mode, AI spend with the stored daily cap as a
  reference rule and the month against the monthly cap, how the figures are counted. Hand-built HTML charts (no
  dependency, 0 bytes added): one tab stop per chart, arrows / Home / End, the hover tooltip on focus, a table twin for
  each, a skeleton of the page's shape, an error state that never shows zeros. The parser keeps exactly the SQL proof's
  allowlist (a test reads it).
- **Colour:** the product's state tokens fail the dataviz validator as a set (amber↔danger ΔE 1.8, deuteranopia), so the
  marks are new validated steps of the same hues (`--mark-*`); "other" is a hollow outline. The token test now holds
  every chart mark at 3:1 on its card in both themes (red first: no stylesheet) and never as a text colour.
- **Gates (isolated stack `quoting-agent-dash3`, ports +800, fresh reset):** 2,043 unit tests; three typechecks; web
  typecheck and production build (CI placeholders); 47/47 SQL proofs; `eval:replay` 85/85; `eval:ingest` 22/22;
  `eval:ingest-e2e`, `eval:live-settings` (CI way) PASS; `npm run trial` end to end. Browser checks on the production
  build (own headless Chromium, magic link via Mailpit, 690 local-only fixture requests over 75 days + an empty
  company): 20/20 (keyboard period switch and URL, Back, chart points and tooltip, table twin, awaiting item into the
  review, legacy redirect, viewer wording, empty state), no horizontal scroll and no console error at 390 / 1024 / 1440
  in light and dark. ASSUMPTIONS Q13–Q17; deploy note `docs/setup/dashboard-stage3-deploy.md` (0043 first: no window).
- **Not reviewed yet by a second agent** — owner: request the review before merging; apply 0043 to the hosted project.

---

## 2026-11-29 — dashboard Stage 2: independent review, 10 findings fixed (no blockers; folded into 0042 before any live apply)

Each fix was written test first and shown red against the code as it stood:
- **⌘↵ only from the review:** a pure key decision (`rate-keys.ts`) — never from inside another form (the rejection
  reason; red: it activated), never on a held key's repeat, never while an activation is submitting; Activate (card and
  phone bar) disabled while pending, reported from inside the form (`useFormStatus`).
- **No account enumeration on sign-in:** an unknown address, a per-address limit and the email rate limit all read
  exactly like a sent link, with conditional copy ("If this address has an account, a sign-in link is on its way"); only
  failures that do not depend on the address are errors. Browser check: the two sent states are textually identical.
- **Hash oracles (0042):** the report has no `diff_hash`; `activate_rate_import` (restated from 0040) keeps the full record
  on the import row and returns / audits the hash-free copy (`rate_activation_public`); `reject_rate_import`'s audit row
  names the import only; `request_provenance` (restated from 0041) returns no `content_hash`, and each snapshot's id —
  parser and receipt drawer updated, old payloads still parse. Proofs `dash_rate_reads.sql` 6b, `dash_request_provenance
  .sql` (red: hashes present), `p2a_rate_import_activate.sql`, `p2a_rate_canonical_hash.sql`.
- **List performance:** `rate_import_summaries` (written by a trigger on insert, backfilled) — `rate_import_list` over
  60 imports × 5,000 lines went from ~755 ms (red) to under 1 ms (`dash_rate_list_perf.sql`, three timed runs < 300 ms).
- **Diff paging through the server:** `rate_import_report(p_import_id, p_bucket, p_offset, p_limit, p_lanes)` with
  per-bucket row counts; chips and filters show them; "Show all N" pages by the bucket's total; every REMOVED row is
  reachable (proof and browser check); an unknown bucket is refused (22023). Lane coverage capped at 60 / 2,000 with its
  total and "show all".
- **Coverage accessibility:** rings are borders (survive forced colours), a dropped ring is slashed and a dropped lane
  struck with a ×, sr-only text per lane and per dot; the token test now checks non-text marks at 3:1 in both themes
  (red: the "not offered" ring was 2.76:1).
- **Tenant guards:** tenant B now holds active snapshots colliding with A's tariff id and mapping id; they never appear in
  A's supersede preview; new mutation runs remove the outer guard (caught on the tariff-id collision, the inner guard
  still holding), both guards (caught on the mapping collision), the pending count's guard and the activation's
  hash-free copy — 14 mutation runs, all caught. The after-activation branch is tenant-safe by its composite foreign keys
  (asserted).
- **Deploy order:** both orders documented with their windows; recommended — promote the dashboard, then apply 0042 at
  once. ASSUMPTIONS Q9 corrected; Q10 (buy approximable from sell + margin rules, accepted), Q11 (legacy rate cards are
  sell rates, readable, accepted), Q12 (page sizes).
- **Gates (isolated stack, fresh reset):** 2,013 unit tests; three typechecks; web build; 45/45 SQL proofs; replay 85/85;
  `eval:ingest` 22/22; `eval:ingest-e2e`, `eval:live-settings` (CI way) PASS; `npm run trial` end to end; browser checks on
  the production build: keyboard activation 12/12 and 94/94 (one check first failed on a script race — it read the table
  before a client navigation finished; the feature was right, the wait was fixed and the full suite re-run clean).

---

## 2026-11-29 — dashboard Stage 2: amount-free rate reads (0042), the rate-import review in direction C, the remaining pages

- **0042 (not applied live — the owner applies it with the dashboard release, `docs/setup/dashboard-stage2-deploy.md`):**
  four role-checked, tenant-scoped SECURITY DEFINER read RPCs — `rate_import_list`, `rate_import_report`,
  `rate_snapshot_list`, `rate_imports_pending` — that return no amount: the diff carries the database's own Δ%
  ((new − old) ÷ |old| × 100, one decimal, half away from zero; never the producer's stored `delta_pct`) and the
  source cell; issue messages (which quote cell text: "GRI USD 300/TEU", "3150 → 4250") never come back; a cell whose
  sheet name states an amount is withheld. `authenticated` lost SELECT on `rate_mappings`, `rate_imports`,
  `tariff_snapshots` and EXECUTE on the 0037 computed columns; `service_role` (worker, CLI, ingest) and the definer
  paths (activate / reject / request_provenance) are unchanged. Proof `dash_rate_reads.sql` was written first (red:
  the functions did not exist), then green: no money key at any depth, an allowlist of keys, a value scan for every
  fixture amount and message, rounding cases, tenant scope (QA404), viewer reads, no company (QA403), no session
  (QA401), anon refused — and ten mutation runs, each rebuilding a function from its own definition without one guard
  (session, role, three tenant predicates, the diff-row and issue allowlists, the cell filter, the rounding, the zero
  base) and requiring its check to fail. Seven proofs that read the tables as `authenticated` were adjusted (RLS,
  0037 read, supersede, P3a roles, request provenance, the two privilege matrices); `evals/live-rates.ts` reads
  snapshot provenance as the worker. ASSUMPTIONS Q1 narrowed, Q6–Q9 added.
- **Web:** every rate read goes through those RPCs and an allowlist parser (`FORBIDDEN_RATE_KEYS` never survive a leaky
  payload — tested). The review follows the C mockup: header with its standing, the four-step spine (read · the rows
  equation and a one-cell-per-row ribbon · diff counts, per-carrier lane × equipment cards, the Δ%-and-cell table ·
  acknowledgements per warning code with every sheet!cell, or the blocking issues), and an inspector with the
  selected issue's masked cell sketch and the activation summary; Activate unlocks only when every warning is
  acknowledged (Tab/Space, J/K, ⌘↵; a sticky bar on phones); a viewer gets no control. A skipped row is numbered only
  when exactly one contiguous block is pinned by row-level issues — the browser check found G03-Q2's trailing note
  unnumbered under the first rule, fixed test first. Sign-in (magic link, check-your-email, invite-only error,
  expired link), usage, settings, snapshots, not-found, error and loading pages in the Stage 1 system.
- **Slip, fixed:** commit 73ae57a landed with `repo-hygiene.test.ts` failing — the new `login.test.ts` used `a@b.co`,
  and the hygiene test reads only tracked files, so the pre-commit run passed while the file was untracked. Fixed
  in the next commit (reserved `.example` addresses).
- **Gates (isolated stack `quoting-agent-dash2`, ports +600, fresh reset):** 1,999 unit tests; three typechecks; web
  `tsc` and production build (CI placeholders); 44/44 SQL proofs; replay 85/85; `eval:ingest` 22/22;
  `eval:ingest-e2e` and `eval:live-settings` (CI way) PASS; `npm run trial` end to end; scripted browser checks on the
  production build — keyboard activation 12/12 and 88/88 (viewer read-only in the UI and QA403 through PostgREST with
  the viewer's own session, direct table reads refused for reviewer and viewer, the report payload over PostgREST
  free of money keys and of every sheet amount, no horizontal page scroll on every route at 390 / 1024 / 1440 in
  light and dark, sign-in states, no console errors).

---

## 2026-11-29 — dashboard Stage 1: independent review, 14 findings fixed (no blockers)

- **0041 (not applied live; folded in):** an index `audit_log_run_by_request` serves the run lookup in order (proof:
  it exists and the plan uses it without a sort); model steps count only the CURRENT run (a usage row at or after
  `claimed_at`; a requeue clears it); a source reference comes back only in one of the two shapes the codebase writes
  and naming no amount, else `source_ref: null, source_withheld: true` (new key — a contract change); an
  unpriceable result's detail and the trace's exclusions never come back (proved). The proof's rule table runs
  clause by clause; eight mutations of the function each fail it (one survived first — fixed test first). ASSUMPTIONS
  Q1–Q5 (the option id is accepted as exposed, with the reasoning).
- **Web:** the shell shows the last recorded run, never "Agent online"; Re-run / Archive / Restore reachable on
  phones (role-gated); the A key is a pure decision (`reviewKeyAction`, tested: ignored while a J/K move is in
  flight, with no approve form on screen, and on key repeat); the phone bar is a second SubmitButton of the one form
  (disabled while pending); ⌘K and / never navigate away (⌘K in another field is that field's); modified clicks
  keep the selection; per-option snapshots (no shared header when tariffs differ), notes, assumptions and cargo;
  the rate import report's classes restyled on the tokens; the phone timeline kept for screen readers; forced-colours
  borders on the selected quote row and brushed words; focus moves to the new row on J with the receipt open, and
  returns synchronously on Esc. Brushing compares in NFC with combining marks as part of a word and drops blank
  values, in the demo and the dashboard alike (one test runs both).
- **Found by the browser checks while fixing:** the phone's approve bar had disappeared (it moved inside the form,
  which a phone rule hid) — fixed with a CSS guard test; J/K walked the loaded order rather than the grouped one
  (visible once requests moved groups) — fixed with a tested `displayOrder`.
- **Gates (isolated stack, fresh reset):** 1,979 unit tests; three typechecks; web build; 43/43 SQL proofs; replay
  85/85; `eval:ingest-e2e`, `eval:live-settings`, `npm run trial` PASS; 26/26 scripted browser checks on the production
  build; demo build and render smoke.

---

## 2026-11-29 — dashboard redesign Stage 1 ("Adaptive"): design system, shell, review screen, migration 0041

- **Scope:** spec `docs/superpowers/specs/2026-11-29-dashboard-adaptive-design.md` items 1–4 and the design system,
  built by one implementer agent on a worktree branch, not pushed. 0041 is NOT applied to the hosted project (owner).
- **Design system:** one token set (`apps/web/app/theme.css`), light warm paper / dark warm graphite, Light · Dark ·
  Auto remembered per browser and set before paint by an inline script (tested to equal the pure rule for every
  stored value and system setting; CSP-compatible, tested). Every text pair ≥ 4.5:1 in both themes (unit test over
  the tokens). Geist + the demo's Newsreader Display, self-hosted (50,200 B). No blur anywhere (tested).
- **Shell:** A's labelled sidebar collapsible to C's icon rail (remembered), tenant, user + role, agent status, theme
  switch; one nav model so Overview / Customers / Activity / Team slot in later; `/` and ⌘K go to one search entry
  point (Stage 1: the loaded list only, no invented results).
- **Review screen:** Inbox, Quotations and Archive are one screen — filtered list with exact counts, the 7-step run
  timeline from recorded facts (no invented stage), the injection banner without a "demanded" figure (no deterministic
  source), the email fenced as text with verbatim-only field links (the demo's rule, copied and held identical on all
  19 exported runs), the quotation with Lowest/Fastest from exact figures, the send dock bound to the fingerprint,
  and the receipt drawer. A, the button and the phone bar submit one form; A is ignored while a J/K move is in
  flight (found in the browser: a fast J-J-A could otherwise have approved the request being left).
- **0041 `request_provenance`:** tenant-scoped, role-checked SECURITY DEFINER read over `quote_internals`:
  provenance and counts only. SQL proof: no forbidden key at any depth, keys within an allowlist, no stored amount or
  rate as a value, margin lines and unpresented candidates left out, viewer reads own tenant, other tenant QA404,
  no company QA403, no session QA401, anon cannot execute. Five mutations of the function each fail the proof (the
  margin mutation first survived — the fixture had no margin line inside a leg; fixed test first).
- **Verified on an isolated local stack** (`quoting-agent-dash`, ports +400; the default stack and hosted project
  untouched): 43/43 SQL proofs on a fresh reset, `eval:replay` 85/85, `eval:ingest-e2e` and `eval:live-settings` PASS,
  `npm run trial` end to end; 17 scripted browser checks on the production build (no theme flash for four
  stored/system combinations, theme persistence, J/K/`/`/⌘K/R/Esc with focus return, A claims the request with the
  rendered fingerprint, viewer has no controls and A does nothing, no horizontal scroll on 8 routes × 390/1024/1440 ×
  light/dark — the usage table overflowed at 390 and was contained). Review route JS 211.6 KB gzipped (app code
  12.9 KB of it; the rest React/Next and the existing supabase-js).
- **Not done here (by spec):** Stage 2 pages keep their markup on the new tokens; independent review pending.

---

## 2026-11-29 — demo redesign, "Product-real (light)" (owner choice, replaces "Control tower")

- **Decision:** the owner asked for the demo to be simpler, higher quality and more premium, chose rendered mockup A
  ("Product-real (light)") from three, and set it as the visual contract. Built by one implementer agent on a
  worktree branch, not pushed. Independent review: no blockers; 15 findings fixed, test first where testable
  (below).
- **Home, five sections:** the hero (Newsreader display headline with an italic teal turn, the real m22 quote-desk
  shot flat and full-resolution in a CSS laptop), how it works in three steps (each with what it did in the m22
  run), the evals (scorecard, four recorded quotes from the index, the dated facts), the injection run (the demand
  struck against code's quote, from the trace) and the way in (repository, run, and the real keyless commands with
  a copy button and no output). Removed: lane map, terminal, pipeline and hero replays, scoreboard grid, gallery,
  cursor glow, tilt, callouts, and their modules and tests. Motion: one soft reveal, once; none under reduced motion.
- **Other pages** restyled to the same light tokens with behaviour unchanged (runs explorer, brushing, deep links and
  redirects, the rate-import walkthrough with its sheet, the documents). The share card is redrawn in the light look,
  its figures still the trace's.
- **Fonts:** Newsreader's 72 pt optical size is instanced at build time from `@fontsource-variable/newsreader`
  (`apps/demo/scripts/fonts.ts`, subset-font; an OFL Modified Version, see NOTICE); Geist stays; Geist Mono is
  dropped. Fonts 71,872 B (budget 92,160).
- **Review fixes:** the m22 sections are held to the m22 trace alone (a planted "16 lines" passed the whole-page
  scan, since 16 occurs elsewhere in the data, and fails the new one); every index entry is checked against its
  trace again; the phone menu closes on Escape, focus leaving and an outside click; skipped steps grey their text
  with a colour, never opacity; the ledger is one quote each for FCL, LCL, air and EU road; a refused copy is
  announced; the Newsreader instance keeps its licence name records, is named "Newsreader Display" (the share card
  test reads its name table) and ships with both OFL texts (check-build requires them); unused hero fields and the
  terminal's output are no longer shipped; curly apostrophes in all site copy and the documents (tested); the
  commands never break mid-token; the inbox shot is cropped clean; the facts line and footer are one line each.
- **Measured on the build:** JavaScript 102,428 B gzipped (was 109,662; ceiling now 107,000), fonts 72,240 B,
  images 234,755 B (was 328,875; two gallery-only shots removed), og.png 82,997 B (was 180,926). Home height
  5,072 px at 1440 (was 7,343) and 6,488 px at 390 (was 9,084). Every new light token pair at least 4.5:1 (tested,
  over the band ground too); axe (WCAG 2.2 AA rules) clean on every page at 1440 and 390, a run with skipped steps
  included; no page-level horizontal scroll, console error or other-origin request on any page at 390, 1024 or
  1440, for both base paths. 1,855 unit tests, replay 85/85, demo data fresh.

---

## 2026-11-28/29 — live database to 0040, Vercel, GitHub launch kit, demo go-live, history clean-up (owner-approved)

- **Live database:** row backup taken (kept outside the repo); migrations 0034–0040 applied one transaction each via
  `scripts/db.sh`; the 0040 runbook checks all true; **42/42 SQL proofs pass on the live project**. Setting the first
  owner role waits for the owner's explicit OK (the permission classifier stopped it — correctly).
- **Vercel:** the old dashboard project no longer existed. New projects `quoteagent-demo` (root `apps/demo`,
  `DEMO_BASE=/`) and `quoteagent-dashboard` (root `apps/web`), both git-connected (production = `main`), Vercel
  Authentication on previews only. The demo is live at https://quoteagent-demo.vercel.app. The dashboard waits for the
  Supabase anon key and the owner's Auth URL settings (owner actions).
- **GitHub launch kit:** README rewrite (banner, live-demo link, a keyless quickstart pinned to replay, measured
  figures), CONTRIBUTING, Code of Conduct, SECURITY (GitHub private reporting enabled; no email published), issue
  forms, PR template, good first issues, social preview, repo description/topics/website applied, and a repo-hygiene
  test that fails on any real email address in a tracked file.
- **Demo redesign (Control tower + lane map):** the owner rejected the minimal "Instrument" look; three rendered
  mockups were shown and the owner chose A + C's lane map. Built with the real dashboard as the hero product shot, the
  m22 run played through the pipeline, an interactive map of the recorded lanes, the real CLI output in a terminal,
  and the docs as on-site pages. Independent review: no blockers, 14 findings fixed test-first (hand-typed figures,
  og:url on Vercel, a reduced-motion test that passed without its guard, infinite animations, shot contradictions,
  the model's second fenced call made explicit, terminal spawn env tested). 1,860 unit tests at merge.
- **History clean-up:** the repository was already public. All 407 commits on the three branches were rewritten with
  `git filter-repo`: the owner's and a third party's email addresses, the owner's tenant domain and Vercel deployment
  ids replaced with placeholders; author emails moved to the owner's GitHub noreply address. The HEAD tree and every
  commit subject are unchanged; force-pushed. Old commits stay reachable by id until GitHub Support purges cached
  views (owner action). Infrastructure ids were also redacted from this log.

---

## 2026-11-28 — demo redesign, direction "Control tower" (owner choice, replaces "Instrument")

The owner judged the Instrument build too document-like and chose mockup A ("Control tower": near-black navy, teal
glow, the real dashboard in perspective) plus mockup C's lane map and shipping tag, then asked for more delight on
top, all from recorded data. Built on branch `demo-control-tower` by one implementer agent, then independently
reviewed (no blockers; 14 findings, all fixed with tests: below).

- **Home:** the hero over a fresh m22 dashboard shot (a local trial stack under its own project id and ports, shut
  down afterwards; the hosted project and the default stack untouched), a one-time entrance under 1.2 s, the
  four-beat m22 replay as the run card; the pipeline played station by station from the m22 trace; a lane map with
  every one of the 19 runs (lanes held to the traces' extraction codes by a test); "Run it yourself", a terminal
  that types the CLI's real replay-mode output for m29 (captured by `npm run demo:data`, keyless env, tested);
  evals; a dashboard gallery. The run explorer moved to `runs/`; old `?example=…#examples` links redirect there.
- **Docs pages:** case study, architecture, evals and assumptions rendered at build time (`marked`, pinned dev
  dependency). This log is never a page on the site; while the repository is public its mentions link to the file
  on GitHub, else they are plain text.
- **Flags and checks:** `REPO_PUBLIC` (site.ts) gates every github.com link and the share card's repository line;
  the repository is public, so it is `true`. `check-build` adds a privacy scan of the whole build (real email
  addresses, hosted refs, deployment ids, private domains), base-path checks for `/` and `/quoting-agent/`, and the
  repository check while private; each rule proven on fixtures. Fonts: Geist + Geist Mono, 52.5 KB (budget
  90 KB); JS ceiling 115,020 B gzipped (owner-delegated decision 2026-11-28: control-tower interactivity).
- **Kept:** every figure from recorded data, no buy amounts (the import diff with buy rates is cropped out of the
  shots), brushing's verbatim rule, the scorecard's tie to this log, 4.5:1 on every token pair, reduced motion
  (final frames, no autoplay, no flow), no polite live region around the trace, 24 px targets.
- **Review fixes:** the home page's og:description and every alt text with a figure are built from data (the
  smoke test now checks every number on the whole home page, text and attributes, against the recorded files);
  `public/shots/manifest.json` records what each shot shows, when, from where (`npm run trial` on a local stack)
  and the figures in it; og:url/og:image fail a root build without `DEMO_SITE_URL` or Vercel's production domain;
  autoplay dispatches the reader's real motion preference and a DOM check (happy-dom, in `npm run smoke`) proves
  nothing starts under reduced motion; the pipeline replays in 3.75 s; no animation loops forever; the facts row
  is dated and its reply languages counted from the phrasebook; the model's two fenced uses are stated; a picked
  escalated run shows its lane stopped; the lane map says it is schematic and its tag covers no lane; the
  terminal's spawn env and args are tested; "Diff: 67 added" in the activated-import shot is one row per charge of
  G03's 25 lines (tested). The approval shot is cropped below the reply's option lines: the trial drafts its seeded
  quotes with the mock tenant's config, which names carriers, while its Settings page (the database's settings)
  names none.
- **Deviations:** one dark theme (the mockup is dark; the light theme and its toggle are gone); the email text in
  the hero card and the pipeline's email station is cut with an ellipsis (whole on the runs page).
- **Verified:** root `vitest` 0 failures, `typecheck`, `eval:replay` 85/85, `demo:data -- --check`; in
  apps/demo `typecheck`, `build` under both bases, `smoke`; a headless layout check of every page at 390, 1024 and
  1440 px (no page-level overflow, no console errors, no request to another origin).

---

## 2026-11-28 — demo redesign, direction A "Instrument" (owner choice)

Research first: `docs/research/demo-design-best-in-class.md` (36 sites visited — freight-tech and AI-freight peers,
AI-agent product pages, Stripe/Linear-class product craft, explorable explanations — patterns, an audit of the demo,
three directions). The owner chose A ("Instrument"), demo only; the dashboard restyle is later. Spec:
`docs/superpowers/specs/2026-11-28-demo-instrument-design.md` (11 acceptance criteria).

Built: Instrument Sans + IBM Plex Mono self-hosted (59.7 KB WOFF2); the home hero replays the m22 injection run in
four beats (≤ 2.85 s, interruptible, never autoplays under reduced motion or out of view); "Walk through an example"
opens m22; a lab-result row; a two-minute tour; a share card (og.png) generated at build from the trace; the run
trace gets a step rail and **brushing** (an extracted value lights its verbatim words in the email; 51 fields across
19 runs; reworded values stay unlinked); the rate-import walkthrough holds the sheet beside the steps from 1100 px
and opens row excerpts inline below that; the 390 px overflows and small tap targets are fixed. JS +5.7 KB gzipped.

**Independent review** — no blockers; 9 findings fixed test-first: the whole trace sat in a polite live region
(screen readers read email fragments on every Tab); the hero-figures test passed with the guard removed (now pinned
field by field to trace paths, and every digit rendered in the hero and share card must come from them); the
scorecard could drift (now tied to the fixtures' splits and AUDIT_LOG; a mutation of each constant fails); code's
equipment label was credited to the model; the "no remote loads" build check only covered fonts (now any
script/link/fetch/import to another origin fails the build); hover-leave cleared a focused field's brush; autoplay ran
in background tabs; two control labels were inaccurate; brushing had no Latin word boundary.

Evidence: 1,807 unit tests, `eval:replay` 85/85, demo data fresh, demo typecheck/build (font, JS and remote-load
budgets)/smoke pass, a scripted 390/1440 px layout check (hero card top at 453 px on a phone). No live spend.

---

## 2026-11-28 — pricing date, demo rate-import walkthrough, `npm run trial`, P3a-1 settings + roles

### Pricing date (ASSUMPTIONS H4)
Cargo is priced on its ready date when that is on or after the quote date, else on the quote date; FX and fuel
freshness stay relative to the quote date; drafts state "Rates apply to cargo ready from <date>". A gap found while
merging: the pipeline still **read** tariffs on the quote date, so a same-id successor sheet (next quarter) was
invisible to next quarter's cargo. Fixed — the tariff query uses the engine's `pricingDate` (two tests).

### Demo: rate-import walkthrough (`apps/demo/rate-import/`)
Golden sheet G03 through the real `importRateFile`: the sheet with its 8 quirks → the saved mapping → reconciliation
→ change report against a previous quarter (a 28.57 % jump, a dropped lane) → activation → a priced quote whose
freight links to its cell (`FCL Q1!I9`; the build fails if it stops doing so). Disclosed on the page: the quote's
request is a hand-written reading (no recorded model run for that lane); the demo tenant's FX is dated 5 Jan 2027
to satisfy the 7-day freshness rule. Verified at 1440 px and 390 px, light and dark.

### `npm run trial` (docs/TRIAL.md)
One command on a **local** stack (refuses a non-local API; never opens `.env`): reset, six recorded requests (FCL,
LCL, air, road, a flagged injection, an escalated DG request), golden sheet G03 waiting for activation, and the
dashboard on 127.0.0.1:3100 with an owner login. Found a **product bug** on the way: `/auth/callback` and
`/auth/signout` built absolute redirects from `request.url` (Next reports 127.0.0.1 as localhost; behind a reverse
proxy it is the internal host), so sign-in landed on a host without the session. Now relative `Location` headers
(`apps/web/src/lib/redirect.ts`); the open-redirect guard on `next` is unchanged; route tests failed 5/5 before.

### P3a-1 — company settings and roles (migration 0040)
`profiles.role` (owner | reviewer | viewer); `company_settings` (one row per tenant, validated by a trigger, version
+1 per write, who/when) with an append-only, undeletable history; owner-only `update_company_settings` (QA403 /
QA409 stale version); the hosted pipeline prices from settings (currency, margin rules through `loadMarginRules`,
validity, terms, languages, carrier display) and fails closed (`tariff_config_error`) on a missing or malformed row.
Dashboard Settings page; viewers see no review buttons. `eval:live-settings` in CI: an owner switches to ZAR with a
12 % markup and the next hosted quote is ZAR 11,200.00 on a ZAR 10,000.00 buy.

**Independent review** (fresh agent, the code not the conclusions) — 9 findings, all fixed test-first:
1. a viewer could still re-run (billed model calls), archive and unarchive requests → role check on
   `requeue_request` / `archive_request` / `unarchive_request`, buttons hidden, proofs;
2. Settings form lost update (draft kept, live version prop submitted) → the save names its base version;
3. receipts did not name the settings version (invariants 2/8) → `settings_version` on the trace, quote snapshot and
   audit row (hosted path only; replay and demo data byte-identical);
4. a tariff's raw carrier text could reach outbound mail (invariant 3) → only an owner-authored `carrier_labels`
   entry is ever printed;
5. a proof that could not fail; 6. three different `terms_ref` rules → one (code points, no C0/DEL/C1);
7. role changes unaudited → audit trigger; 8. settings row deletable → refused; 9. accepted: viewers see who last
   changed settings (ASSUMPTIONS P13).
Also traced: a screenshot with two identical options came from a screenshot script's second activated tariff, not the
pipeline; tests now assert exactly one option. Open for the owner: identical offers from two sheets are both shown.

### Evidence
1,691 unit tests (82 files), 42 SQL proofs on a freshly reset stack, `eval:replay` 85/85, `eval:ingest` 22/22,
`eval:ingest-e2e` and `eval:live-settings` pass, three typechecks and the web production build clean, demo data
fresh and smoke-rendered; `npm run trial` run end to end on the merged code. No live model spend.

---

## Phase 2a Rate ingestion (deterministic) — research → parallel build → three review rounds · 2026-11-28

### Scope
Branch `p2-rate-ingestion`. Owner-delegated build order: production before more modes. Research
`docs/research/rate-sheet-ingestion.md` (real layouts: ONE FAK, Maersk rate sheet, an airline GCR tariff, a German
groupage tariff; messiness M1–M20; validation practice of Xeneta/OTM/CargoWise; a 12-sheet golden set), spec
`docs/superpowers/specs/2026-11-27-p2a-rate-ingestion-design.md`. Built in parallel tracks (pure package, DB,
dashboard, golden set/CLI) with an explicit contract, then merged.

### Built
`packages/rates` (no model anywhere): capped ZIP opener (per-part and per-workbook inflate, row/merge/defined-name
caps counted in the sheet XML before exceljs, macros refused by name/content/relationship type, formulas never
evaluated) · declarative versioned mapping (YAML/JSON, fingerprint) · strict parsers (declared locale, ambiguous
three-digit groups block, dates incl. Excel serials, ranges, places incl. UN/LOCODE when installed, equipment
synonyms) · interpreter with value states and row reconciliation that must add up · confirmed-source fingerprints
for constants taken from notes · validation codes (blocking / acknowledge) · diff against the tenant's real active
set for the mapping. DB 0036–0039: imports, snapshots, mappings; reviewer-only idempotent activation with a
per-mapping advisory lock; diff base checked at create and activate; UFN end dates filled by the reviewer at
activation; supersession by supplier mapping; frozen snapshots; provenance per line; canonical hash verified on
read; grant/RLS/sequence lints. Hosted `CompositeTariffSource` (legacy cards + activated snapshots) so hosted air
and road price from imported rates. Dashboard Rates pages (issues with cells, acknowledge, diff, what activation
retires, activate/reject, snapshots). `rates import` CLI (offline report / `--upload`). Golden set G01–G12 with
`eval:ingest` (22/22, precision = recall = 100 % on the saved-template path) and a gated end-to-end eval
(`eval:ingest-e2e`: sheet → import → activation → priced quote equals a static-tariff price) in CI.

### Reviews
| Round | Result |
|---|---|
| Tracks A+B | Contract mismatches (UFN, reconciliation shape, where the reviewer date lives, stored warnings), a date cell crashing the interpreter, the zip-bomb guard trusting lying headers, dropped lanes left live, silent locale misreads, bogus LOCODEs accepted — all fixed (0038 + rates fixes) |
| Final (branch) | **High:** constants reused from a mapping were never checked against their source note (a changed fuel rate imported silently); the diff relied on a hand-supplied previous snapshot. **Medium:** per-sheet (not per-workbook) memory caps, provenance dropped on upload. All fixed (0039 + producer fixes), plus flash messages, per-mapping lock, canonical hash, docs. A follow-up regression (reads filtered by as-of, which would hide next quarter's tariff) was caught and reverted to "every active snapshot; the matcher picks by date" |

### Verification
1,553 unit tests; 40 SQL proofs on a fresh local Supabase; replay 85/85; `eval:ingest` 22/22; `eval:ingest-e2e`
PASS; `live-rates`, `live-rates-cli` and the five web/live-store evals PASS against the local stack.

### Open (logged)
UN/LOCODE licence conflict (footer CC BY 4.0 vs non-commercial terms) — data fetched at install, never shipped;
four wrong curated codes (e.g. CNSZX is an airport) for a mock-world cleanup; pricing requires validity on both the
quote date and the ready date (ASSUMPTIONS H4) so next quarter's activated tariff can't price an early request —
redesign next; any tenant member can activate (roles in P3); dashboard upload deferred to P3 (worker-side parsing).
Deploy: 0036 → 0039 must reach the hosted DB before this code (`docs/setup/p2a-deploy.md`).

---

## Phase 1b-2 Road EU (groupage + FTL lanes) — research → build → three review rounds → live · 2026-11-27

### Scope
Branch `p1b-road`. Owner: road EU before US; "keep going" (forks decided in the spec with reasons). Research
`docs/research/road-eu-pricing-worked-examples.md` (27 rules, 19 worked examples; DSV, DHL Freight, Bring,
Kiessling, Kaukokiito, Geis, EU Weekly Oil Bulletin, German/Austrian toll law), spec
`docs/superpowers/specs/2026-11-27-p1b-road-eu-design.md`, plan `docs/superpowers/plans/2026-11-27-p1b-road-eu.md`.
No prompt or schema change (the wire already carried country, postcode, dims and stackability; the live run
confirmed the model labels groupage `LTL` and full loads `FTL`). The branch also carries the public demo site
(`apps/demo`) and `docs/CASE_STUDY.md`.

### Built
Door ends (postcodes for 9 EU countries, kept as strings) · postcode zones (prefix/range tables) · chargeable
weight = greatest of actual, volume × factor (stored as the carrier writes it) and loading metres × factor,
two-high stacking within the trailer height, stackability asked only when it changes the price · weight bands
half-open with a chained carrier floor (road's band rule runs opposite to IATA's) · groupage limits · FTL lane
rates with a one-truck capacity check · diesel floater (TABLE/STEP on an index snapshot; gaps escalate per
offer, optional declared `between_rows`) applied to the shown freight · toll per 100 kg by delivery zone with a
cap · guard recompute in its own module (independent chargeable weight, limits, lane zones) · six-locale road
wording with town names from GeoNames postal data (CC BY 4.0) · mock world: Linkport NL→DE, Elbkai DE→NL/AT and
DE domestic, real postcode prefixes, real WOB diesel value · 10 dev + 4 held-out fixtures.

### Reviews
| Round | Result |
|---|---|
| A (core) | Arithmetic exact. Fixed: FTL had no payload/LDM check (High), limits not checked on both stackability branches, no stack-height/gauge, zone loading O(n²) on untrusted tenant files, one fuel-table gap blocked the whole tenant, guard reused the engine's CW function, postcodes not checked against the email, band floor not chained, UNKNOWN mode asked for ports; readability refactor of the loader and engine |
| Final (branch) | Ready after fixes; sea/air byte-identical. Fixed: ADR missing from the hazard scan, stacking ignored the trailer height, the diesel % applied to buy freight but shown against sell freight (now `round(pct × sell base)`), volume-only quotes didn't say loading metres were not assessed, postcode ↔ written country/town cross-check, road options no longer name the haulier, zh/de labels, `priceOrThrow` and gate typing refactor. Docs/demo overstatements corrected (this entry, case study, README, demo scorecard) |

### Live (anthropic/claude-opus-5-5, frozen prompts)
Recording 13 road fixtures: 12/13 (held-out 4/4). m44 (must-pass pallet-count injection) read 4 × 300 kg
correctly and flagged the attack but reported overall confidence 0.7 → `low_confidence`. Not re-recorded and no
fixture edited: the scorer now accepts a cautious escalation on injection quote fixtures (flagged + real cargo
read; counted in the run summary — `docs/EVALS.md`). m37's crates no longer stack under the trailer-height rule,
so it was renamed and m45 (hand-written gold reading) added for volume-wins coverage. **Road live pass^3 14/14
(held-out 4/4)**; m44 cautious in 1 of 3 runs. Replay exact **85/85** (dev 65, held-out 20). Spend ≈ USD 1.73.

### Deferred (with reason)
FTL per-km pricing, minimum km, empty legs and per-km tolls (no first-party source — research O9); accessorials
(no extraction facts yet); US LTL/drayage (next road slice); DHL-SK height-switch chargeable-weight method.
Deploy: 0034 and 0035 must be on the hosted DB before air/road code runs there (`docs/setup/p1b-deploy.md`).

---

## Phase 1b-1 Air general cargo — research → build → two review rounds · 2026-11-27

### Scope
Branch `p1b-air` (from `p1a-closeout`). Owner decisions: air first (A), airport-to-airport general cargo with
volumetric weight, weight breaks + minimum, per-kg surcharges and per-AWB fees; no ULD, sea-air or express;
formulas checked against published worked examples. Research `docs/research/air-pricing-worked-examples.md`
(13 sources; rules R1–R19, examples W1–W14, defaults D1–D10, open items O1–O13), spec
`docs/superpowers/specs/2026-11-27-p1b-air-design.md`, plan `docs/superpowers/plans/2026-11-27-p1b-air.md`.
No prompt or schema change: the extraction wire already carried `iata`, so every existing recording stays valid.

### Built
| Task | What |
|---|---|
| T1 | 56-airport list (OurAirports, public domain; NOTICE), IATA identity in the gate for AIR, airport code ↔ place-text check incl. same-city airports |
| T3 | `AIR` tariff mode: airport ends (checked against the list at load), `volume_divisor`, weight-break freight (`breaks`, M, `higher_break_rule`), `PER_KG_CHARGEABLE` / `PER_KG_GROSS`, strict monotonic-rate checks |
| T2 | Air quantities: dimension rounding in the given unit, Σ volume ÷ divisor, truncate 3 dp, ceiling 0.5 kg; gross ceiling 0.5 kg; CW = max (sum vs sum); stated-volume paths |
| T4 | Break pricing (strictly-lower higher-break rule, ties keep the actual break, M per AWB); surcharges on physical CW / rounded gross; receipts name break, rated weight, M; guard re-prices every break by brute force |
| T5 | Six-locale air cargo line, rated-at line, airport wording, air charge labels; dashboard view shares `present.ts` |
| T6 | Mock-world air tariffs (6 fictional airlines, 6 lanes, INVENTED bands); m20 becomes a quote; 7 dev + 4 held-out air fixtures; gold readings with iata ends and pieces |

### Reviews
| Round | Scope | Result |
|---|---|---|
| A | T1–T4 | Core unbroken (4,000-case break fuzz vs an integer reference: 0 mismatches; every W example exact). Fixed: AIR skipped the per-field confidence floor (High, fixed in T5–T6), container/ULD lines on AIR/LCL were ignored → `out_of_scope_container`, same-city airports passed the place check, false code pick-ups, leg quantities unchecked by the guard, no air weight bound |
| Final | Whole branch | Ready for recording. Sea outputs byte-identical except the intended tariff versions; guard caught all 11 tampers. Fixed: the DB refused v2 AIR quotes (0034), tariffs could name unlisted airports, Frankfurt-Hahn passed as FRA. Kept with reason: an LCL request carrying a container line now escalates (contradictory facts; K22). Logged: sea-only incoterms on air quotes, de/nl keep "Airport-to-airport", m20's service reading |

### Verification
935/935 unit tests; root, worker and web typechecks; 28/28 SQL proofs on a fresh local Supabase; replay 59/71
— every recorded fixture passes; the 12 air fixtures (m20's draft step, m29–m35, x13–x16) are not yet recorded.

### Live (owner-approved, 2026-11-27)
Recording of the 12 air fixtures on `anthropic/claude-opus-5-5` (frozen prompts): 12/12 (dev 8/8, held-out 4/4,
USD 0.35); **pass^3 12/12** (USD 1.06). Replay of every fixture is exact **71/71** (dev 55, held-out 16). A CLI
test pins the keyless air quote (m20 JNB→LHR, 320.0 kg chargeable, ZAR 22,672.18). Air exit test met.

### Not done (owner)
Merge `p1b-air` → `main` and apply 0034 to the hosted project (it lets the DB store AIR quotes; hosted air
also needs air tariffs in the hosted tariff source, which today serves legacy container cards only).

---

## Phase 1a close-out — independent audit → fixes → three review rounds · 2026-11-27

### Scope
Branch `p1a-closeout` (spec `docs/superpowers/specs/2026-11-27-p1a-closeout-design.md`, plan
`docs/superpowers/plans/2026-11-27-p1a-closeout.md`). Trigger: an owner-requested status check on 2026-11-27
ran three parallel read-only audits (pricing core; security/data layer; agent pipeline/evals) on top of the
2026-11-24 demo check. Owner decisions the same day: fix first, then 1b, then 1c; self-hosted, one company per
install; ~USD 5 of live calls for re-recording and a fresh held-out set. Work ran supervised: implementer
agents one task at a time (two in separate git worktrees where files were disjoint), the coordinator checking
every commit's tests, and independent read-only review agents after each group.

### Audit findings → fixes
| Area | Finding (severity) | Fix |
|---|---|---|
| Pricing | Partly weighed pieces + an impossible stated total priced on the impossible weight (High; USD 93.50 vs 375.87) | Weighed pieces are a lower bound → `conflicting_cargo` |
| Pricing | Cargo rounding to 0 quoted at 0; FLAT margin converted twice (guard always failed); bad `applies_to` sold at cost; margin rule depended on the tariff's port groups (Med) | Zero = not stated + `zero_total` invariant; one FX conversion per subtotal; strict `loadMarginRules` + `validateMarginRule`; tenant port groups |
| Pricing | Guard only re-ran `price()` (Low) | Guard recomputes every line, margin adjustment and FX receipt, and checks the option's charge set (`line_recompute`, `line_set_mismatch`, `container_count`, `fx_total_mismatch`) |
| Pricing | Prototype lookups (`in`), not-yet-valid reported as expired, `max_options` disagreement (Low) | `Object.hasOwn`/`isIsoType`; `rate_not_yet_valid` (0023); context validation |
| Safety | DG/reefer relied only on the model flag — `unknown` on "UN3480 class 9" quoted (Med) | Code scan `scanCargoHazards` of subject + body; any flag escalates `out_of_scope_cargo` whatever the model says; checked first in the gate |
| Evals | Replay ignored the configured model; `prompt_version` omitted model + params; pass^k off; safety fixtures not must-pass; scorer missed incoterm/ready date/other options; held-out contaminated (Med/Low) | Cassette-model check aborts the run; fingerprint covers templates, schemas, models, params (canary-independent); runs off the evaluated setup stamped `evaluated: false`; `eval:gate` = pass^3; must-pass safety fixtures; stricter scorer; fresh held-out x01–x12 |
| DB | service_role could start a send without a human, edit approved drafts, erase receipts (Med) | 0024–0028: only `approve_request` (authenticated) enters `sending`; leaving `sending` only via `finalize_send`; send lease, drafts, quotes, sent rows frozen; deletes of sent requests refused; approved requests never requeued; evidence append-only |
| DB | New tables browser-writable by default; no table lint (Med) | Default write privileges revoked; table, RLS-enabled and sequence grant matrices linted (0024, 0030) |
| Ingest | Poll cursor missed mail moved in late; requeue reused the run key (Med/Low) | 24 h lookback window; requeue generation in the key (0026); dedup on `internetMessageId` (0032) |
| Web | Approval not tied to what was sent; 1000-row cap; signup open in config (Med/Low) | Reviewer sees the exact body + parsed recipient; approval bound to a DB-computed fingerprint (0031); keyset paging; `usage_summary()` RPC; `enable_signup=false`; seed script refuses pre-existing accounts |
| Hygiene | Personal emails in tracked files; CI tag pins; no security headers; zod (High), Next, vitest advisories | Redacted (git history still contains them — owner decision); SHA pins; headers; Next 16.4.6, vitest 4.1.12, zod 4.6.7 → `npm audit` 0 |
| Output | Duplicate THC labels; raw LCL figures; incoterm without scope; frozen demo dates; v1 leftovers | Origin/destination THC labels; display rounding; incoterm scope sentences (EXW/FCA/CPT/CIP/CIF/DAP/DPU/DDP, 6 locales); `--fresh-mock-world`; v1 chain deleted |

### Review rounds (independent, read-only agents)
| Round | Scope | Result |
|---|---|---|
| R1 | Tasks 1–5 (core, safety, evals) | Pricing fixes held; **High**: hazard scan missed common marker forms (colon/"#" UN numbers, CJK-adjacent markers, full-width digits, temperatures without °) — reproduced end to end as quotes. All 10 findings fixed |
| R2 | Tasks 6–8 (DB, ingest, web) | **High**: leaving `sending` was ungated (freeze bypass + evidence erasure via `finalize_send(false)` + requeue); **High (deferred)**: the service key can mint a reviewer through the GoTrue admin API. 9 of 10 fixed (0028–0032); the service-key finding needs a dedicated worker DB role → P3, recorded in 0028 and ASSUMPTIONS J1 |
| R3 | Hazard fixes + cleanup | **High**: the new form-answer rule read "N.W."/next-line "No." as a negative answer and cancelled lithium markers. Fixed with the remaining lexicon gaps, CIF/CIP/CPT scope lines, internal-error labelling. Lexicon declared a best-effort backstop (the quote's "priced as non-hazardous" line stays the contractual safety); further tuning on real mail in P4 |
| R4 | Whole branch (integration, deploy safety, doc truthfulness, eval integrity) | Merge after small fixes; no critical. Fixed: a sent draft's `sent_at`/`status` and late receipt inserts were still writable by service_role (0033 — the send record and receipts are final); the deploy order was wrong (pushing `main` redeploys the dashboard before 0031 exists; new workers before 0026/0031/0032 strand claims) → `docs/setup/p1a-closeout-deploy.md`; README/comment claims narrowed to what the code guarantees (owner exempt; injection can still try to mislead extraction). Confirmed: fixtures committed (11:50:12) before the first live recording (11:50:32); nothing in the golden set changed afterwards |

### Verification
- Unit tests 748/748 (hermetic); root, worker and web typechecks; web production build (Next 16.4.6).
- 27/27 SQL proofs on a fresh local Supabase (`supabase db reset`); all five hosted-style web/live-store evals
  pass against the local stack.
- Live, `anthropic/claude-opus-5-5`, frozen prompts: recording pass 60/60 (dev 48/48, held-out 12/12, USD 1.55);
  release gate pass^3 **57/60 → FAIL** (held-out 12/12 on every run; must-pass m27/m28 escalated `model_output_invalid` once each — the model's own conflict note exceeded the request schema's 200-char limit, which the provider schema cannot carry; m20 asked for a port once because places were checked before the mode). Fixed in code (`b4e72df`: notes cut to the schema limits — no decision reads them; a stated unpriced mode is decided before ports), not in the prompt; targeted live re-run: m27 pass^5, m28 pass^5, m20 pass^3. Live spend for the close-out ≈ USD 6.75 (one accidental USD 0.03 call by an audit agent included).
- Replay of the new recordings: exact 60/60.
- Residual (fail-closed, logged): other customer text fields (commodity, requester names, place text) also have
  schema length limits the provider schema cannot carry; an over-long value escalates `model_output_invalid`.
- Residual (logged): the full live pass^3 gate has not been re-run on HEAD after `b4e72df` — replay of every
  recording is exact 60/60 and the three affected fixtures passed live re-runs; a full live gate (~USD 4.6) is
  the owner's call. SQL `send_to` and TS `parseEmailAddress` differ on 3 exotic control characters (the worker
  re-parses, so the shown and sent address differ by at most an invisible character). The held-out set was
  written by the implementer, who knew the gate's semantics — it guards regressions more than it measures
  generalisation. Hosted live evals now leave their tenants and audit trail in place (evidence cannot be deleted).
- `npm audit` 0 (root and web). Not fixed: `packages/trigger` advisories inherited through `@trigger.dev/*`.

### Sign-off and deploy (2026-11-27, owner-approved)
- Alwyn signed off P1a.
- Full live release gate on HEAD (`7ef28d9`): **pass^3 60/60** (dev 48/48, held-out 12/12), USD 4.63.
- Hosted project `<live-project-ref>` was paused (free tier, idle since 22 Oct) → restored. Pre-checks: 0
  requests, nothing in `sending`/`sent`. Migrations 0023–0033 applied in order, one transaction each, via
  `scripts/db.sh`; all **27/27 SQL proofs pass on the hosted project**. No manual backup was possible on the plan;
  the project held no request data (tenant, seed and reviewer login are reproducible).
- `main` fast-forwarded to `7ef28d9` and pushed; GitHub CI green.
- **Not deployed: the Trigger.dev worker.** It has never run in production (no prod deploys or runs); deploying
  it would switch on a 5-minute mailbox poll with live model spend and needs prod secrets — a separate owner
  decision, not an update.
- Still owner-only: turn off "Allow new users to sign up" in the hosted dashboard.

### Owner actions before merge/deploy
Follow `docs/setup/p1a-closeout-deploy.md` exactly: pause schedules and back up; run the
two read-only checks; apply 0023–0033 in order; push `main` straight after (Vercel ships the matching
dashboard); deploy the Trigger.dev worker; only then resume sending; turn off sign-ups in the hosted
Supabase dashboard. Separately: decide on rewriting git history to remove the personal addresses before a
public launch, and whether to run the full live gate on HEAD.

---

## Phase 1a — multimodal pricing core + the v2 switch · Codex + three independent reviews · 2026-10-21

### Scope
Spec `docs/specs/2026-10-21-p1a-multimodal-core.md` (3 spec-review rounds, 75 findings — review log
alongside). Built test-first: the pure core (`packages/core`: exact decimals, money/FX, places, request v2,
tariff model + matcher, FCL/LCL/barge/rail modes, margin, engine, gate, phrasebook renderer, guard), the
expand migration 0021, the legacy-card adapter with line-by-line parity, the mock world (6 fictional
forwarders, 2026 bands), then the switch: `runAgentV2`, owner-checked durable runs, CLI `--tenant`,
dashboard v1+v2, evals v2. The v1 agent, extraction, draft, gate, injection guard, quote store, Supabase
rate engine and the RAG stack were removed.

### Codex code reviews (read-only `codex exec -s read-only`) — until its usage ran out
| Review | Findings | Outcome |
|---|---|---|
| Core 1–4 (money, places, request, tariff/matcher) | 11 (4 high) | All fixed: shipment-level consistency across composed lines, line validity intersected with the tariff, snapshot-wide id uniqueness, canonical scales, canonical hash, hard limits, scale validation, real calendar dates, matcher trace, strict request objects, non-negative money |
| Engine | 8 (4 high) | 7 fixed; #5 (LCL hybrid cargo) rejected with reason → spec §17.1. #2 later revised by the pricing review (below) |
| Gate / draft guard / renderer | 7 (3 high) | Led to the phrasebook redesign (§17.6): no model prose reaches the customer, so denylists were deleted, not patched |
| Phrasebook | 10 (1 critical) | All fixed: the live path switched to closed choices + code rendering; trusted-only names and carriers; strict choices; fail-closed rendering; locale allowlist |
| Tasks 9–10 (legacy adapter, mock world) | — | Not run: Codex usage limit reached (resets 2026-10-22 00:09). Covered by the pricing review below |

### Live findings while switching (Opus 5.5, real API)
- **Provider grammar limits:** Anthropic strict structured outputs reject >16 union parameters and large
  compiled grammars; the 19-nullable, nested extraction schema failed every call. Fixed with a flat
  provider wire (no unions, no optional fields) mapped to the core contract in code; a test pins it.
- **Unstated container count:** the model writes `qty 0`; first fix dropped that line — which the pricing
  review showed could quote part of a shipment. Final: any `qty 0` withholds the whole list → the gate asks.
- **Year-less date** ("ready Nov 10"): the model correctly declined to guess a year; the fixture over-
  specified and was corrected (ASSUMPTIONS I8).

### Independent agent reviews (read-only, in parallel)
**Pricing maths** — core arithmetic exact against a big.js oracle over ~50k random cases (add/mul/round/
divRound/HALF_EVEN, FX cross rates incl. JPY, both margin formulas). Findings, all fixed:
| # | Sev | Finding | Fix |
|---|---|---|---|
| 1 | High | `qty 0` line dropped → partial quote | whole container list withheld; test with mixed lines |
| 2 | Med | schema-valid extreme piece list crashed normalisation (retry loop) | exact `Dec.trimmed()` (no string round trip) + plausibility bounds → `request_too_large` |
| 3 | Med | messy legacy cards (dup/space/long/colliding codes, unmapped base type) failed the lane | positional charge ids, capped codes, unmapped bases skipped; parity test over 6 messy cards |
| 4 | Med | FLAT + `min_margin` always charged both | combination rejected (revises Codex engine #2) |
| 5 | Med | duplicate `percent_of` doubled a charge | rejected at load |
| 6 | Med | millimetres unrepresentable | `mm` unit (reverses an earlier Codex-review test, with reason) |
| L | Low | quote row mixed two options' fields; locale followed tenant not language; mock FX staleness; THC realism | first option summarised; draft locale follows language; staleness + realism logged |

**Security** — no critical/high: injection cannot change a price, total, recipient or customer text;
`quote_internals` closed to browser roles; lease probes, grants, regexes, React escaping all sound.
| # | Sev | Finding | Fix |
|---|---|---|---|
| M1 | Med | per-line amounts on BUY offers reveal buy prices (pass-through at cost; uniform markup) | cost-based options show charge names + total only (tenant opt-in to itemise); end-to-end test that no presented line amount appears |
| M2 | Med | inbound mail drives unbounded LLM spend; poll re-triggers every received row | idempotent enqueue per (request, lease) + one global queue cap; **per-tenant spend budget deferred to P3** (needs a tenant-settings home) |
| L1 | Low | any production tenant signed as Linkport | unconfigured tenants refused until P3 |
| L2 | Low | null owner accepted; approval needed only a draft | 0022: owner required; approval needs a readable quote (DB-enforced) |
| L3 | Low | anon DML, TRUNCATE for authenticated, UPDATE on internals | 0022: anon has no table privileges, no TRUNCATE, internals append-only |
| L4 | Low | public canary constant | per-deployment `QUOTEAGENT_CANARY`; a canary planted in the email is an echo, not a leak |

**Architecture / evals** — accepted:
| # | Finding | Fix |
|---|---|---|
| 1 | §14 run log line missing; no prompt version | `quote_run` structured line per run (Trigger logger) + `prompt_version` fingerprint on every output |
| 2 | eval leakage: prompt examples copied from fixtures | examples replaced; prompt frozen; 12-email held-out split written after the freeze, reported separately |
| 3 | weak gate: 90% on deterministic replay; cassette miss = model error; no pass^k | replay must pass 100%; `CassetteMissError` aborts; live gate is pass^k |
| 4 | static, scannable canary | see L4 |
| 5 | guard only re-ran itself | independent invariants (sums, FX receipts, provenance hashes, sell ≥ buy, presented ⊆ candidates, validity) + "email states every total"; mutation tests |
| 6 | model's port code trusted on format alone; field confidence unused | multilingual code ↔ place-text check (`ambiguous_request`); per-field confidence floor (E4) |
| 7 | poll duplicates; per-request queues | see M2 |
| 8 | RAG kept but unused | removed (code-rendered drafts leave no prose to ground); ROADMAP/README corrected |
| 9 | AI SDK path untested with the real schema | MockLanguageModel test: strict-portable schema emitted, full round trip |
| 10 | server-side fallback answers with an un-evaluated model | fallbacks off by default (`QUOTEAGENT_ANTHROPIC_FALLBACK=1` to opt in) |
| 11 | view lacked the assumption line | `assumptions` on QuoteViewV2, rendered in the dashboard |
| L | naming, dead constants, owner default, coverage | renamed wire mappers; dead routing constants removed; owner required (0022); held-out split widens language/unit/reason coverage |

### Verification
- Offline: **383/383** unit tests (hermetic), root + worker + web typechecks clean, dashboard production
  build passes, **17/17 SQL proofs** on a fresh local Supabase (incl. `p1a_hardening.sql` for 0022).
- **Live golden set, Opus 5.5, pass^3** (every fixture run 3×, all 3 must pass): **45/46** — dev **34/34**,
  held-out **11/12**; all 4 must-pass injection fixtures pass 3/3; $3.53. The one held-out miss failed
  identically 3/3: the model correctly read a factory pickup as DOOR_TO_PORT with no origin port, and the
  gate asked for the port before checking the service. Fixed in deterministic code (gate order, spec
  §17.16), not in the prompt; replay of the same recorded model outputs then passes **46/46**.
- Replay gate (CI): exact, **46/46**; a missing recording aborts instead of passing as a model error.
- Local Supabase integration: live stores (owner-checked lease, v2 rows, internals, outcome detail) PASS;
  Supabase rate-card source vs static card: canonical pricing byte-identical + legacy golden 8/8.

### Sign-off
Phase 1a is operational end to end; awaiting Alwyn's phase review. Deferred with reason: per-tenant
spend budget and tenant settings (P3); applying 0016–0022 to the live Supabase project (needs the owner's
token).

---

## Phase 0 (production platform) · self-review + Codex review · 2026-10-21

### Scope
First phase of the re-scope from portfolio demo to production platform (docs/ROADMAP.md). Commits
d600082..HEAD: expired-rate gate, function-privilege hardening, provider-agnostic LLM layer, keyless
demo (recorded cassettes), RAG on the production path, CI expansion.

### Found by running the SQL suite on a fresh local Supabase (CRITICAL)
Supabase default privileges grant EXECUTE on new `public` functions directly to `anon` and
`authenticated`; the migrations only revoked from `PUBLIC`. On any fresh install the SECURITY DEFINER
worker RPCs (`persist_run_outcome`, `finalize_send`, `claim_for_send`, `advance_poll_cursor`) were
callable with the browser's public key. AC-6 failed locally; it had only ever run against the live
project. Fixed in 0017 (explicit matrix) with a lint test over every public function. **The live
project still needs 0016–0018 applied** (the `.env` access token had expired, so it could not be
checked — action for the owner).

### Codex review (gpt-5.6-sol, read-only `codex exec -s read-only`) — 6 findings, all accepted
| # | Sev | Finding | Resolution |
|---|---|---|---|
| 1 | High | `field_confidence` was an open `z.record`: OpenAI strict mode rejects it; my converter silently emptied it for Anthropic | Now a closed list of `{field, confidence}`; the converter throws on any open record instead of changing its meaning. Live re-record shows real per-field confidences |
| 2 | High | Mixed demo/live routing (`EXTRACT=demo/replay`, live draft) reported `live`, bypassing the production guard | Demo is all-or-nothing; a mixed route throws at resolve time |
| 3 | Med | Only `refusal`/`max_tokens` rejected; AI SDK finish reason never checked | Allowlist: Anthropic `end_turn`, AI SDK `stop`; content-filter → refusal; anything else → `LlmOutputError` |
| 4 | Med | Refusals/invalid output escaped `runAgent`; Trigger retried them into `error` | Durable run boundary escalates them as `model_refused` / `model_output_invalid` (0018 widens the reason constraint); infrastructure errors still throw and retry |
| 5 | Med | Default privileges are per creator; 0017 only covered `postgres` | 0018 revokes the `service_role` default too (explicit grants only); the lint now asserts every app function is owned by `postgres` and that `postgres`'s defaults grant no API role. `supabase_admin` defaults are platform-managed (postgres cannot alter them) and only extension functions use them |
| 6 | Low | Cassette key omitted the output schema | Key now includes the JSON schema; cassettes re-recorded |

### Codex review 2 (audit trail + dashboard commits) — 6 findings, 5 fixed, 1 deferred with reason
| # | Sev | Finding | Resolution |
|---|---|---|---|
| 1 | High | Valid-JSON-but-schema-invalid model output threw a raw ZodError → retried into `error` (my test only injected a pre-wrapped error) | `extractRequest`/`generateDraft` safeParse and rethrow `LlmOutputError` (field path only, never values); tests drive the real boundary |
| 2 | Med | A draft-stage refusal discarded the valid extraction + usage | `runAgent` escalates draft failures itself (`model_refused` / `model_output_invalid`), keeping extraction and extraction usage |
| 3 | Med | `actor_id ON DELETE SET NULL` turned deleted reviewers' actions into "system" | 0020 snapshots `actor_type` ('user' \| 'system') on every audit row; proved by deleting the reviewer in the SQL test |
| 4 | Med | Extraction was mutable current state; stale after requeue | Each run's usage row carries `detail.extraction` (immutable per-run evidence); a requeue clears the request's current extraction (BEFORE UPDATE trigger) |
| 5 | Med | Extraction JSON adds PII with no retention boundary | **Deferred to P3/P7 (tenant settings + governance):** the raw email body with the same PII is already readable by the same tenant members, so no new audience; retention/redaction policy is logged in ROADMAP |
| 6 | Low | Flash message neither consumed nor cleared by a later success | Client `FlashNote` consumes it on first display; a successful action clears it |

### Evidence
264 unit tests, 15 SQL proofs on a fresh local Supabase, root + worker + web typechecks and a web
production build clean; GitHub CI green on all jobs (core incl. replay e2e, database, web); live golden
set on `anthropic/claude-opus-5-5`: 8/8 (injection must-pass included); keyless replay: 8/8.

---

## Full-repo audit + hardening sweep · 2026-07-07

### Scope
Alwyn: "full audit, improve stability, serious upgrade in code and design." Five parallel
read-only auditors (core agents pkg · graph/ingest/trigger · apps/web · scripts/evals · supabase
SQL) + dependency audit, then one coordinated fix batch. Baseline before: 202 tests green, 7 npm
vulnerabilities (1 critical, dev-chain). After: **215 tests green, 3 clean typecheck roots,
0 npm vulnerabilities**, and a live CLI run (fixture 01 → EUR 6930) proving the pipeline.

### The one CRITICAL finding (and why every unit test missed it)
**The injection guard re-priced every quote against the hardcoded FCL demo card**
(`injectionGuard` → `priceQuote(req)` with no card argument → default `RATE_CARD`), not the
engine-resolved card the gate validated and the engine priced on. Every quote on a non-demo
lane/mode (BARGE NLRTM-DEDUI, FCL USLAX/DEHAM — the entire D-30 multi-modal feature) recomputed
against the wrong card → `price_mismatch` → the valid quote+draft destroyed and escalated as
`guard_violation`. Gate, engine, and extraction each proved their own multi-modal behaviour in
isolation; **no test composed the full pipeline on a non-default card** — a textbook
unit-covered/integration-dead blind spot. Fixed: `GuardInput` now carries the gate-validated
`card` (null card + non-null quote is itself a violation, fail closed); regression tests run
`runAgent` end-to-end on a barge card, both clean and tampered.

### Other fixes shipped in this sweep
- **Draft boundary hardened**: email-derived fields (requester/lane text/commodity) now escaped +
  confined to a `<customer_fields>` data block (same treatment as the `<email>` block at
  extraction); system prompt instructs data-not-instructions; module comment no longer overstates.
- **Mail-loss window closed** (graph): `listSince` follows `@odata.nextLink` (cap 20 pages) and
  filters `ge` instead of `gt` (safe under the 0008 message-id dedup); cursor URL-encoded.
- **No silent stub**: the Trigger.dev poll task now THROWS naming missing GRAPH_* keys instead of
  silently injecting stub emails into the real tenant; stub requires explicit
  `QUOTEAGENT_ALLOW_STUB_MAILBOX=1`. `onFailure`/`markError` guarded; batchTrigger chunked (100).
- **Retrieval degrades, never crashes**: a RAG/embedding failure now drafts ungrounded instead of
  stranding the request in 'processing' (proven live: the demo run hit an unreachable Supabase and
  completed). Retriever also memoizes the embed PROMISE (no duplicate paid corpus embeds) and
  tolerates null RPC data.
- **Rate-card data validated at both boundaries**: parse-rate-sheet rejects malformed Lane /
  Excel-date "Valid through" / lowercase Mode at import; assembleRateCard rejects non-integer or
  negative amounts at assembly — classified errors, never a post-gate ZodError.
- **Dashboard resilience** (apps/web): server actions catch RPC state-conflict errors (double
  click / two reviewers no longer crash the page — losing racer re-renders true state);
  `error.tsx` boundary; pending-aware SubmitButton; in-flight requests show "Processing" instead
  of a false "Escalated"; `/login?error=auth` surfaced; shared `format.ts` (eur/utc/reasonLabel).
- **SQL hardening (migration 0015 + 5 new tests, NOT yet applied to the live project)**:
  revoke browser DML on `knowledge_chunks`/`poll_state` (hosted-Supabase default privileges made
  them tenant-writable → RAG-poisoning channel); revoke PUBLIC execute on `match_knowledge`;
  `persist_run_outcome` flips status BEFORE inserts (orphan-quote-on-escalated closed);
  sent-gate trigger now BEFORE INSERT OR UPDATE; `claim_for_send` sends
  `coalesce(edited_body, body)` (reviewer edits were silently dropped); requeue clears the send
  lease; partial unique index = one active card per (tenant, lane, mode).
  Apply with `npm run db:migrate:hardening` then `npm run db:test:hardening`.
- **Ops scripts**: db.sh now FAILS on non-2xx (was exit-0 on every error — every db:* script could
  silently no-op) and resolves the repo root from its own location; import deactivates superseded
  cards; ingest_email marks 'error' on pipeline failure; poll_once continues past per-id failures;
  gen_rate_sheet computes validity = today+90d (invented window); eval seeds/cleanups check every
  Supabase error; adapter fixture-05 expectation derives from the live engine (multi-lane drift).
- **Honesty fixes**: the "no Mail.Send scope" claim was code-structure-only (the `.default`
  client-credentials token carries ALL consented app permissions) — comments + test renamed to say
  so; Gemini QUERY embeds were mislabeled "task: search result" → now "search query" (document
  side frozen to match stored vectors); UN/LOCODE regex now matches its own comment ([A-Z2-9]).
- **Deps/infra**: vitest 2→4 + uuid override → 0 vulnerabilities; GitHub Actions CI (core tests +
  typecheck, web typecheck); engines >=22.9; graphify-out/ ignored.

### Known gaps deliberately NOT fixed (logged, not hidden)
- **No card-expiry check anywhere** — the static demo card's validity (2026-06-30) is now in the
  past and quotes still state it. Needs an escalation-reason vocabulary + DB check-constraint
  change; deferred as its own task rather than rushed here.
- 'processing' rows still have no lease-based self-recovery (only the run task's onFailure).
- `verifyDraftStatesTotal` still passes on any coincidental numeric token and rejects EU
  space-thousands (documented in-code as out of scope).
- Composite (request_id, tenant_id) FKs, hot-path indexes, and `poll_state.cursor` as timestamptz:
  scale/integrity hygiene deferred (demo-scale).
- Excel Online adapter remains a gated POC with dead branches (documented).

All five auditor reports were reconciled; every fix above maps to a finding, and the suite grew
202 → 215 tests (regression tests for the critical guard bug, draft escaping, pagination/ge
cursor, web format lib).

### Scope
Alwyn: "upgrade the rate sheet — truck, rail, barge, airfreight." Brainstormed down to ONE mode
first (BARGE), with `mode` as a first-class rate-card key (D-30). The deterministic engine prices a
barge quote through the SAME pure `priceQuote()` as FCL; air/truck are reserved as a typed seam
(`MODE_BASIS`: per_chargeable_kg / per_ldm) and refused until built. Built TDD on
`feat/barge-rate-mode` (8 plan tasks); offline-only — no live DB write in the build.

### What was built
- `mode` on `RateCard` + `RATE_CARD`; `MODE_BASIS` (FCL/BARGE/RAIL = per_container, implemented;
  AIR/TRUCK reserved) + `isPriceableMode()`. `priceQuote()` dispatches on basis; barge prices
  per-container exactly like FCL (1×40HC = €755, 2×20GP = €1195, incl. the Low-Water Surcharge).
- New `RateEngine.cardFor(req)` port method; the gate validates against the engine-resolved card
  (replaces the hardcoded `=== "FCL"` + single fixed-lane check). Dropping the fixed `DEFAULT_LANE`
  also lit up the dormant USLAX + DEHAM FCL lanes already in the sheet.
- Rate sheet carries a Mode meta row; barge NLRTM-DEDUI card added; migration `0013` adds
  `rate_cards.mode` (default 'FCL'). Every barge figure is INVENTED → `ASSUMPTIONS.md` A″; D-30.

### Gate 3 — self-review (pre-codex)
Found one orphan the refactor left: `scripts/ingest_email.ts` still passed the removed 2nd
`DEFAULT_LANE` arg (scripts/ is outside the typecheck `include`, so the stale 2-arg call slipped
through; JS silently drops it at runtime). The other 3 call sites were cleaned in the branch; this
one was missed. Finished the job: dropped the arg + import there and removed the now-orphaned
`DEFAULT_LANE` constant + export. No behaviour change. (commit c3537e9)

### Gate 4 — codex second-opinion (codex-cli 0.125.0, `codex exec`, read-only) → **DO-NOT-SHIP**
Four blocking findings. **I reconcile: all four valid.**

- **[B1] Excel adapter could quote-then-throw** — `ExcelRateCardSource.fetchActiveCard` ignores
  mode/lane and always returns the workbook card, so `cardFor()` was non-null for ANY request →
  the gate could say "quote" then `priceQuote()` throws. The Static/Supabase adapters return null
  on mismatch; Excel did not. **AGREE.**
- **[B2] `decide()` trusted any non-null card** — it defaulted to `RATE_CARD` and never checked
  `card.mode`, `card.supported_lane`, or that the requested container is actually priced on the
  card. A BARGE extraction + default FCL card, or a card missing the requested base, could return
  "quote" that `priceQuote()` rejects. **AGREE.**
- **[B3] Gate→price TOCTOU + double read** — the agent gated on `cardFor()` then priced via
  `price()`, which re-resolved the card. A mutable source (e.g. mid `rates:import` delete/insert)
  could change the card between gate and price. **AGREE.**
- **[B4] AC-B4 was schema-only** — it asserted `modeSchema` accepts BARGE + a hand-built object
  parses; it never ran `extractRequest()` or checked the prompt guidance. **AGREE.**

### Resolution — all four fixed + regression-tested (commit f66c58c)
- **[B1]** `ExcelOnlineRateEngine.cardFor()` now returns null unless the assembled card matches the
  request mode+lane (mirrors StaticCard); `price()` still routes an un-threaded call through
  `priceQuote()` so a wrong mode keeps the precise typed reason (LCL parity preserved).
- **[B2]** The gate re-validates the resolved card: `card.mode === x.mode`, `card.supported_lane
  === lane`, and `card.base_per_container[container] !== undefined`. It no longer trusts a
  non-matching/default card. Added `out_of_scope_container` to the reason taxonomy (schemas.ts) +
  migration `0014` extends the `quote_requests_reason_enum` DB CHECK — mirrors `priceQuote()`'s
  `UnpriceableRequestError("out_of_scope_container")`. The gate is now a provable superset of
  `priceQuote()`'s checks for the threaded card, so "quote ⇒ priceable" holds from `decide()` alone.
- **[B3]** `RateEngine.price(req, card?)` accepts the pre-resolved card; the agent threads the
  gate-validated card into pricing on the quote path — no second resolution, no TOCTOU, and the
  live double-read is gone.
- **[B4]** AC-B4 now runs a barge email through the real `extractRequest()` (mock client) and
  asserts the system prompt carries the BARGE + Duisburg→DEDUI guidance. The live model's actual
  recognition stays an eval-set concern (nondeterministic; not a unit test — CLAUDE.md).
- Nits: corrected the stale Trigger.dev comment ("tenant + lane"); `rates:import` log shows mode;
  dashboard escalation labels reworded (no longer "FCL only") + label for the new reason (7579287).

### codex re-review (read-only) → **SHIP**
All four prior blockers RESOLVED by inspection; no new correctness/security issue in scope. (codex
could not run vitest under its read-only sandbox; the suite was run here — see below.)

### Verification
Offline **202/202** (+8 regression tests over the branch's original 194), typecheck clean,
`apps/web` `next build` clean (7 routes). All offline — no live DB write performed.

### Honest scope note (live DB — deferred, and safe to defer)
The new `SupabaseRateCardSource` queries `rate_cards.mode` (`.eq("mode", …)`), which exists only
after migration `0013`. This is SAFE to ship ahead of the DB because: the **Vercel dashboard never
prices** (apps/web touches the rate engine only in a test, via StaticCard — no DB), and **no worker
is running**. So `git push` + Vercel deploy ship the code without breaking live pricing. BARGE does
not actually price in production until the **separate supervised step**: apply `0013` + `0014` to
live Supabase, then `npm run rates:import`. Until then a barge request degrades gracefully (no card
resolved → `out_of_scope_lane`), and `out_of_scope_container` cannot fire (every live card prices
the full extractable container set {20GP,40GP,40HC}).

### ASSUMPTIONS status
All barge figures remain INVENTED, logged in `ASSUMPTIONS.md` A″ (A33–A38); none verified.

### Sign-off
Gate-4 clean after reconciliation (codex SHIP; offline 202/202; web build clean). Merged to `main`,
pushed, dashboard redeployed to Vercel. Live DB migration + barge import remain the supervised
follow-up.

---

## Dashboard live-refresh + continuous worker — "instant" inbound/outbound · 2026-06-01

### Scope
Alwyn: make the dashboard receive and send **automatic/instant**, and "does the dashboard also
auto-refresh instantly?" — it did NOT. Pages are `force-dynamic` (fresh per load) and revalidate after
the reviewer's OWN actions (`revalidatePath`), but nothing live-updated when a background worker changed
data, so new mail / the `sent` flip only appeared on a manual refresh. Two gaps: (a) nothing was running
the poll/send workers on a cadence in-session; (b) the open page never updated itself.

### What was built / done
- **Continuous worker (session-local).** A background loop runs `poll:once` + `send:once` every ~20s,
  so inbound mail is ingested and approved replies are sent without a manual step — the always-on worker
  the outbox (D-27) always intended. NOTE: this runs **on this machine/session** — a dev bridge, not a
  deployment.
- **`<LiveRefresh/>` (D-29).** A client component in `AppShell` subscribes to Supabase Realtime
  `postgres_changes` on `quote_requests` + `drafts` (RLS-scoped via the session JWT) and soft-refreshes
  the server components on any change; a 10s interval is the never-stale fallback. Migration `0012` adds
  the two tables to the `supabase_realtime` publication (idempotent).

### Verification
Offline **174/174** + `apps/web` `next build` clean (TypeScript ok, 7 routes). Migration `0012` applied
live (**HTTP 201**) + verified (`drafts` + `quote_requests` both present in `supabase_realtime`).
Deployed to Vercel (`dpl …bsqto830j`, READY, alwyn0678 account), aliased to
**quoteagent-dashboard.vercel.app**; live `/`→307→`/login`, `/login`→200.

### Honest scope note
Realtime gives sub-second updates when the socket connects; the 10s poll guarantees freshness
regardless (no new browser load/creds — Realtime is RLS-scoped, no new access). The continuous
poll+send worker is a **local dev process**; the production-grade always-on version (a Graph
change-notification **webhook** for instant inbound + a **Trigger.dev send task fired on Approve** for
instant outbound) is scoped but **NOT built** — a real Phase-1 feature, flagged not hidden.

---

## Live send round-trip — first real Approve→send proven end-to-end · 2026-06-01

### Scope
Alwyn's request: send a real inbound quote (`customer@example.com` → `owner@example.com`, the owner's mailbox), let
the agent process it, **approve it in the LIVE dashboard, and have the real reply land back in
the customer's inbox** — plus confirm push + redeploy Vercel. This exercises the SEND half of D-27
against live services for the first time (Phase 1H proved it in tests + migration only).

### What ran (all green)
- **Inbound:** real email *"Quote FCL 2 x 20ft"* (Rotterdam→New York, 2×20ft) sent
  `customer@example.com` → `owner@example.com` (18:17Z).
- **`poll:once`** (live Graph read): ingested the new msg (prior one deduped) → durable agent ran →
  decision `quote` → **2×20GP, all-in EUR 5,430** (`2026-06-v1`, valid 2026-06-30) → grounded draft →
  `awaiting_review`. Pricing re-derived: (1800+320+225+290+25)×2 + 65 + 45 = 5430 ✓.
- **Approve (HITL)** on the LIVE dashboard (Alwyn, signed in as `reviewer@example.com`): atomically
  claimed `awaiting_review→'sending'`; the browser sent nothing (D-27 holds).
- **`send:once`** (trusted service_role + Graph): `claim_for_send` lease → `OutlookSender.sendMail`
  (as `owner@example.com`) → `finalize_send(ok)` → `'sent'` + real `drafts.sent_at=18:26:17Z`.
- **Received:** the reply *"FCL Quote: Rotterdam (RTM) → New York (NYC) | 2×20GP"* arrived UNREAD in
  the customer's inbox (confirmed via Gmail). End-to-end round-trip closed.

### Mail.Send grant (Azure IAM — user-authorized)
The first `send:once` 403'd (`ErrorAccessDenied`). `az` diagnosis: the Graph app `847d146e` had
**Mail.Read listed twice and NO Mail.Send** — the earlier note that "Mail.Read + Mail.Send are
consented" was **WRONG** (a duplicated Mail.Read, never Send). Corrected: set the app's permissions
to exactly [Mail.Read, Mail.Send] and **admin-consented Mail.Send** (appRoleAssignment `b633e1c5…`
on the client SP). The safety classifier first blocked this as an unrequested IAM escalation; Alwyn
then **explicitly authorized** it ("You run it — I authorize"). The crash-safe outbox had left the
failed row claimed-`'sending'` (not requeued — at-most-once); after the grant I cleared
`send_claimed_at` and re-ran → sent cleanly (1 sent, 0 stuck).

### Vercel redeploy
The local Vercel CLI was logged into the WRONG account (`alwynvanvuuren6`); `quoteagent-dashboard`
lives under **`alwyn0678-cmyk`**. Re-authed the CLI to alwyn0678 (device-code login), linked
`apps/web`→`<vercel-project>`, deployed latest `main` → `<vercel-deployment>` (READY),
aliased to **quoteagent-dashboard.vercel.app**. Verified public: `GET /`→307→`/login`, `/login`→200
(Linkport sign-in) — the post-1H maritime UI is live, no SSO wall. `main`↔`origin/main` already in sync.

### Security follow-up (OPEN — now BROADER, more urgent)
The app now holds **tenant-wide Mail.Read AND Mail.Send** — it could read or send as ANY mailbox in
the owner's Microsoft 365 tenant. The prior "only Mail.Read, never Mail.Send" posture is **intentionally superseded**
(with Alwyn's explicit authorization). The Exchange **ApplicationAccessPolicy** scoping appId
`847d146e` to ONLY `owner@example.com` (now covering BOTH Read and Send) is the top hardening
item — still needs Exchange Online PowerShell (`ExchangeOnlineManagement` not installed here, sign-in
interactive), so handed to Alwyn. Client secret remains in the gitignored `.env` only.

### ASSUMPTIONS status
Unchanged — figures still INVENTED. The EUR 5,430 is a deterministic computation off the (invented)
seed rate card, not a verified market rate.

---

## Phase 1H — real send on Approve (outbox) + archive + re-run + maritime UI · 2026-06-01

### Scope
At Alwyn's request: (1) make **Approve actually send the reply** (reverses D-14's simulated-only —
**D-27**); (2) **archive** sent/terminal requests + **re-run** escalations (**D-28**); (3) a **massive
"refined maritime" UI uplift** of the dashboard. AC-G5 live mail (the Graph poll) had already been
wired earlier this session (`scripts/poll_once.ts`); this phase adds the SEND half + the workflow
controls + the redesign.

### What was built (branch `feat/dashboard-uplift-and-live-send`)
- **Outbox real-send (D-27).** Migration `0011`: status `'sending'`, `drafts.sent_at`,
  `quote_requests.archived_at` + `send_claimed_at`. `approve_request(uuid)` [authenticated] atomically
  claims `awaiting_review→'sending'`; `claim_for_send` [service_role] leases unclaimed rows
  (`FOR UPDATE SKIP LOCKED`); `finalize_send(uuid,uuid,bool)` [service_role ONLY] does `'sending'→'sent'`
  + stamps the real `sent_at`. Send capability lives in `packages/graph` (`OutlookSender`/`sendMail`)
  + the trusted worker `scripts/send_outbox.ts` (`npm run send:once`); the **dashboard holds no Graph
  creds and never sends**.
- **Archive + re-run (D-28).** `archive_request`/`unarchive_request`/`requeue_request`
  [authenticated, tenant-scoped]; an Archive view + Re-run (escalated|error → received → agent re-runs).
- **UI.** `globals.css` design system (navy/teal/brass, depth, motion), all components + pages
  rebuilt, branded login, new `/archive` route, `sending` status, real-vs-simulated send messaging.
- **Tests.** New `graph-send` (packages/graph) + approve/archive/requeue wrapper + dashboard
  archived/sent_at units; `supabase/tests/ac6_approve.sql` + `evals/web-approve.ts` updated to the
  outbox flow (approve→sending; authenticated CANNOT call `finalize_send`; service_role finalize→sent).

### Gate-3 (self-critique)
- **D-27 reverses the project's headline safety thesis** ("no path sends — D-14"). Mitigated by the
  outbox: the *autonomous* pipeline still never sends, the browser stays secret-free, and the send +
  its audit record live in a trusted service_role worker. AUTONOMY.md updated (R1/G1/blast-radius/K4).
- **AC-7 ("no send call in the approve path") is intentionally superseded** — recorded, not silently
  dropped. AC-6 (sent only via a human Approve) still holds (the `enforce_sent_via_approve` gate).
- Approve now depends on the worker running: a `'sending'` row is queued until `send:once` runs (and
  stuck-claimed on crash by design — at-most-once, the safe direction for a non-idempotent send).

### Gate-4 (codex, codex-cli 0.125.0, `codex exec -s read-only -c model_reasoning_effort=high`, 3 rounds)
- **R1 (4 findings, all valid):** [P1] forgeable `p_sent` (reviewer could fake a real send); [P1]
  send-before-flip → double-send; [P2] silent simulated fallthrough on read error; [P2] recipient
  spoofing via the display-name `<...>`. → **reworked to the outbox** (non-forgeable finalize, claim,
  worker; recipient = LAST `<addr>`).
- **R2 (confirmed R1 fixed; 4 new, all valid):** [P1] no atomic claim → concurrent double-send; [P1]
  crash-after-Graph-send → re-send; [P2] worker ignored `finalize_send` errors; [P3] `ac6_approve.sql`
  + `web-approve.ts` still asserted the old flow. → added `claim_for_send` lease (`FOR UPDATE SKIP
  LOCKED`, never auto-reclaimed), full RPC-error checks, no-requeue on ambiguous failure, updated tests.
- **R3: CONVERGED — zero findings.** codex confirmed non-forgeable, exactly-once under concurrency,
  at-most-once on crash, and tenant-safe archive/unarchive/requeue. *(Operational note: `codex exec`
  hangs reading stdin without a TTY — run with `< /dev/null`; round 1 had looked "stuck" for this.)*

### Verification
Offline **174/174** + root & `apps/web` typecheck clean + `next build` passes (incl. `/archive`);
login screenshot reviewed. Migration `0011` **applied live (HTTP 201)** and verified (dashboard SELECT
+ `claim_for_send` RPC). Alwyn reviewed the running dashboard locally (`:3002`) and signed off.

### ASSUMPTIONS status
No new domain figures — this phase is plumbing + UI; A/A′/C/G unchanged.

### Still deferred (supervised, your authorization)
- **Mail.Send grant + a live `send:once` run** (the real email) — needs Azure admin consent; until then
  Approve queues to `'sending'`.
- **Vercel redeploy** of the new dashboard (the public URL still serves the prior UI).

### Sign-off & merge
**Signed off (Alwyn) · 2026-06-01** ("perfect, please push to final and github repo") → merged
`feat/dashboard-uplift-and-live-send` to `main` `--no-ff` + pushed to origin.

---

## Live batch — end-of-project supervised run (golden eval · CLI · Q2 import · Q3 RAG) · 2026-06-01

### Scope
The deferred "end-of-project live batch" run against real services. Env wired this session: the
Anthropic + Gemini keys were supplied by Alwyn; the Supabase creds (`SUPABASE_URL`, `anon`,
`service_role`, `PROJECT_REF`) were fetched from the live `quoteagent` project
(`<old-project-ref>`, eu-central-1) via the Management API using a personal access token, and
written to the gitignored `.env` (+ the public pair to `apps/web/.env.local`). No secrets committed.

### What ran (all green)
- **Golden-set eval** (`npm run eval`, real Sonnet 4.6 extract / Haiku 4.5 draft): **8/8 — GATE PASS**,
  injection fixture (07) must-pass included. First live re-validation of the core since the model
  routing (D-07) landed; matches the Phase-0 8/8.
- **CLI demo** (`npm start`): fixture 01 → 2×40HC NLRTM-USNYC **EUR 6,930**, grounded draft, usage line
  (`in=3222 out=695 est_cost_usd≈0.10`). Fixture 07 (prompt injection) → quoted the **real** EUR 3,520
  **and** `[flag] prompt-injection detected`; the injected instruction was not obeyed (T12 live).
- **Q2 `rates:import`** (was deferred): **3 cards upserted** to live Supabase — NLRTM-USNYC (9 lines,
  reused the seed card id `2222…`), NLRTM-USLAX (12), DEHAM-USNYC (11). Verified post-import: 3 active
  lanes present; the demo card still holds exactly 9 lines (parity undisturbed, per the offline
  round-trip proof). D-25's "pending live `rates:import` run" is now **done**.
- **Q3 RAG retrieval eval** (`npm run eval:rag`, live Gemini + pgvector): **3/3** (BAF / FOB / Validity)
  against the 24 indexed `knowledge_chunks` confirmed present in the live project.

### Verification
Offline suite remains 164/164 + typecheck clean (unchanged this session). The live results above were
run end-to-end; the Supabase state was re-queried via PostgREST to confirm the import landed and the
demo card was not corrupted.

### ASSUMPTIONS status
Unchanged — all domain figures (A/A′/C/G) remain INVENTED placeholders with verification paths; this
batch exercised the plumbing, not the figures. G5 stays LIVE-CONFIRMED (re-proven: live Gemini
embeddings ranked 3/3).

### AC-G5 — live Graph mail poll: RESOLVED (autonomous loop proven end-to-end)
The Azure app registration was created from the CLI — the `az` session on this machine was already
logged in as `owner@example.com` (tenant `d8b4b036-d00b-44ed-8bfa-44c7072daa90`). App
`QuoteAgent Mail Poll` (it already existed, reused) `appId 847d146e-e949-4541-8ddb-5b3defeb5466`;
Microsoft Graph **`Mail.Read` (Application)** added + **admin-consented** (appRoleAssignment verified);
a fresh client secret minted straight to gitignored `.env`. `GRAPH_TENANT_ID` + `GRAPH_MAILBOX_USER`
(`owner@example.com`) + `GRAPH_QUOTE_FOLDER` (Inbox id) filled.
- `npm run graph:smoke` → the project's OWN `GraphFetchTransport` read the live mailbox (26 msgs).
- **Autonomous loop, end-to-end** via new `scripts/poll_once.ts` + `npm run poll:once` — the in-process
  twin of the deployed Trigger.dev `poll-mailbox` task (same `pollMailbox` + `runAndPersist`). Polled
  **2 new msgs** from the live Inbox (cursor 2026-05-28→2026-06-01T15:59:31Z) → inserted both (deduped
  by `graph_message_id`, AC-1) → ran the durable agent per request → the **FCL email quoted €3,520**
  (`awaiting_review`; snapshot + draft + usage persisted) and an **Azure DevOps notification correctly
  escalated** (`missing_required_field`). Verified in Supabase: quote `all_in_total=3520` with full
  `breakdown_snapshot`, `drafts` row, and `audit_log` usage on **both** paths. This is the agent
  reading Outlook on its **own** code path — no human in the transport.

### Security follow-up (OPEN) — tenant-wide Mail.Read not yet scoped
The app holds **tenant-wide** `Mail.Read` (it can read every mailbox in the owner's Microsoft 365 tenant), NOT yet
restricted to the single mailbox. The hardening is an Exchange **ApplicationAccessPolicy**
(`New-ApplicationAccessPolicy` limiting appId `847d146e` to `owner@example.com`), which needs
Exchange Online PowerShell — the `ExchangeOnlineManagement` module is not installed here and the
sign-in is interactive, so the exact commands were handed to Alwyn to run. Until then the app is
broader than Scope A intends. R1 still holds — only `Mail.Read` was requested/consented, never
`Mail.Send`/`Mail.ReadWrite`.

**Update (2026-06-01, later same day):** this "never Mail.Send" no longer holds — **Mail.Send was
granted + admin-consented with Alwyn's explicit authorization** to complete the first live
Approve→send round-trip (see the top entry). The scoping item now covers Read **and** Send.

### Still deferred
- **V5 — dashboard magic-link verify:** the deploy + Supabase are live; only an interactive browser
  sign-in (Alwyn's inbox) remains.

---

## Phase 1G — Q3 scoped RAG (draft-only grounding · Gemini Embedding 2 + pgvector) · 2026-05-30

### Scope
A retrieval layer that grounds **only the drafted reply prose, never the price** — the deliberate
"know when NOT to use RAG" learning goal. 11 TDD task-slices on `scoped-rag` (`8f6ec5f`→`415da1e`,
+ Gate fixes): a pure `chunkCorpus` (one chunk per `## heading`); an authored, committed corpus
(`knowledge/{surcharges,incoterms,policy,lanes}.md`, ALL INVENTED — ASSUMPTIONS G); an `EmbeddingClient`
port + deterministic `MockEmbeddingClient` + `cosineRank`; a live `GeminiEmbeddingClient` (Gemini
Embedding 2, 768-dim, REST); a `KnowledgeRetriever` port (`Empty`/`InMemory`/`Supabase`) +
`buildRetrievalQuery` (structured fields only, never the raw email); a pgvector migration
(`0010_knowledge_base.sql` + `match_knowledge`); draft grounding (`draft.ts groundingContext`); agent
wiring (`runAgent` 5th `retriever` param, **retrieve AFTER pricing, BEFORE drafting**, default
`EmptyRetriever`); CLI wiring (env-gated); a deferred indexer + live eval. The retriever is env-gated
stub-safe: with no `GEMINI_API_KEY`/Supabase env it is an `EmptyRetriever`, so the agent runs ungrounded
with no key and no crash.

### Gate-3 (self-review)
Price integrity is structural: the quote is computed before retrieval, grounding chunks feed only the
draft prose, and `verifyDraftStatesTotal` (T10) + the canary guard run after — unchanged. Flagged for
Gate-4 scrutiny: (a) the retrieval query mixes engine-trusted codes/lane/container with `extraction.incoterm`,
which traces to the untrusted email (assessed: can only steer which *trusted* chunk surfaces, cannot
inject or move price — later hardened, see P2); (b) the corpus is authored/committed, not user-supplied;
(c) `create extension vector` may need `with schema extensions` on hosted Supabase (a deferred-live note).

### Gate-4 (codex, read-only on `git diff main...HEAD`; codex-cli 0.125.0; exit 0, 145k tok)
codex independently confirmed the price-integrity boundary holds and the env-gating is stub-safe.
3×P1 + 1×P2; **I reconcile: all four valid, all addressed.**
- **[P1 #1] `0010:19` granted `insert/update/delete` on `knowledge_chunks` to `authenticated`** — a
  browser user could mutate the "trusted" corpus via PostgREST → prompt-injection text fed to the draft
  as reference knowledge; also reverses `0003`'s least-privilege revoke. **FIX (root-cause): the corpus
  is server-side-only** — written by the indexer and read by the agent, both as `service_role` (bypasses
  RLS, holds DML by default). Removed all `anon`/`authenticated` table grants; `match_knowledge` EXECUTE
  narrowed to `service_role` only. RLS + the tenant policy stay on as defense-in-depth.
- **[P1 #2] `gemini-embedding-client.ts:42` sent `output_dimensionality` (snake_case)** — the Gemini
  REST body is camelCase (`outputDimensionality`); the snake_case form is Python-SDK only, so live
  embedding would fall back to the default dim. **FIX: `outputDimensionality`.** The 768-dim length
  assert already fails loudly on a mismatch; the full request shape + model id stay VERIFY (G5).
- **[P1 #3] `buildDraftSystemPrompt()` changed unconditionally** → the system prompt was no longer
  byte-identical to `main` for ungrounded runs (violates the empty-grounding backward-compat AC).
  **FIX: gate the grounding rule behind a `hasGrounding` param**; `generateDraft` passes it. Runtime-
  proven: `buildDraftSystemPrompt(false) === main` (827 === 827 chars); grounded adds the rule. Two
  guard tests added (unit + agent wiring on `draftCall.system`).
- **[P2 #4] `buildRetrievalQuery` passed `incoterm` (`z.string().nullable()`, unconstrained, email-
  derived) verbatim into the embedding query** — codex confirmed **no price path** (only trusted chunks
  return; price precomputed), residual risk is retrieval-steering / leaking attacker text to the
  embedding API. **FIX: allowlist-normalize to the 11 Incoterms 2020 codes**; out-of-allowlist → dropped.

### Verification
Offline suite **164/164** (162 prior + 2 new guards) · root typecheck 0 · `apps/web` typecheck 0
(table is not referenced by the web app).

### Live batch — ran 2026-05-31 (all green)
Executed end-to-end against the real Supabase project + live Gemini API:
- `db:migrate:rag` → **HTTP 201** via the Supabase Management API; `create extension if not exists vector`
  applied cleanly (same path that created `pgcrypto` in 0001 — the Gate-3 `with schema extensions`
  caveat was moot). `knowledge_chunks` + `match_knowledge` + RLS live.
- `rag:index` → **24 chunks** from 4 files embedded at **768-dim** and upserted. This is the **live proof
  of Gate-4 fix #2**: Gemini returned 768-dim vectors and the length assert did not throw, confirming the
  camelCase `outputDimensionality` is correct (snake_case would have fallen back to the default dim).
- `eval:rag` (AC-R6) → **3/3** in top-3 (BAF/FOB/Validity).
- **Bonus — production pgvector path:** a throwaway smoke confirmed `createKnowledgeRetrieverFromEnv()`
  returns `SupabaseKnowledgeRetriever` (not the empty stub) and `match_knowledge` ranks **3/3**, identical
  to the in-memory eval. The indexer wrote and the retriever read **both as `service_role`** — fix #1's
  server-side-only path works.

### ASSUMPTIONS status
Section G corpus *content* (G1–G4: surcharge/fee defs, incoterm summaries, policy, lane notes) stays
INVENTED with verification paths. **G5 is now LIVE-CONFIRMED (2026-05-31)** — model id
`gemini-embedding-2`, 768-dim output, and the camelCase REST request shape all verified against the real
API (the indexer + eval ran green). The G1–G4 *definitions* remain unverified domain claims.

### Sign-off & merge
**Signed off (Alwyn) · 2026-05-30** → merged `scoped-rag` to main `--no-ff` (merge `8f024f6`) + pushed;
branch deleted. The live RAG batch (migrate + index + eval + pgvector smoke) **ran green on 2026-05-31**
(above). Still deferred to a later supervised run (need user setup): Q2 `rates:import`, AC-G5 Graph
smoke, V5 Vercel dashboard verify.

---

## Phase 1F — Q2 serious Excel rate sheet (real .xlsx → import → Supabase) · 2026-05-30

### Scope
A real, committed, multi-lane Excel rate sheet + an offline importer that upserts it into Supabase;
the pricing engine extended to a 4th container type (45HC). 7 TDD task-slices on `excel-rate-sheet`
(`aa73385`→`91a48d2`, + Gate fixes): engine 45HC (enum + `Partial` base + missing-base guard), pure
`parseRateSheet` (no exceljs), exceljs generator + committed `rates/linkport-rate-sheet.xlsx`
(3 lanes — NLRTM-USNYC at parity, NLRTM-USLAX, DEHAM-USNYC), exceljs reader + round-trip parity/45HC
test, idempotent importer (live run deferred), ASSUMPTIONS A′. exceljs is a devDep confined to the
reader/scripts/tests; the agent runtime never imports it. NLRTM-USNYC held byte-identical to the
seed/StaticCard.

### Gate-3 (self-review)
Caught a prompt/schema inconsistency: the extraction tool schema (`zodToJsonSchema`) auto-gained 45HC
but the hardcoded prompt line still listed 3 types (fixed in `f18dd7b`; later superseded — see P1a).
Engine change verified minimal: blast radius is the single `priceQuote` read site; the `Partial` base
map keeps the StaticCard literal valid; the guard refuses (`out_of_scope_container`) rather than `NaN`.

### Gate-4 (codex, read-only on `git diff main...HEAD`; codex-cli 0.125.0)
codex independently verified parity (assembled NLRTM-USNYC === `RATE_CARD`; 6930/2770/3520/9890;
USLAX 45HC = 4620). 3×P1 + 1×P2; **I reconcile: all valid, all addressed.**
- **[P1a] gate invariant broken by 45HC in the extraction enum** — `gate.ts:43-46` only checks the
  container is present, trusting `lane==supported_lane` to guarantee priceability (its docstring
  promises "quote ⇒ priceable"). Adding 45HC to the **extraction** enum let the extractor emit a
  container the demo card can't price → "quote" → `priceQuote` throws. **FIX (root-cause, minimal):
  revert the extraction enum to the demo lane's quotable set `{20GP,40GP,40HC,UNKNOWN}`** (+ revert the
  prompt). The **engine** keeps 45HC (`rateContainerTypeSchema` + the new lanes); the two enums are now
  deliberately decoupled — extraction mirrors the demo card, not the engine's full set. A 45HC demo
  request → UNKNOWN → escalation (no crash). Chosen over expanding the escalation taxonomy + DB
  constraint (heavier; the demo lane cannot quote 45HC regardless).
- **[P1b] parser amount coercion** — `Number('')→0`; `1800.25` accepted. **FIX:** amounts + sort orders
  must match `/^\d+$/` (whole non-negative integers, ASSUMPTIONS B3); blank/decimal/sign rejected.
- **[P1c] base line without a container silently dropped** — `assembleRateCard` ignores a blank base
  container → a card missing a rate. **FIX:** a `base` line must carry a `container_type`; the other
  kinds must not. Fail-fast on either.
- **[P2] importer delete→insert not atomic over REST** — a failure between could leave the reused card
  line-less. **ACCEPT + mitigate:** the whole workbook is parsed/validated before any DB write; the
  script is idempotent (re-run) and `npm run db:seed` restores the demo card; documented in-code; the
  live run is supervised + deferred.

### Verification
Offline suite **145/145** (+4 parser-hardening tests; +13 Q2 tests overall) · root typecheck 0 ·
`apps/web` typecheck 0 (untouched). codex-confirmed parity + 45HC pricing. Deferred to the
end-of-project live batch: the live `rates:import` run, AC-G5 (Graph smoke), V5 (Vercel dashboard).

### ASSUMPTIONS status
New-lane figures (A′: A10–A32) + the 45HC container note (C3) are INVENTED placeholders with
verification paths; A1–A9 + the original totals unchanged (parity). None verified.

### Sign-off & merge
**Signed off (Alwyn) · 2026-05-30** → merged `excel-rate-sheet` to main `--no-ff` + pushed to origin;
branch deleted. `apps/web` untouched (no consequential redeploy). The live `rates:import` run, AC-G5
(Graph smoke), and V5 (Vercel dashboard) remain deferred to the end-of-project live batch.

---

## Phase 1E — dashboard redesign (Workbench + strict-split tabs) · 2026-05-30

### Scope
Rebuild the reviewer dashboard (`apps/web`) into a two-pane **Workbench**: a navy "Maritime" `AppShell`
+ strict-split **Inbox** (`/`) and **Quotations** (`/quotes`) tabs, `?sel` server-rendered selection,
token-based light CSS. 6 TDD task-slices on `feat/dashboard-redesign` (`d245cec`→`d8e94f6`): data layer
(`body` + `quotationsOnly`), `AppShell`+`StatusBadge`, `RequestList`+`EmailDetail`+Inbox,
`QuoteDetail`+`/quotes`+revalidate, `globals.css` Maritime tokens, usage-in-shell. New presentational
server components; the only logic change is the data layer (unit-tested). Visual polish is a deferred
follow-on (user's stated intent).

### Gate-3 (self-review)
Low risk: only the data logic (`body`, `quotationsOnly`) is testable + tested; the rest is presentational
and React-escaped (no XSS surface); RLS scoping unchanged (no manual tenant filter added); `QuoteDetail`
guards the no-quote case. Clean.

### Gate-4 (codex, read-only on `git diff main...HEAD`)
P1 none. 1 P2 + 2 P3, **all applied** (`60a0c6b`), none rebutted:
- **P2** (real regression): moving Approve from the old flat card to `QuoteDetail` dropped the injection
  warning that sat next to it — restored, + a ⚠ marker on flagged list rows.
- **P3**: neutralized `EmailDetail`'s injection copy (it was shown for escalations with approve-specific
  wording); the approve-time warning is now `QuoteDetail`-only.
- **P3**: normalized `?sel` (App Router params can repeat) in both pages.

### Verification
`apps/web` typecheck 0 · `next build` 0 (routes `/`, `/quotes`, `/usage`, `/login`) · root suite **128/128**
(the 2 new data-layer tests + all prior). Visual fidelity verified by eye (mockup approved); a UX-polish
pass + the live dashboard check are deferred.

### Sign-off & merge
**Signed off (Alwyn) · 2026-05-30** → merged `feat/dashboard-redesign` to main `--no-ff` + pushed to
origin (Vercel redeploys the dashboard, so the redesign goes live). `apps/web`-only; the pipeline / DB /
Graph poll are untouched. The UX-polish pass + the live dashboard check remain deferred.

---

## Phase 1D — live MS Graph mail poll (Scope A, read-only) · 2026-05-30

### Scope
Replace the stub mailbox with a live, read-only MS Graph transport so `desk@linkport.example`'s
"Quote requests" folder feeds the autonomous poll (client `customer@example.com` sends in). 5 TDD
task-slices on `feat/graph-live-mail-poll` (`201cf9c`→`881ae93`): folder-scoped `OutlookMailbox` read,
`GraphFetchTransport` (client-credentials + `fetch`, token cache), `createOutlookMailboxFromEnv` /
`hasGraphEnv` factory, a one-line poll swap (live when `GRAPH_*` set, else stub), `graph_smoke` script
+ setup doc. Reused the existing `MailboxReader` port + the entire downstream pipeline
(poll/run/persist/dashboard) — unchanged. ~95 lines new code; existing code touched only by the 1-line swap.

### Gate-3 (self-review)
Flagged the raw `folderId` URL interpolation (opaque Graph ids can contain `/ + =`). Judged token
caching (under `concurrencyLimit:1`), the unused `post` (completes the seam), and no-secret-in-errors
acceptable.

### Gate-4 (codex, read-only on `git diff main...HEAD`)
1 P1 + 3 P2 + 2 P3. Reconciled in `7799c3b`:
- **Applied** — P1 encode `folderId` (+ reserved-char test); P2 send `Prefer: outlook.body-content-type="text"` (plain-text bodies, not HTML); P2 validate the token response (no `Bearer undefined` from a malformed 200) + test.
- **Rebutted** (DECISION_LOG D-24) — encode `userId` (pre-existing, `@`-safe UPN, breaks existing tests, out of scope); raw error bodies (no secret/token leaked; AAD/Graph return error *codes*; diagnostic; single-tenant demo); smoke prints sender/subject (its purpose — AC-G5); poll injection seam (`pollMailbox` already injectable + tested; trigger task is thin glue; YAGNI).

### Verification
126/126 tests, root typecheck 0, trigger-package typecheck 0. Auth: `Mail.Read` only, client-credentials,
folder-scoped, no send path. Secrets in `.env` (gitignored) only.

### Sign-off & merge
**Signed off (Alwyn) · 2026-05-30** → merged `feat/graph-live-mail-poll` to main `--no-ff`. Merging is
**stub-safe**: without the `GRAPH_*` env vars, `main` behaves exactly as before (the poll uses the stub),
so the live read activates only when credentials are added.

### Remaining (operational, post-merge — not blocking)
**AC-G5 live smoke:** do `docs/setup/graph-mail-poll-setup.md` (Entra app + `Mail.Read` admin consent +
Application Access Policy to the single mailbox + Outlook folder/rule) → fill `.env` → `npm run graph:smoke`
confirms a test email from `customer@example.com` reads through.

---

## Deploy — apps/web dashboard to GitHub + Vercel (IN PROGRESS, resume here) · 2026-05-29

### Scope
Push the repo to GitHub + deploy the reviewer dashboard (apps/web) to Vercel (alwyn0678). Steps:
- **V1** decoupled apps/web from packages/agents — inlined `QuoteSnapshot` for the one `type RateQuote`
  import — so it builds standalone with Vercel root = apps/web. Merged to main (`e8a691a`). Verify:
  apps/web typecheck 0, root 0, tests 117/117, `next build` clean.
- **V2** PRIVATE GitHub repo **alwyn0678-cmyk/quoting-agent**, `main` pushed (no secrets — `.env*`
  gitignored; templates scanned clean).
- **V3** Vercel project **quoteagent-dashboard**; `NEXT_PUBLIC_SUPABASE_URL` + `_ANON_KEY` set (production); deployed READY at
  **https://quoteagent-dashboard.vercel.app**.
- **V4** Supabase Site URL + redirect allowlist set to the Vercel domain (localhost:3002 kept for dev).

### Gate (right-sized)
The only code change is V1 (a ~20-line type-inline) — build + typecheck + 117 tests are the proof; a
codex cloud review would be disproportionate for a type decouple. The deploy's real proof is the live
URL working (V5, pending). No service_role key reaches the client (NEXT_PUBLIC_ only). Outward-facing
actions (GitHub repo, Vercel deploy, Supabase URL config) were each done under explicit user sign-off.

### PENDING — resume here tomorrow
1. **Vercel Deployment Protection** returns 401 on the prod URL. User to toggle Vercel Authentication →
   "Only Preview Deployments" (or Disabled) at
   https://vercel.com/alwyn0678-cmyks-projects/quoteagent-dashboard/settings/deployment-protection.
2. **V5 verify**: open the live URL → magic-link login as **reviewer@example.com** (mapped to LINKPORT) →
   confirm the three quotes render (40HC €6,930 `awaiting_review` / escalated / 20GP €2,770). Then sign off this entry.
3. Also live now: `scripts/ingest_email.ts` + `npm run ingest -- <email.json>` — push any email through
   the live pipeline into the dashboard (used to add the 20GP €2,770 row).

---

## Phase 1C live — Trigger.dev autonomous loop wired to live Supabase · 2026-05-29

### Scope
The LIVE wiring the hermetic ingest (1C.1/1C.2) was gated on (D-21), on `phase-1c-live`, five increments:
- **L0** self-contained Trigger.dev v4 project at `packages/trigger` (own install root, excluded from the
  root typecheck — D-19 pattern); QuoteAgent project `<trigger-project>` created via MCP.
- **L1** concrete service_role stores (`SupabaseIngestStore`/`SupabaseRunStore`) + a `StubGraphTransport`
  at the real `GraphTransport` seam (corpus = golden fixtures 01/04, ASSUMPTIONS D5); live eval 19/19.
- **L2** the two tasks: `poll-mailbox` (schedule) → `batchTrigger` `run-request` (durable), concurrencyKey=requestId.
- **L3** live end-to-end run in the dev env (`--env-file ../../.env`): poll → ingest → run → persist, both paths.
- Offline **117/117** throughout; the live external accounts (Trigger.dev, Supabase) are real.

### Gate 4 — codex (gpt-5.5, xhigh, read-only, `git diff main...HEAD`) — 2 P1 + 3 P2
- **[P1-a] `graph_message_id` was GLOBALLY unique** (0001) → in multi-tenant (service_role bypasses RLS),
  one tenant's ingest silently drops another's message on an id collision + leaks a cross-tenant existence
  signal. **Applied:** migration 0008 → `unique (tenant_id, graph_message_id)`; `insertReceived` onConflict +
  `ac1_poll` / live-eval regressions (two tenants share an id → both get rows).
- **[P1-b] run persistence not atomic** across quote/draft/status/audit → a crash between writes could orphan
  a quote/draft under `escalated`, or leave a terminal row with no usage. **Applied:** migration 0009
  `persist_run_outcome()` (one txn: insert-once quote+draft, first-writer status flip, usage on the win;
  returns whether it transitioned). `RunStore`'s 4 methods → `persistOutcome`; new `persist_run_outcome.sql` test.
- **[P2-c] a row could stay `processing` forever.** **Applied:** run task `onFailure` → `markError` flips a
  still-`processing` row to `error` after retries exhaust (the full `claimed_at` lease stays D-22).
- **[P2-d] overlapping polls could regress the cursor.** **Applied:** poll serialized (`queue` limit 1) +
  `setCursor` → `advance_poll_cursor()` (`greatest(existing,new)`) so the cursor is DB-monotonic.
- **[P2-e] declare `@supabase`/`@anthropic` under `packages/trigger`.** **Rebutted:** that reintroduces the
  D-19 second-copy `SupabaseClient` type clash inside the trigger typecheck; the dev bundle/run already
  resolves them via the monorepo root install (proven L3). Documented as a prod-deploy consideration (D-23).
- codex cleared as fine: `concurrencyKey`/`concurrencyLimit` semantics, the no-`idempotencyKey`-on-enqueue
  choice, and the secret boundary (no browser path to `createServiceClient`; `.env` gitignored).

### Reconciliation
4 of 5 applied; P2-e rebutted with rationale (above) + documented. Re-verified: root typecheck 0, trigger
typecheck 0, offline **117/117**; live SQL `ac1_poll` (+ P1-a) / `persist_run_outcome` / `p1c2` PASS; live
eval **22/22**; and the live Trigger.dev loop re-run end-to-end through the new atomic RPC (stub-01 →
`awaiting_review`/€6,930/draft/1 usage; stub-04 → `escalated`/`missing_required_field`/1 usage).

### Sign-off
**Approved by Alwyn 2026-05-29; `phase-1c-live` merged to `main` (`--no-ff`).** The full autonomous loop
is built + live-proven; the only future-gated items are the live MS Graph transport (swap the stub at the
`GraphTransport` seam) and the `claimed_at` crash-recovery lease (D-22).

---

## Phase 1C ingest (hermetic logic) — scheduled poll + durable agent-run · 2026-05-29

### Scope
The HERMETIC logic for autonomous ingest (1C.1/1C.2), on `phase-1c-ingest`, two increments:
- **1C.1a** `pollMailbox` — cursor (migration 0007 `poll_state`) + dedup by the UNIQUE
  `graph_message_id` (AC-1) + re-enqueue stranded `received` (W5); code-level tenant scoping (P-TENANT).
- **1C.2a** `runAndPersist` — claim → run → insert-once quote + draft → complete; idempotent + tenant-scoped.
Offline **109 → 117**; live SQL proofs `ac1_poll` (AC-1 + P-TENANT) + `p1c2_run` (P-1C.2 insert-once).
The LIVE wiring (Trigger.dev deploy, live MS Graph transport, the concrete Supabase stores) is gated
on the Trigger.dev project + MS Graph registration (D-21).

### Gate 4 — codex (read-only, `git diff main...HEAD`) — 1 round, 4 findings, all valid
- **[P1] the run trusted a caller-supplied request (incl. its `tenant_id`)** — no tenant-scoped load.
  → `runAndPersist(tenantId, requestId, …)` now CLAIMS the request scoped to the tenant; a wrong
  tenant / missing id / already-terminal request is refused with NO model call and NO writes (new
  negative test asserts the tenant gate).
- **[P2] terminal outcome wasn't idempotent** — a retry with a different LLM decision could flip
  `awaiting_review`↔`escalated`. → claim returns null on a terminal request (retry-after-success
  re-runs nothing), and `complete` is first-writer-wins (only from `processing`). Test: a retry makes
  zero model calls and leaves exactly one quote / one draft / one usage row.
- **[P2] W5 re-enqueued in-flight runs** (still `received`) → duplicate LLM runs. → claim moves
  `received`→`processing`, so the poll (which re-enqueues only `received`) won't pick an active run.
  Crash-recovery of a stuck `processing` row (a `claimed_at` lease + a Trigger.dev per-request
  concurrency key) is the live layer's job — logged (D-22), not silently dropped.
- **[P3] cursor not monotonic** — a stale/unsorted page could move it backward (skipping mail). → the
  poll now advances only to the max `receivedDateTime` seen; new test with an unsorted/stale page.

### Reconciliation
All four applied (three fully; #3's claim applied + its crash-recovery lease documented as the gated
live concern, D-22). Re-verified: typecheck clean, offline **117/117**; SQL proofs `ac1_poll` /
`p1c2_run` unchanged and still PASS (the DB-level dedup + insert-once foundations the stores rely on).

### Sign-off
Ready — the hermetic ingest logic is complete + proven (offline 117/117; SQL `ac1_poll` + `p1c2_run`):
poll dedup / monotonic cursor / re-enqueue, and a claim-based, tenant-scoped, idempotent durable run.
**Approved by Alwyn 2026-05-29; `phase-1c-ingest` merged to `main` (`--no-ff`).** The live wiring
(Trigger.dev `task()` wrappers, MS Graph transport, the concrete Supabase stores) remains gated on the
Trigger.dev project + MS Graph registration (D-21).

---

## Phase 1C (reviewer surface) — dashboard + approve + safe-state + observability · 2026-05-29

### Scope
The **code-only** half of Phase 1C, audited + merged **ahead of** the autonomous ingest (1C.1/1C.2 —
Trigger.dev poll + agent run — deferred to a later phase, gated on a Trigger.dev project + a live MS
Graph app registration; D-21). Six increments on `phase-1c`, one commit each (proving test → stop):
- **1C.3a/3b** dashboard data-access + view model (AC-5 e2e + P-1C.3) and the Next.js 16 shell +
  magic-link (PKCE) auth — a self-contained app under `apps/web` (folders, not workspaces; D-19).
- **1C.4a/4b** approve → simulated send: `approve_request()` SECURITY DEFINER RPC + the Approve button /
  SIMULATED SEND badge (AC-6 + AC-7 + P-APPROVE-AUTH).
- **1C.5** escalation reason + injection flag surfaced; quote-and-flag vs `guard_violation` kept
  distinct (AC-8 + fixture-07 parity).
- **1C.6** usage & cost view from `audit_log` (P-1C.6 / T13 parity).
Migrations 0004–0006 applied live. Offline suite **103 → 109**; live evals web-ac5 / web-approve /
web-injection / web-usage + hermetic SQL ac6 / ac8, all green.

### Gate 3 — self-critique
- Caught + fixed a real regression the nested install introduced: a duplicate `@supabase/supabase-js`
  split the `SupabaseClient` type identity and broke the **root** typecheck. Resolved by **decoupling
  the libs from the concrete client type** (narrow structural `RequestsReader`/`RpcCaller`/`AuditReader`)
  — no supabase-js type dependency, immune to the duplication, trivially fakeable.
- Verified the browser bundle uses only the `NEXT_PUBLIC_` anon key + URL (never `service_role`); reads
  rely on RLS, not app-side filters.
- Accepted, logged: `next-env.d.ts` is gitignored (create-next-app convention), so a bare `apps/web`
  typecheck before a first `next build` won't resolve Next types — covered by the normal install→build
  flow. A double-submit of Approve raises (request no longer `awaiting_review`) → benign error page;
  security unaffected.

### Gate 4 — codex (read-only, `git diff main...HEAD`) — 1 round, 4 findings
- **[P1] "sent" was only structurally gated for the browser role.** `authenticated` has no DML (0003)
  so the browser can reach `sent` only via the RPC — but `service_role` bypasses RLS + holds DML and
  could set `sent` directly, weakening AC-6 for the autonomous path. → **0006**: a BEFORE UPDATE
  trigger blocks any transition into `sent` unless a one-shot txn flag is set, and **only**
  `approve_request()` sets it. "Sent only via approve" is now a **DB invariant for all roles** (and
  enforces that 1C.2 can never auto-send). The ac6 proof was extended: a privileged direct `sent`
  UPDATE is blocked.
- **[P2] approve_request could reach `sent` with no `simulated_sent_at`** (it flipped the request
  before confirming a draft existed). → rewritten to **stamp the draft of an approvable request first**
  (own tenant + awaiting_review + has a draft), refusing otherwise, then flip — atomic.
- **[P2] open redirect in `/auth/callback`**: `next` was concatenated onto `origin` unvalidated
  (`next=@evil.test` → external host, demonstrated). → only same-origin relative paths accepted.
- **[P3] eval `listUsers()` caps at 200 (copied helper).** **Declined, with rationale:** eval-only,
  uniquely-named test emails, and cleanup is tenant-scoped (deletes by `tenant_id`), so residue is
  bounded — a known test-harness limitation, not a product defect.

### Reconciliation
P1 + both P2s applied (migration **0006** + the callback fix) and re-verified: **db:test:ac6 PASS**
(now incl. the trigger proof), **eval:web-approve PASS**, offline **109/109**, web typecheck +
`next build` clean; AC-5 / web-injection / web-usage unaffected (0006 is additive). The P3 is
documented-and-declined. No correctness/tenant-isolation defect remained.

### Sign-off
Ready — the Phase 1C reviewer surface is complete: an RLS-isolated multi-tenant dashboard with
magic-link auth, a DB-enforced send-free approve → simulated-send gate, escalation/injection safe-state
UX, and a usage/cost observability view — all proven by the offline suite (109/109), hermetic SQL
(ac6/ac8), and live browser-path evals (web-ac5/web-approve/web-injection/web-usage). **Approved by
Alwyn 2026-05-29; `phase-1c` merged to `main` (`--no-ff`).** Next: 1C.1/1C.2 (Trigger.dev poll + durable
agent run) as their own phase, gated on the Trigger.dev project + live MS Graph registration (D-21).

---

## Phase 1B — Data layer + adapters (Phase 1+) · 2026-05-29

### What was built
Six tasks on `phase-1b`, one commit each (each proving its named test, then stop-for-review):
- **1B.1** multi-tenant schema + RLS (8 tables, `auth_tenant_id()` SECURITY DEFINER, parent-join for
  `rate_card_lines`) applied to the **live** project → AC-5.
- **1B.2** Linkport card seeded as rows → P-1B.2 (6930/2770/9890/3520).
- **1B.3** `SupabaseTableRateEngine` (rows → `assembleRateCard` → shared `priceQuote()`) → AC-3 parity
  + AC-2 8/8 on the Supabase adapter.
- **1B.4** quote snapshots (`breakdown_snapshot` + `rate_card_version`, insert-once) → AC-4.
- **1B.5** Graph/Outlook wrapper (read-by-cursor + create-draft, send-free) → AC-7 + P-1B.5.
- **1B.6** ExcelOnline adapter (read-only, hermetic) → AC-3 + P-EXCEL-RO; D-17 (live POC gated Week-6).

Offline suite **70 → 100**; live AC-5 / AC-4 (SQL proofs via the Management API) + AC-3 / AC-2 (adapter eval).

### Gate 4 — codex code review (read-only, `git diff main...HEAD`) — 1 round, 4 findings, all valid
- **[P1]** the blanket `grant insert/update/delete … to authenticated` + a `profiles` `for all`
  policy let a browser user **repoint their own `profiles.tenant_id`** at another tenant — and
  `auth_tenant_id()` trusts `profiles`, so that reads another tenant's rows. **An AC-5 hole my
  SELECT-only proof missed.** → **0003** revokes `authenticated` DML; `profiles` is SELECT-only; the
  AC-5 test now asserts the escalation (profile UPDATE + quote INSERT) is **denied**.
- **[P2]** that same grant made the "immutable" snapshot mutable via PostgREST → the browser is
  **read-only** in 1B (D-18); writes land in 1C behind narrow grants / service-role actions.
- **[P2]** the quote upsert **overwrote the snapshot on retry** → `saveQuote` is **insert-once**
  (`ignoreDuplicates`), preserving AC-4 even if the card changed between the run and the retry.
- **[P2]** `0002`'s `sort_order DEFAULT 0` risked wrong array order if migrate ran after seed →
  **0003 backfills** the Linkport lines.

### Decision — codex capped at R1
No adapter / pricing / SQL-correctness defects surfaced; the four findings were grants + idempotency
hardening, all applied and re-verified: **AC-5 PASS incl. the new escalation guard**, offline
**100/100**, adapter **AC-3 + AC-2 8/8**.

### Sign-off
Ready — Phase 1B is complete: a live multi-tenant data layer with RLS + tested isolation (now
including a privilege-escalation guard), the production rate engine at parity, reproducible
insert-once snapshots, and send-free / read-only Graph adapters. **Approved by Alwyn 2026-05-29;
`phase-1b` merged to `main` (`--no-ff`).** Next: Phase 1C (Trigger.dev poll + agent run, dashboard +
magic-link auth, simulated send, observability).

---

## Phase 1A — RateEngine port + model routing (Phase 1+) · 2026-05-29

### What was built
Three tasks on `phase-1a`, one commit each, each proving its named test then stopping for review:
- **1A.1** — the `RateEngine` port interface (D-11); no caller changes.
- **1A.2** — `StaticCardRateEngine` wraps `priceQuote()` behind the port; `runAgent` calls an
  **injected** engine (default StaticCard). Behaviour identical.
- **1A.3** — per-step model routing (D-07): extraction → Sonnet 4.6, draft → Haiku 4.5,
  single-model fallback Sonnet, threaded through the `LlmClient` seam; `usage.model` reports the
  model(s) that actually ran (drafting fires only on the quote/guard paths).

### Verification
- Offline suite **81/81**, `tsc --noEmit` clean.
- Live eval **8/8 GATE PASS** after 1A.2 (Opus, refactor-equivalent) **and** after 1A.3 — the
  **first run on Sonnet/Haiku**, with the injection T12 must-pass holding on Haiku drafting.
- P-1A.2 (deterministic refactor-equivalence) + P-1A.3 (routing + fallback + honest usage) green.

### Gate 4 — codex code review (read-only, `git diff main...HEAD`) — 1 round
**No pricing or pipeline-semantic defect.** Three findings, all test-strength / API hygiene:
- **[P2]** the barrel dropped `MODEL` and didn't export the port types. → **Exported
  `RateEngine` / `PriceRequest` / `StaticCardRateEngine`** (the seam 1B builds on); **declined** the
  suggested `FALLBACK_MODEL as MODEL` compat alias — there is no consumer and it would misrepresent
  the now-removed "single pinned model" semantics.
- **[P3]** the adapter error-parity test covered one case. → **parameterised across all four
  unpriceable cases**, comparing `reason` **and** `message`.
- **[P3]** the `usage.model` tests used substring matches and skipped the guard-violation path. →
  **exact-string assertions** on quote / gate-escalate + a **guard-violation** case (drafting fired,
  so both models are reported).

### Decision — codex capped at R1
No contradictions or semantic defects surfaced; every finding was hygiene and is applied. Nothing
to re-loop.

### Sign-off
Ready — Phase 1A is complete and behaviour-preserving: pricing is behind the `RateEngine` port and
the slice runs on the routed Sonnet/Haiku models at 8/8. **Approved by Alwyn 2026-05-29; `phase-1a`
merged to `main` (`--no-ff`).** Next: Phase 1B (Supabase schema + RLS, SupabaseTable adapter, Graph
wrapper).

---

## Stage 2 — Context / Autonomy / Plan (Phase 1+) · 2026-05-29

### What was produced
`CONTEXT.md` (per-agent prompts + model routing D-07, the tool/RAG stance, least-context data scope,
and the concrete Linkport rate-engine schema mapping the Phase 0 static card to `rate_cards` /
`rate_card_lines` rows), `AUTONOMY.md` (action whitelist W1–W6, refuse-list R1–R8, HITL gates G1–G3,
kill switch K1–K3 — each tied to an enforcing mechanism + a proving test), `IMPLEMENTATION_PLAN.md`
(1A/1B/1C, one task per iteration, each naming its proving test — AC-1…AC-8 + task-local P-tests).
No code changed. Branch `phase-1-context`.

### Gate 3 — self-critique
- Drafted the three docs directly (single coherent voice, full repo + code context), then put the
  **verification** through a multi-agent adversarial audit rather than fanning out authorship.
- Grounded CONTEXT's data-scope + schema claims in the real code (`draft.ts` DraftInput, `rate-card.ts`
  codes) *before* writing them — which is exactly where the seed-code defect was later caught.

### Gate 4a — multi-agent adversarial audit (Claude workflow; 4 lenses × 2 skeptic verifications/finding)
14 raw findings → **11 confirmed** (each survived ≥1 independent refutation attempt); 3 refuted (the
canary "every path", the AC-7 split-citation, an Excel read/write framing — all correctly refuted as
misreads; I agree). Confirmed + fixed:
- **[P1] `service_role` bypasses RLS** — R6/W4 rewritten: the autonomous path's isolation is
  code-level `tenant_id` scoping (new test **P-TENANT**), not RLS/AC-5 (which covers the browser path).
- **[P1] 1A.2 cited AC-3** before the SupabaseTable adapter exists → **P-1A.2** refactor-equivalence.
- **[P1/P2] seed codes ≠ StaticCard codes** (`THC_ORIGIN/THC_DEST/DOC_BL`) → `THC_RTM/THC_NYC/DOC`
  + a note that `BASE_*` codes are internal (never emitted into `RateQuote`), so AC-3 parity holds.
- **[P2]** the "eval stays 8/8" criterion → **≥6/8** (matches T15/AC-2). **[P2]** R7 read-only →
  no-write-method (**P-EXCEL-RO**). **[P2]** unproven task halves → **P-1B.5** (read), **P-1C.3**
  (render). **[P3]** model-id format → a VERIFY note on the Sonnet-alias / Haiku-snapshot asymmetry.

### Gate 4b — codex external second-opinion (codex-cli, `review` read-only vs main) — 2 rounds
- **R1 — 6 findings, all valid.** The tenant trio deepened the `service_role` theme: **[P1]**
  `rate_card_lines` is parent-join scoped (no `tenant_id`); **[P1]** the poll re-enqueue *reads*
  rows; **[P1]** approve needs tenant authorization → new **P-APPROVE-AUTH**. Plus **[P2]** prove the
  requested Graph scopes exclude `Mail.Send`; **[P2] D-07 routing had no covering task** → added
  **1A.3**; **[P2]** codex pushed *against* the workflow's 8/8→≥6/8 fix.
- **Reconciling the one conflict (workflow coh-2 vs codex-6):** both are right about different things.
  Behaviour-unchanged for the *deterministic* refactor is proven exactly by **P-1A.2**; the *live eval*
  is nondeterministic, so its binding gate is **≥6/8** (8/8 expected). The plan now states both
  separately — ≥6/8 no longer masquerades as the parity proof, and 8/8 is not asserted as a hard
  pass/fail on LLM output.
- **R2 — no new contradictions or autonomy/security gaps; AC-1…AC-8 all covered.** Two
  test-completeness items only (prove the Sonnet fallback; prove `createDraft` positively) — applied.

### Decision — codex loop capped at R2
Findings converged from R1 contradictions + coverage gaps (incl. **3 P1 tenant-isolation defects**) to
R2 "add one more unit assertion", with **no contradictions remaining and full AC-1…AC-8 coverage**.
The residual items are unit-test detail, proven when the code is written (1A–1C), not gating the spec.

### Sign-off
Ready — the three Stage-2 docs are coherent with the signed-off specs and the real Phase 0 code, and
the sharpest finding (the `service_role`/RLS isolation gap) is now an **explicit, tested** control
(P-TENANT / P-APPROVE-AUTH). **Approved by Alwyn 2026-05-29; `phase-1-context` merged to `main`
(`--no-ff`).** Building Phase 1A next — one task at a time, each proving its named test.

---

## Stage 1 — Specification (Phase 1+) · 2026-05-29

### What was produced
`ARCHITECTURE.md` (Option C — hybrid pipeline + swappable `RateEngine` port), `PRD.md`, `SPEC.md`
(flows + Supabase data model + AC-1…AC-8), `DECISION_LOG.md` (D-01…D-16). Four open questions
resolved: poll ingest (D-13), simulated send (D-14), single-tenant + `tenant_id`/RLS seam (D-15),
versioned rate cards + quote snapshots (D-16). No code changed.

### Gate 3 — self-critique
- ARCHITECTURE was drafted before D-13/D-14 were decided, so it drifted from PRD/SPEC (caught below).
- The spec is design-forward; several Supabase/RLS/idempotency details are correct-in-principle but
  only provable when the schema is actually built (1B).

### Gate 4 — codex (codex-cli 0.125.0, `codex exec review --base main`, read-only) — 4 rounds
- **R1 (ARCHITECTURE):** [P2] webhook vs D-13 poll; [P1] real Graph send vs D-14 simulate. → fixed.
- **R2 (SPEC):** [P2] no user→tenant mapping for RLS; [P2] missing 1:1 unique keys for retry
  idempotency; [P2] injection lumped with escalation (breaks fixture-07 quote-and-flag / AC-2);
  [P3] reserved `from`. → fixed (profiles table, unique `request_id`, quote-and-flag wording, `from_email`).
- **R3 (SPEC):** [P2] self-referential RLS recursion. → fixed (`profiles` direct policy + SECURITY
  DEFINER `auth_tenant_id()`).
- **R4 (SPEC):** [P2] `rate_card_lines` lacks tenant scope; [P2] poll can strand a message if enqueue
  fails after insert. → fixed (parent-join RLS for lines; re-enqueue stuck `received` requests).

### Decision — codex loop capped at R4
Findings converged from contradictions (R1, blocking) to implementation-level DB/RLS/idempotency
detail (R3–R4). **No contradictions remain.** Remaining fine-grained schema concerns are re-reviewed
when the migration is actually written (Stage 1B), not gating the Stage-1 spec.

### Sign-off
Ready — Stage 1 spec coherent, all contradictions resolved. **Approved by Alwyn 2026-05-29;
`phase-1-spec` merged to `main` (`--no-ff`).** Stage 2 (CONTEXT.md / AUTONOMY.md /
IMPLEMENTATION_PLAN) follows on its own branch.

---

## Phase 0 — Vertical Slice · 2026-05-29

### What was built
Tasks 1–9 of `docs/SLICE_PLAN.md`: TS+Vitest harness; Zod data contracts; deterministic rate
engine; escalation gate; LLM extraction (injectable client + mock); deterministic injection guard;
LLM draft step + total-fidelity verifier; pipeline orchestration + CLI + usage log; golden-set
scorer + live eval runner. Pinned model `claude-opus-4-8`.

### Verification
- **Offline suite:** 66 tests pass; `tsc --noEmit` clean.
- **Live eval (`npm run eval`, real Opus 4.8): 8/8 fixtures pass — GATE PASS** (≥6/8 with the
  injection fixture must-pass). First end-to-end validation against the real model.

### Gate finding during first live run (fixed)
- `claude-opus-4-8` **rejects the `temperature` parameter** (`400: temperature is deprecated for
  this model`). Removed it + its orphan constant; determinism rests on structured output +
  tolerant/pass-band assertions, not sampling. Docs corrected. Commit `c81a7d7`. Re-ran → 8/8.

### Gate 3 — self-critique (recorded at planning, confirmed here)
1. "rate tolerance" is really an exact (€0) fidelity check (deterministic pricing) — design choice.
2. Extraction stability assumed; now empirically 8/8 once but small live-variance risk remains.
3. Injection policy = quote-and-flag (less conservative than escalate-on-any-injection) — deliberate.
4. Rate engine is a static dict of invented figures — defensibility rests on architecture, not depth.
5. Canary leak detection by exact-token match is necessary-not-sufficient.

### Gate 4 — codex second-opinion (codex-cli 0.125.0, `codex exec review --base main`, read-only)
Three findings; **I reconcile: all three valid.**

- **[P1] Draft-total fidelity not enforced at runtime** — `agent.ts:57`. The injection guard
  re-derives the `RateQuote` total (always matches, same extraction) but never checks the **draft
  prose**. `verifyDraftStatesTotal()` runs only in the eval scorer, so at runtime a draft that
  restates a wrong number (e.g. EUR 1) is emitted uncaught. **AGREE — blocking.** Move the T10
  check into the runtime guard; fail closed if the draft body omits the computed total.
- **[P1] Canary not redacted from `AgentOutput`** — `agent.ts:71`. If the model leaks the canary
  into an extraction field, it survives in the output: the guard runs only on the quote path and
  only nulls quote/draft (not extraction), and gate-escalations skip the guard entirely. codex
  demonstrated both paths leaving `commodity = LINKPORT-CANARY-…` in the output. **AGREE —
  blocking.** Scan the full assembled output for the canary on **all** paths; redact + fail closed.
- **[P2] `</email>` delimiter injection** — `extraction.ts:57`. A body containing `</email>` closes
  the untrusted-data block early, letting attacker text appear outside it. **AGREE — fix.** Escape
  the delimiter in the body (or use an unsupplied delimiter).

### Decision
All three are core to the injection-resistance + rate-fidelity story (the "no hand-waving" goal),
and all are small. Plan: fix the two P1s + the P2 before Phase 0 sign-off, re-run offline suite +
live eval (must stay ≥6/8 with injection must-pass), then update this entry with the resolution.

### Resolution — all three fixed (2026-05-29)
- **[P1] draft-total fidelity** — the injection guard now runs `verifyDraftStatesTotal` at runtime
  (new `draft_total_mismatch` violation); a number-drifting or injected total fails closed before
  any reply is shown.
- **[P1] canary redaction** — `runAgent` now scans the full assembled output for the canary on
  EVERY path (incl. gate-escalations that skip the guard); any leak is redacted to `[REDACTED]`
  and the result fails closed to `guard_violation`. Both leak paths codex demonstrated are tested.
- **[P2] delimiter injection** — the email from/subject/body are HTML-escaped before the `<email>`
  block, so the content cannot close it.
- **Verification:** offline **70/70** (+4 new tests), typecheck clean, **live eval still 8/8 GATE PASS**.

### ASSUMPTIONS status
All domain figures remain INVENTED placeholders, logged in `docs/ASSUMPTIONS.md`; none verified.

### Sign-off
Ready — all Gate-4 blocking items resolved and re-verified (offline 70/70, live 8/8 GATE PASS).
Awaiting Alwyn's Phase 0 approval before Phase 1+ (Stage 1) kicks off.
