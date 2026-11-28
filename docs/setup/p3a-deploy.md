# Deploying P3a company settings and roles (migration 0040)

For the owner. Applies to the hosted Supabase project, the Trigger.dev worker and the dashboard. **Order
matters:** apply 0040 to the hosted database before the worker or the dashboard of the same release.

**Migration order: 0039 → 0040**, as one file with `scripts/db.sh`. 0040 adds the `owner | reviewer | viewer`
role to every profile (each existing one becomes `reviewer`), the `company_settings` table with one row per
tenant (its defaults mirror today's hosted configuration: EUR, every reply language with English first, no
terms reference, no carrier named, 14 days' validity, no margin rules), the append-only
`company_settings_history`, the owner's `update_company_settings`, and restates `approve_request`,
`activate_rate_import` and `reject_rate_import` with a role check: a viewer is refused with `QA403`.
ASSUMPTIONS section P lists every rule.

## Apply
1. **Back up** the database (Supabase dashboard → Database → Backups).
2. **Apply `supabase/migrations/0040_company_settings_roles.sql`** as the owner, as one file:
   `scripts/db.sh supabase/migrations/0040_company_settings_roles.sql`. Every tenant that exists gets its
   settings row at version 1, recorded in the history with no actor (the migration).
3. **Check it landed** (read-only, in the Supabase SQL editor):
   ```sql
   select to_regclass('public.company_settings') is not null as settings,
          to_regclass('public.company_settings_history') is not null as history,
          to_regprocedure('public.update_company_settings(jsonb, int)') is not null as owner_rpc,
          (select count(*) from public.tenants t
            where not exists (select 1 from public.company_settings s where s.tenant_id = t.id)) = 0 as every_tenant_has_settings,
          (select count(*) from public.profiles where role is null) = 0 as every_profile_has_a_role;
   ```
   All five must be `true`.
4. **Set the first owner** (below), then deploy the worker and the dashboard.

From this release every hosted quote run (`run-request` on Trigger.dev, `npm run poll:once`, `npm run ingest`)
reads the tenant's `company_settings` row when it starts. On a database without 0040 there is no row: every
hosted quote then escalates `tariff_config_error` ("has no company_settings row — apply migration 0040"),
fail closed, never priced on defaults. Apply 0040 first.

## After deploying
- Nothing changes until the owner edits the settings: the defaults are today's configuration, and a quote
  priced from them is byte-identical to one priced before (`settings.test.ts`, `eval:live-settings` §1).
- What the next quote uses after an edit: quote currency, margin rules, quote validity days, terms
  reference, reply languages (a language the company does not answer in gets the first one) and which
  carriers replies name (ASSUMPTIONS P8–P10). The run reads the settings when it starts, so an edit applies
  from the next run.
- Stored but not used yet: FX source, fuel sources, LLM caps, the LLM switch and the retention policy.
  P3a-2 (live FX), P3a-3 (fuel index), P3a-5 (spend cap) and P3b (purge) read them. Until P3a-2 there is
  still no FX snapshot, so a tariff in another currency than the quote currency escalates as before
  (ASSUMPTIONS N9, P11).
- Margin rules are shape-checked by the database and fully checked by the worker when a quote is priced: a
  rule the core loader refuses (e.g. a markup above 1,000 %) escalates every quote with
  `tariff_config_error` naming the rule until the owner fixes it. The Settings page checks both before saving.
- The dashboard shows each account's role under its address. A viewer gets the same pages without Approve,
  Activate, Reject or Save; the database refuses those acts for a viewer anyway.
- `npm run eval:live-settings` is the end-to-end check, against the **local** stack only (it edits the
  seeded Linkport tenant's settings and restores them; it refuses any other host). CI runs it in the
  database job.

## Setting the first owner
Nobody is an owner after 0040: every existing account is a reviewer, which keeps approving and activating
exactly as before. The owner is set by the database owner, once, in the SQL editor (P3b's `quoteagent init`
will do this for a new install):

```sql
update public.profiles set role = 'owner'
 where user_id = (select id from auth.users where email = 'owner@your-company.example');
-- check: who has which role
select u.email, p.role from public.profiles p join auth.users u on u.id = p.user_id order by p.role, u.email;
```

The same statement with `'viewer'` makes an account read-only (it still sees every request, quote and
import of its company, but cannot approve, activate or reject), and with `'reviewer'` restores one. An
account created later without a role is a reviewer (ASSUMPTIONS P1). Every role change is recorded in
`audit_log` (`profile_role_changed`, with who made it — `system` for SQL run without a session).

Known limit (ASSUMPTIONS J1, P3): the service key can write `profiles`, so whoever holds it can make an
owner. Keep it with the owner until P3b's least-privilege worker.

## Changing settings by SQL
The dashboard's Settings page (owner only) is the normal path. A database owner who must change a row by
hand writes a **new version** — the trigger refuses anything else and records it in the history with no actor:

```sql
update public.company_settings set quote_validity_days = 21, version = version + 1
 where tenant_id = '11111111-1111-4111-8111-111111111111';
```

The history (`company_settings_history`) refuses update, delete and truncate for every role, the database
owner included, and the settings row itself cannot be deleted.
