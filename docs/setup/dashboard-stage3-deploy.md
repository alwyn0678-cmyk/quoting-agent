# Deploying dashboard Stage 3 — the Overview home (migration 0043)

For the owner. Applies to the hosted Supabase project and the dashboard (Vercel). The worker (Trigger.dev), the rates
CLI and the ingest path are unaffected: 0043 adds one read and four indexes, and changes no existing function, table
or grant.

**What 0043 does** (one file, after 0042). One read RPC for the browser, `overview_kpis(p_days)`: any role of the
caller's own company reads it (no session `QA401`, no company role `QA403`; it takes no tenant or request id, so
another company's rows cannot be named), for 7, 30 or 90 days (anything else `22023`). It returns **aggregates only**
— requests per UTC day, the outcome split, the median time to quote and to approval, escalation reasons, injections,
quotes by mode, the AI spend per day with the stored caps, the six oldest requests awaiting review (id, subject, times,
mode, flag) — never a sender address, a body or a quote amount. Days are UTC (no company time zone is stored). It
also adds four indexes by company and time: `quote_requests_tenant_created`, `quote_requests_awaiting`,
`audit_log_overview_facts`, `audit_log_overview_spend`. ASSUMPTIONS Q13–Q17.

**What changes for users.** Signing in now lands on the **Overview** (`/`); the inbox moves to **`/inbox`**, one click
away in the sidebar. An inbox link from before (`/?sel=…`, `/?f=…`) is forwarded to `/inbox` with its query.

## Choose an order
0043 is additive, so the recommended order has no window at all.

| Order | During the window | Ends when |
|---|---|---|
| **Recommended: 0043 first, then the dashboard** | None. The running dashboard never calls the new read; the indexes only speed up reads. | — |
| Dashboard first, then 0043 | The Overview shows "The overview could not be read" (it never shows zeros); the inbox (one click away), every other page, approvals and rate imports work. | 0043 is applied (seconds) |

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
          not has_function_privilege('service_role', 'public.overview_kpis(integer)', 'EXECUTE') as worker_not_needed,
          (select count(*) from pg_indexes where schemaname = 'public' and indexname in
             ('quote_requests_tenant_created', 'quote_requests_awaiting', 'audit_log_overview_facts', 'audit_log_overview_spend')) = 4 as indexes;
   ```
   All five must be `true`.
4. **Build and promote the dashboard** of this release on Vercel.

## After deploying
- Sign in: you land on the Overview. The period switch (7 / 30 / 90 days) changes the URL (`/?period=7d`); Back works.
- Each chart has "Show as a table"; each day is reachable with Tab and the arrow keys.
- A comparison with the previous period appears only when that period has data and was fully recorded; on a new
  company the tiles say "Nothing in the previous 30 days to compare".
- The spend caps from Settings appear as a reference (the daily cap on the chart, the monthly cap as a meter); nothing
  enforces them yet.
- A viewer sees the same Overview ("Awaiting review" instead of "Awaiting you").

## Roll back
Redeploy the previous dashboard (the inbox is back at `/`; a bookmarked `/inbox` link then shows "Page not found").
The RPC and the indexes are harmless without a caller and can stay; to remove them:
```sql
drop function if exists public.overview_kpis(int);
drop index if exists public.quote_requests_tenant_created, public.quote_requests_awaiting,
  public.audit_log_overview_facts, public.audit_log_overview_spend;
```

## Proof
`supabase/tests/dash_overview_kpis.sql` (every key allowlisted, no address, body or quote total in the output, a
hand-built fixture's counts, medians and spend sums, the like-for-like previous period, a viewer reads the same as a
reviewer, another company reads only its own figures, no company / no session / anon / an invalid period refused, and
a mutation run per guard), `dash_overview_perf.sql` (50,000 requests: each period well under 300 ms); matrix
`hardening_function_privileges.sql`. Run them on a local stack with `bash scripts/db-test-local.sh` — never against the
hosted project.
