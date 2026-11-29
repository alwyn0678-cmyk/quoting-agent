# Deploying dashboard Stage 3 — the Overview home and the company time zone (migration 0043)

For the owner. Applies to the hosted Supabase project and the dashboard (Vercel). The worker (Trigger.dev), the rates
CLI and the ingest path are unaffected: the worker reads named settings columns (not the time zone), and nothing else
reads what 0043 changes.

**What 0043 does** (one file, after 0042).
- **The Overview's read.** `overview_kpis(p_days)`: any role of the caller's own company reads it (no session `QA401`,
  no company role `QA403`; it takes no tenant or request id, so another company's rows cannot be named), for 7, 30 or 90
  days (anything else `22023`). It returns **aggregates only** — requests per day, the outcome split, the median time to
  quote and to approval, escalation reasons, injections, quotes by mode, the AI spend per day with the stored caps, the
  six requests that have waited longest (id, subject, times, mode, flag) — never a sender address field, a body or a
  quote amount. Its body, `overview_kpis_at(tenant, days, now)`, has no API role. The previous period counts only what
  had happened by its end. Four indexes by company and time: `quote_requests_tenant_created`, `quote_requests_awaiting`,
  `audit_log_overview_facts`, `audit_log_overview_spend`.
- **The company time zone** (owner decision). `company_settings.time_zone`, an IANA name the database knows: **UTC** for
  every company by default; the seeded **Linkport** row is moved to **Europe/Amsterdam** as a new settings version
  written by no session (the history shows it as "the system"). The Overview counts its days, today and the month in it.
  It is the **thirteenth key of the settings document**: `company_settings_problems` now requires and checks it (0040's
  check is kept, renamed `company_settings_problems_0040`, for the other twelve), `company_settings_doc` returns it and
  `update_company_settings` (restated from 0040, plus that one column) stores it — versioned, in the history, audited.
  ASSUMPTIONS Q13–Q17.

**What changes for users.** Signing in now lands on the **Overview** (`/`); the inbox moves to **`/inbox`**, one click
away in the sidebar. An inbox link from before (`/?sel=…`, `/?f=…`) is forwarded to `/inbox` with its query. The owner
sets the company's time zone at the top of **Settings**.

## Choose an order
`update_company_settings` now takes the thirteen-key document, so each dashboard only saves Settings against its own
database version. Either order has a short window in which **saving Settings** is refused (nothing is written wrongly);
everything else works.

| Order | During the window | Ends when |
|---|---|---|
| **Recommended: 0043 first, then the dashboard at once** | The running dashboard's Settings save is refused ("missing setting time_zone" — the page says the database refused the settings). Its pages never call the new read. | the new dashboard is promoted (a build and a promote) |
| Dashboard first, then 0043 | The Overview shows "The overview could not be read" (never zeros); its Settings save is refused ("unknown setting time_zone"). The inbox and every other page work. | 0043 is applied (seconds) |

Recommended is safer: an owner rarely saves Settings in the few minutes of a promote, while the Overview is everyone's
landing page.

## Apply (recommended order)
1. **Back up** the database (Supabase dashboard → Database → Backups).
2. **Apply `supabase/migrations/0043_overview_kpis.sql`** as the owner, as one file:
   `scripts/db.sh supabase/migrations/0043_overview_kpis.sql`.
   Building the indexes briefly holds writes on `quote_requests` and `audit_log` (seconds at today's sizes). On a large
   database, create the four indexes first with `create index concurrently` (outside a transaction, same names and
   definitions as the file); the file's `create index if not exists` then skips them.
3. **Check it landed** (read-only, in the Supabase SQL editor):
   ```sql
   select to_regprocedure('public.overview_kpis(integer)') is not null as overview_rpc,
          has_function_privilege('authenticated', 'public.overview_kpis(integer)', 'EXECUTE') as members_read,
          not has_function_privilege('anon', 'public.overview_kpis(integer)', 'EXECUTE') as anon_refused,
          not has_function_privilege('authenticated', 'public.overview_kpis_at(uuid, integer, timestamptz)', 'EXECUTE') as body_internal,
          (select count(*) from pg_indexes where schemaname = 'public' and indexname in
             ('quote_requests_tenant_created', 'quote_requests_awaiting', 'audit_log_overview_facts', 'audit_log_overview_spend')) = 4 as indexes,
          (select bool_and(cardinality(public.company_settings_problems(public.company_settings_doc(s))) = 0) from public.company_settings s) as settings_valid,
          coalesce((select time_zone = 'Europe/Amsterdam' from public.company_settings
                     where tenant_id = '11111111-1111-4111-8111-111111111111'), true) as linkport_amsterdam;
   ```
   All seven must be `true`.
4. **Build and promote the dashboard** of this release on Vercel, straight after.

## After deploying
- Sign in: you land on the Overview. The period switch (7 / 30 / 90 days) changes the URL (`/?period=7d`); Back works.
  The page names the company's zone ("Calendar days in Europe/Amsterdam").
- Each chart has "Show as a table"; each day is reachable with Tab and the arrow keys; Escape hides a tooltip.
- A comparison with the previous period appears only when that period has data and was fully recorded; on a new
  company the tiles say "Nothing in the previous 30 days to compare".
- Settings → **Company → Time zone**: type to search (common zones first); the field shows the local time there. Saving a
  new zone is a new version in the history and an audit row; an unknown zone is refused on the field and by the database.
- The spend caps from Settings appear as a reference (the daily cap on the chart, the monthly cap as a meter); nothing
  enforces them yet.
- A viewer sees the same Overview ("Awaiting review" instead of "Awaiting you") and Settings read-only.

## Roll back
Redeploy the previous dashboard (the inbox is back at `/`; a bookmarked `/inbox` link then shows "Page not found"). Then
restore 0040's settings functions and drop what 0043 added — the previous dashboard saves twelve keys:
```sql
-- 1. re-apply from 0040_company_settings_roles.sql: company_settings_doc and update_company_settings (as 0040 wrote them)
-- 2. then:
drop function if exists public.company_settings_problems(jsonb);
alter function public.company_settings_problems_0040(jsonb) rename to company_settings_problems;
drop function if exists public.company_time_zone_ok(text);
alter table public.company_settings drop column if exists time_zone;
drop function if exists public.overview_kpis(int);
drop function if exists public.overview_kpis_at(uuid, int, timestamptz);
drop index if exists public.quote_requests_tenant_created, public.quote_requests_awaiting,
  public.audit_log_overview_facts, public.audit_log_overview_spend;
```
The history keeps the versions written while 0043 was live (with their `time_zone` key); they stay readable.

## Proof
`supabase/tests/dash_overview_kpis.sql` (every key allowlisted, no address field, body or quote total in the output, a
hand-built fixture's counts, medians and spend sums, the like-for-like previous period and its maturity rule, the
oldest-ready order, bad data left out, the time zone — 23:30 UTC in Amsterdam, the 2026 DST days, the local month — a
viewer reads the same as a reviewer, another company reads only its own figures and coverage, no company / no session /
anon / an invalid period refused, and 14 mutation runs), `dash_overview_perf.sql` (50,000 requests: each period well
under 300 ms), `p3a_company_settings.sql` (the time zone's defaults, refusals on every path and the owner's audited
save); matrix `hardening_function_privileges.sql`. Run them on a local stack with `bash scripts/db-test-local.sh` —
never against the hosted project.
