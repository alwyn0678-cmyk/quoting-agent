# Deploying P2a rate ingestion (migrations 0036 → 0037 → 0038 → 0039)

For the owner. Applies to the hosted Supabase project and the Trigger.dev worker. **Order matters:**
apply 0036 to the hosted database before any code that reads tariff snapshots runs there, and 0039
before the worker or the CLI of the same release.

**Migration order: 0036 → 0037 → 0038 → 0039**, each as one file with `scripts/db.sh`, never skipping
one: 0037 (the Rates page's read path) reads 0036's tables; 0038 (the P2a review fixes) replaces 0036's
`create_rate_import` / `activate_rate_import` and adds columns to its tables; 0039 (the P2a final review)
replaces them again, adds the diff base and the canonical hash, and drops and recreates
`get_tariff_snapshots` with two more columns.

From P2a B2 on, every hosted quote run (`run-request` on Trigger.dev, `npm run poll:once`,
`npm run ingest`) calls `get_tariff_snapshots` next to `get_rate_card`. If 0036 is not on the database
yet, PostgREST answers "function not found" (`PGRST202`): the snapshot source then logs one structured
warning (`canonical_tariffs_unavailable`) and returns no snapshots, so FCL keeps pricing from the legacy
rate cards and other modes get the engine's own "no rate" reason (ASSUMPTIONS N16). Any other database
error is still an infrastructure fault: the run is retried and then marked `error`. Seeing that warning
in the worker's logs means 0036 is missing — apply the migrations.

The worker of this release checks each snapshot's `canonical_hash` (0039, ASSUMPTIONS N19). On a
database with 0036–0038 but not 0039 that column is missing, so every activated snapshot escalates
`tariff_config_error` (fail closed) until 0039 is applied. The CLI's `--upload` of this release needs
0039 too (`get_mapping_active_snapshots`, the diff base).

## Apply
1. **Back up** the database (Supabase dashboard → Database → Backups).
2. **Apply `supabase/migrations/0036_rate_ingestion.sql`.** Run it as the owner, as one file, with
   `scripts/db.sh supabase/migrations/0036_rate_ingestion.sql`. It only adds things: three tables with their
   policies and freeze triggers, and four functions (`create_rate_import`, `activate_rate_import`,
   `reject_rate_import`, `get_tariff_snapshots`). No existing table or function changes.
   Then apply `supabase/migrations/0037_rate_import_read.sql`, `supabase/migrations/0038_rate_ingestion_fixes.sql`
   and `supabase/migrations/0039_rate_ingestion_diff_base.sql` the same way, in that order.
3. **Check it landed** (read-only, in the Supabase SQL editor):
   ```sql
   select to_regclass('public.tariff_snapshots') is not null as snapshots,
          to_regprocedure('public.get_tariff_snapshots(uuid, text, date)') is not null as reader,
          to_regprocedure('public.activate_rate_import(uuid, text[], date)') is not null as activation,
          to_regprocedure('public.import_tariff_heads(public.rate_imports)') is not null as read_path_0037,
          to_regprocedure('public.create_rate_import(uuid, text, text, text, int, jsonb, text, jsonb, jsonb, jsonb, jsonb, text, jsonb)')
            is not null as fixes_0038,
          to_regprocedure('public.get_mapping_active_snapshots(uuid, text)') is not null
            and to_regprocedure('public.create_rate_import(uuid, text, text, text, int, jsonb, text, jsonb, jsonb, jsonb, jsonb, text, jsonb, jsonb)')
            is not null as diff_base_0039;
   ```
   All six must be `true`.
4. **Only then deploy the worker** (`cd packages/trigger && npm run deploy`) and use the new
   `poll:once` / `ingest` and the CLI's `--upload`.

## After deploying
- With no snapshot activated, hosted pricing is unchanged: the legacy cards price as before, and every
  other mode gets the engine's own "no rate" reason.
- A snapshot comes only from a reviewer's activation: `activate_rate_import`, called by a signed-in
  user of the tenant (the dashboard's Activate). The CLI and the worker have no activation path, and the
  service key cannot call `activate_rate_import` directly. It can, however, mint a "reviewer" through
  the GoTrue admin API and activate as that user (ASSUMPTIONS J1/J2), so the service key stays with the
  owner until P3's least-privilege worker role.
- Until P3 adds per-tenant settings, the hosted tenant prices with its legacy settings: EUR, no margin
  rules, no FX, no diesel index (ASSUMPTIONS N9). So hosted air and road quote only from SELL
  snapshots in EUR without a diesel floater. Any other snapshot escalates with its named reason.
- `npm run eval:live-rates` is the end-to-end check. Run it against the **local** stack: on the hosted
  project its per-run tenants, imports, snapshots and audit rows stay, because evidence cannot be
  deleted.
