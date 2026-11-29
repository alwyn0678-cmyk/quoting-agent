# Dashboard redesign — direction C "Adaptive" (2026-11-29)

**Why:** the reviewer dashboard (`apps/web`) is the real product: forwarders run their quote desk in it. It is
functional but looks like an internal tool, and it is now visibly a different brand from the public demo. The owner
wants "serious top-level dashboard quality and design", then to test it end to end.
**Mockups (the visual contract):** `/private/tmp/claude-501/dashboard-mockups/C-adaptive/` (review + rates, light,
dark, 390 px), with A's labelled sidebar (`A-light-premium/review.html`) collapsible to C's icon rail.
**Owner decisions (2026-11-29):** direction C with A's sidebar; light/dark/auto; rate-import diffs show **% change and
the cell only — never buy amounts** in the browser.

## Design system
One semantic token set with two values: the demo's warm paper (light) and a warm graphite (dark), switched by
Light / Dark / Auto (system) and remembered per browser. Geist for UI, Newsreader (the demo's display cut) for page
titles and money totals only, tabular numerals, one teal accent, hairline borders, no glass blur. Every text pair
≥ 4.5:1 in both themes (tested from the tokens). Self-hosted fonts.

## Stage 1 — shell + quote review (the heart)
1. Shell: labelled sidebar (Inbox · Quotations · Archive · Rates · Usage · Settings, counts), collapsible to an icon
   rail; tenant name; signed-in user with role; agent status; theme switch.
2. One review screen: list on the left (Needs you / Escalated, filters All · Awaiting · Escalated · Flagged, counts),
   the selected request on the right — status, the 7-step run timeline (Email → Extraction → Checks → Pricing →
   Guard → Reply → You) from recorded facts, the injection banner when flagged ("demanded" figure only when a
   deterministic source states it — otherwise the banner without a figure), the email (untrusted, fenced) with
   **verbatim-only** links from extracted fields to the email's words (same rule as the demo's brushing: exact
   substring, word boundaries, never fuzzy), the fields with confidence vs threshold, the quotation table (options,
   transit, valid until, all-in total; Lowest/Fastest labels derived from the figures), and the **send dock**: exactly
   what will be sent (to, subject, body as rendered), "bound to this draft" (the approval fingerprint), Approve and
   send. Escalations show their named reason. Keyboard: J/K move, A approve (same server action + fingerprint),
   R receipt, Esc, `/` or ⌘K search. Phone (390 px): list → detail with a sticky approve bar.
3. **Receipt drawer** per quote line: rate line, source (file › lane › carrier › equipment), snapshot + validity,
   FX rate + source/date, guard result, who activated the snapshot — **no buy amount, margin or cost** ever reaches
   the browser. Needs a new tenant-scoped, role-checked SECURITY DEFINER read RPC (migration 0041) over
   `quote_internals` that returns provenance only; a SQL proof that it never returns an amount column and refuses
   other tenants.
4. Run facts the timeline needs (extraction confidence + threshold, gate outcome, options priced/presented, guard lines
   + FX checked, model calls, prompt version, reply language) exposed read-only to the request view (0041 if needed).

## Stage 2 — the rest
5. Rate import review in C's design: reconciliation equation + row ribbon, per-warning acknowledgement gating
   Activate, lane coverage, supersedes; the **diff shows Δ% and the source cell only** — the server computes Δ%, and
   the browser payload carries no buy amount (proved by a test over the RPC/view output).
6. Snapshots, Archive, Usage, Settings (owner editing as today, restyled), login and error/empty states in the system.

## Stage 3 — Overview home (owner choice 2026-11-29: "massive upgrades")
7. The landing page after sign-in: KPIs from live data only — requests today / this week, awaiting review, quoted vs
   escalated, median time-to-quote (received → draft ready) and time-to-approval, escalation reasons breakdown,
   injections flagged, AI spend (from `audit_log` cost rows), quotes by mode — with charts (hand-built SVG or a tiny
   library; accessible; tabular figures; light/dark), period switch (7 / 30 / 90 days). Aggregates come from a
   tenant-scoped, role-checked read RPC; no client-side aggregation of raw rows; empty states that say why.

## Stage 4 — Customers & search
8. Customers: every sender (address and domain), their requests and quotes, last contact, quoted/escalated counts,
   language; a customer page with their history. Derived from stored requests (no new data capture).
9. Search (⌘K / `/`): instant, tenant-scoped search across requests (subject, sender, lane), quotes and customers,
   via a role-checked RPC (Postgres full text or trigram); keyboard-complete results.

## Stage 5 — Team, alerts & activity
10. Team (owner): list members and roles; change a role through an owner-only, audited RPC (viewer/reviewer/owner;
    an owner cannot demote the last owner); invitations recorded in the database and fulfilled without a service key
    in the browser or the web server. **Owner decision (2026-11-29): a Supabase Edge Function** — the dashboard
    calls it with the owner's own session JWT; the function verifies the caller is an owner of that tenant
    (through a role-checked RPC, never a client-supplied tenant), records the invitation, and calls the Auth admin
    invite with the platform-provided service role that exists only inside the function. Idempotent per
    (tenant, email); rate-limited; audited; revocable; the invite email lands the new member with the chosen role.
11. Live updates: new and changed requests appear without reload (Supabase Realtime under RLS) with an in-app
    notification; optional browser notification after the user opts in.
12. Alerts: rate snapshots expiring within N days (setting), stale FX/fuel (when P3a-2/3 land), escalations waiting
    longer than a threshold.
13. Activity: a tenant-scoped timeline of audit events (who did what, when) with filters; read via a role-checked RPC.

## Constraints
Invariants unchanged (CLAUDE.md): code owns every number; untrusted text fenced (email shown as data, never as
HTML); tenant identity from auth + RLS; approvals bound to the fingerprint; fail closed. No new client-side trust:
every new read is a role-checked RPC/RLS-protected view. Viewers see everything read-only (no Approve/Activate/
Re-run/Archive). No invented figures in UI copy. Accessibility: keyboard-complete, focus-visible, ≥ 24 px targets,
reduced motion, forced colors, no over-announcing live regions. Performance: no heavy client libraries; RSC where
possible.

## Acceptance criteria (each a test or scripted check)
1. Token contrast ≥ 4.5:1 for every text pair in light and dark (unit test).
2. Field↔email links: every marked span is a verbatim substring with word boundaries; non-verbatim fields unmarked.
3. Receipt RPC: returns provenance for the caller's tenant only, refuses viewers of other tenants, returns no amount /
   margin / cost column (SQL proof + a test over its JSON).
4. Approve from the review screen and from the `A` key uses the same server action and fingerprint; a viewer has no
   approve control and the RPC refuses (existing proofs stay).
5. Rate diff payload contains no buy amount; Δ% computed server-side (test).
6. Theme: light/dark/auto persists; no flash of the wrong theme on load (scripted check).
7. Layout at 390 / 1024 / 1440: no horizontal page scroll; keyboard flow works (scripted).
8. Existing gates stay green: root vitest, three typechecks, web production build, SQL proofs on a fresh local stack,
   `eval:replay` 85/85, `eval:ingest`, `eval:ingest-e2e`, `eval:live-settings`, `npm run trial` end to end.

## Out of scope
New pipeline behaviour (no new model calls, no new data captured beyond exposing what is stored), injected-span
extraction (the flag stays boolean until a deterministic detector exists), Outlook connection (separate step).
