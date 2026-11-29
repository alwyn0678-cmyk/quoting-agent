# Deploying dashboard Stage 2 — amount-free rate reads (migration 0042)

For the owner. Applies to the hosted Supabase project and the dashboard (Vercel). The worker (Trigger.dev), the rates
CLI and the ingest path are unaffected: they read as `service_role`, which keeps its reads.

**What 0042 does** (one file, after 0041). Four read RPCs for the browser — `rate_import_list`, `rate_import_report`,
`rate_snapshot_list`, `rate_imports_pending` — tenant-scoped and role-checked (any role of the tenant reads; no
session `QA401`, no company `QA403`, another tenant's import `QA404`) that return **no amount**: the diff carries the
database's Δ% (one decimal, half away from zero) and the source cell only, pages through the server by bucket, and
issue messages are never returned. It **revokes `SELECT` on `rate_mappings`, `rate_imports` and `tariff_snapshots`
from `authenticated`** (their jsonb holds buy rates) and the browser's `EXECUTE` on the 0037 computed columns. It adds
`rate_import_summaries` (one row per import, written by a trigger on insert and **backfilled for every existing import**
by the migration) so the imports list never walks a sheet's lines. It also **redefines three live functions**:
`activate_rate_import` and `reject_rate_import` (the audit row and the return value no longer carry the diff hash or a
snapshot's content / canonical hash — the import row keeps the full record) and `request_provenance` (a receipt line
no longer carries its tariff's `content_hash`; each snapshot carries its id). ASSUMPTIONS Q1 and Q6–Q12.

## Choose an order
Either order has a short window in which part of the dashboard does not work; nothing is written wrongly in either.

| Order | During the window | Ends when |
|---|---|---|
| **Recommended: dashboard first, then 0042 at once** | The new Rates pages (imports, an import's review, snapshots) show an error: the RPCs they call do not exist yet. The sidebar shows no Rates count. Activating and rejecting wait too (they live on those pages; the action reads the report first). Everything else works, including receipts (the new parser accepts the old `request_provenance` output and drops its `content_hash`). | 0042 is applied (minutes) |
| 0042 first, then the dashboard | The previous dashboard's Rates pages show an error (their direct table reads are refused). Its receipt drawer shows no lines: its parser requires the `content_hash` that `request_provenance` no longer returns. | the new dashboard is promoted (a build and a promote) |

The recommended order is shorter because applying a migration takes seconds once the build is live, while a build
and a promote take minutes.

## Apply (recommended order)
1. **Back up** the database (Supabase dashboard → Database → Backups).
2. **Build and promote the dashboard** of this release on Vercel. Do not wait between this and step 3.
3. **Apply `supabase/migrations/0042_rate_reads_without_amounts.sql`** as the owner, as one file:
   `scripts/db.sh supabase/migrations/0042_rate_reads_without_amounts.sql`.
4. **Check it landed** (read-only, in the Supabase SQL editor):
   ```sql
   select to_regprocedure('public.rate_import_report(uuid, text, integer, integer, integer)') is not null as report_rpc,
          to_regprocedure('public.rate_import_list(timestamptz, uuid, timestamptz, uuid, integer)') is not null as list_rpc,
          to_regprocedure('public.rate_snapshot_list(integer)') is not null as snapshots_rpc,
          to_regprocedure('public.rate_imports_pending()') is not null as pending_rpc,
          not has_table_privilege('authenticated', 'public.rate_imports', 'SELECT') as imports_closed,
          not has_table_privilege('authenticated', 'public.tariff_snapshots', 'SELECT') as snapshots_closed,
          not has_table_privilege('authenticated', 'public.rate_mappings', 'SELECT') as mappings_closed,
          has_table_privilege('service_role', 'public.tariff_snapshots', 'SELECT') as worker_reads,
          (select count(*) from public.rate_imports i
            where not exists (select 1 from public.rate_import_summaries m where m.import_id = i.id)) = 0 as every_import_summarised;
   ```
   All nine must be `true`.

For the other order, swap steps 2 and 3.

## After deploying
- Open **Rates**: the list, an import's review and **Snapshots** load; a changed rate reads as `+5.3%` and its cell,
  never as an amount; the diff's buckets (changed, added, removed, validity only) each page through every row.
- A viewer sees the same report with no acknowledge, activate or reject control (the RPCs refuse a viewer anyway).
- A receipt names its tariff, version and snapshot, no hash.
- Audit rows written before 0042 keep what they recorded (the audit log is append-only); rows written from now on name
  the import, not its hashes.
- `evals/live-rates.ts` reads snapshot provenance and the full activation record as the worker.

## Roll back
Re-grant the reads (the RPCs and the summary table are harmless without a caller):
```sql
grant select on table public.rate_mappings, public.rate_imports, public.tariff_snapshots to authenticated;
grant execute on function public.import_blocking_count(public.rate_imports), public.import_warning_count(public.rate_imports),
  public.import_tariff_heads(public.rate_imports) to authenticated;
```
and redeploy the previous dashboard. Its receipt drawer also needs `request_provenance` as 0041 defined it: re-apply that
function from `0041_request_provenance.sql`. The restated `activate_rate_import` / `reject_rate_import` can stay (they
only write less to the audit row). Re-granting re-exposes buy amounts to tenant members (ASSUMPTIONS Q1), so only as a
stop-gap.

## Proof
`supabase/tests/dash_rate_reads.sql` (no money key at any depth, a value scan for every fixture amount and message,
server Δ% and rounding, paging by bucket, the lane cap, tenant scope against another tenant's colliding snapshots,
viewer reads, anon refused, no hash in the report / the activation's return / the audit rows, and a mutation run per
guard), `dash_rate_list_perf.sql` (60 imports × 5,000 lines, well under 300 ms), `dash_request_provenance.sql`;
matrices `hardening_table_privileges.sql` and `hardening_function_privileges.sql`; `p2a_rate_rls.sql` (no direct read for
any signed-in user). Run them on a local stack with `bash scripts/db-test-local.sh` — never against the hosted project.
