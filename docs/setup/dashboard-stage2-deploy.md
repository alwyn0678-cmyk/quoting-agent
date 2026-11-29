# Deploying dashboard Stage 2 — amount-free rate reads (migration 0042)

For the owner. Applies to the hosted Supabase project and the dashboard (Vercel). **Order matters:** apply 0042 to
the hosted database and deploy the dashboard of the same release together — the new Rates pages read only the 0042
RPCs, and 0042 takes away the direct table reads the previous dashboard's Rates pages use. The worker (Trigger.dev),
the rates CLI and the ingest path are unaffected (they read as `service_role`, which keeps its reads).

**Migration order: 0041 → 0042**, as one file with `scripts/db.sh`. 0042 adds four read RPCs for the browser —
`rate_import_list`, `rate_import_report`, `rate_snapshot_list`, `rate_imports_pending` — that are tenant-scoped,
role-checked (any role of the tenant reads; no session `QA401`, no company `QA403`, another tenant's import `QA404`)
and return **no amount**: the diff carries the database's Δ% (one decimal, half away from zero) and the source
cell only; issue messages are never returned. It then **revokes `SELECT` on `rate_mappings`, `rate_imports` and
`tariff_snapshots` from `authenticated`** (their jsonb holds buy rates) and the browser's `EXECUTE` on the 0037
computed columns. ASSUMPTIONS Q1 and Q6–Q9 record every rule.

## Apply
1. **Back up** the database (Supabase dashboard → Database → Backups).
2. **Apply `supabase/migrations/0042_rate_reads_without_amounts.sql`** as the owner, as one file:
   `scripts/db.sh supabase/migrations/0042_rate_reads_without_amounts.sql`.
3. **Check it landed** (read-only, in the Supabase SQL editor):
   ```sql
   select to_regprocedure('public.rate_import_report(uuid, integer)') is not null as report_rpc,
          to_regprocedure('public.rate_import_list(timestamptz, uuid, timestamptz, uuid, integer)') is not null as list_rpc,
          to_regprocedure('public.rate_snapshot_list(integer)') is not null as snapshots_rpc,
          to_regprocedure('public.rate_imports_pending()') is not null as pending_rpc,
          not has_table_privilege('authenticated', 'public.rate_imports', 'SELECT') as imports_closed,
          not has_table_privilege('authenticated', 'public.tariff_snapshots', 'SELECT') as snapshots_closed,
          not has_table_privilege('authenticated', 'public.rate_mappings', 'SELECT') as mappings_closed,
          has_table_privilege('service_role', 'public.tariff_snapshots', 'SELECT') as worker_reads;
   ```
   All eight must be `true`.
4. **Deploy the dashboard** of the same release (Vercel). Until it is deployed, the previous dashboard's Rates
   pages show an error (they read the tables directly); the inbox, quotations, settings and usage are unaffected.

## After deploying
- Open **Rates**: the list, an import's review and **Snapshots** load; a changed rate reads as `+5.3%` and its
  cell, never as an amount. The sidebar counts the imports awaiting a decision.
- A viewer sees the same report with no acknowledge, activate or reject control (the RPCs refuse a viewer anyway).
- `evals/live-rates.ts` now reads snapshot provenance as the worker (a browser session can no longer).

## Roll back
Re-grant the reads and keep the RPCs (they are harmless without a caller):
```sql
grant select on table public.rate_mappings, public.rate_imports, public.tariff_snapshots to authenticated;
grant execute on function public.import_blocking_count(public.rate_imports), public.import_warning_count(public.rate_imports),
  public.import_tariff_heads(public.rate_imports) to authenticated;
```
and redeploy the previous dashboard. That re-exposes buy amounts to tenant members (ASSUMPTIONS Q1), so only as a
stop-gap.

## Proof
`supabase/tests/dash_rate_reads.sql` (no money key at any depth, a value scan for every fixture amount and
message, server Δ% and rounding, tenant scope, viewer reads, anon refused, and a mutation run per guard);
matrices `hardening_table_privileges.sql` and `hardening_function_privileges.sql`; `p2a_rate_rls.sql` (no direct
read for any signed-in user). Run them on a local stack with `bash scripts/db-test-local.sh` — never against the
hosted project.
