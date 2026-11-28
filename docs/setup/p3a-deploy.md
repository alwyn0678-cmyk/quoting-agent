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
account created later without a role is a reviewer (ASSUMPTIONS P1).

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
owner included.
