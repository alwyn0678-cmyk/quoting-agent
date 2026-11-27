# Deploying the P1a close-out (migrations 0023–0033)

For the owner. Applies to the hosted Supabase project, the Vercel dashboard and the Trigger.dev worker.
Order matters: the new dashboard and workers read columns and functions that only exist after the
migrations, and the old dashboard calls a function that 0031 removes.

## Before you start
1. **Do not push `main` yet.** Vercel redeploys the dashboard on every push to `main`.
2. **Pause sending and polling:** pause the Trigger.dev schedules and don't run `npm run send:once`.
3. **Back up** the database (Supabase dashboard → Database → Backups).
4. **Check for rows the new rules will strand** (read-only SQL in the Supabase SQL editor):
   ```sql
   -- requests in 'sending' whose latest status change is not a reviewer's approval
   select r.id, r.status, r.send_claimed_at
   from quote_requests r
   where r.status = 'sending'
     and not exists (
       select 1 from audit_log a
       where a.request_id = r.id and a.event = 'transition'
         and a.detail->>'to' = 'sending' and a.actor_type = 'user');
   -- requests already claimed for sending (after 0028 only the owner can reconcile these)
   select id, status, send_claimed_at from quote_requests where status = 'sending' and send_claimed_at is not null;
   ```
   Resolve any rows before continuing (the new project created on 2026-10-22 had no requests).

## Apply
5. **Migrations 0023 → 0033, in order, one file per call** with `scripts/db.sh <file>` (it uses the
   Management API). Each file should be applied whole; if one fails, stop and restore from the backup.
6. **Immediately merge and push** `p1a-closeout` → `main` so Vercel ships the dashboard that matches 0031.
   Until then, approvals on the old dashboard fail closed (no send can happen).
7. **Deploy the Trigger.dev worker** (`cd packages/trigger && npm run deploy`). It needs 0026 and 0032.
8. **Only then** resume schedules and use the new `npm run send:once` (it needs 0031's `send_to`).
9. **Turn off "Allow new users to sign up"** in Supabase → Authentication → Providers/Settings.

## Recovering a claimed send that failed (owner only)
A claimed `sending` row is never returned to review automatically (the mail may have gone out). After
checking the mailbox's Sent Items, run as the database owner, in one transaction:
```sql
begin;
update quote_requests set send_claimed_at = null where id = '<request id>';
select set_config('quoteagent.allow_send_return', 'on', true);
update quote_requests set status = 'awaiting_review' where id = '<request id>';
commit;
```
If the mail did go out, mark it sent through `finalize_send` instead so the audit trail stays true.

## Known side effects
- The hosted live evals (`npm run eval:web-*`, `eval:live-stores`) now leave their tenants, requests and
  audit rows in place: evidence can no longer be deleted. Run them against a separate project, or accept
  the trail.
