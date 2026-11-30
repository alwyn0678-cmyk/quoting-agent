# Deploying dashboard Stage 4 — Customers and the ⌘K search (migration 0044)

For the owner. Applies to the hosted Supabase project and the dashboard (Vercel). The worker (Trigger.dev), the rates CLI
and the ingest path keep working unchanged. Every request they store or update also writes one derived row (below), inside
the same transaction, and they need no new grant.

**What 0044 does** (one file, after 0043).
- **`pg_trgm`** is enabled in the `extensions` schema (Supabase's place for extensions; trigram indexes for "contains"
  search). Nothing else is installed.
- **`request_search`**: one derived row per request, kept by the database. An AFTER trigger on `quote_requests`
  (`request_search_sync`) writes it when a request is inserted, and again whenever its sender, subject, extraction or
  receipt time changes; a requeue that clears the extraction is included. The row holds:
  - the sender's normalised address, its key, its plus-stripped mailbox, display name and spelling;
  - the folded search text;
  - the lane, mode and requester company as the extraction read them.

  The migration fills it for every existing request. No API role can read or write it: RLS is on with no policy, and
  there are no grants. `quote_requests` itself is unchanged: no column was added and no existing trigger or function was
  edited.

  It never blocks a request write, and the backfill cannot abort:
  - an address over 320 octets is unreadable, and every indexed column is bounded;
  - if deriving a row fails anyway, the trigger keeps a minimal row (the request is still counted, but not searchable)
    and logs a `WARNING` naming the request. Look for `request_search` in the Postgres logs after deploying.
- **Three reads**, any role of the caller's own company:
  - `customer_list(p_offset, p_limit)`
  - `customer_detail(p_key, p_offset, p_limit)`
  - `dashboard_search(p_query)`

  No session raises `QA401`; no company role raises `QA403`; out-of-range input raises `22023`. A customer key the company
  has no request under raises `QA404`, so another company's customer looks exactly like one that does not exist. They
  return allowlisted keys only: never a body, an extraction, a quote snapshot or line, a buy amount, a margin or a cost.
  The one figure is a quote's customer-facing total, as the review list already shows it.
- **The sender rule:**
  - One customer per **email address**, the one a reply goes to (`send_to`'s parse), with A–Z lowercased.
  - A plus-address, any other difference, or a non-ASCII case difference is a different customer. Plus-addresses are
    shown as "possibly the same mailbox" but never merged.
  - A header with no readable address is counted but not listed.
  - The URL key is the first 32 hex of the address's SHA-256, so addresses stay out of URLs and logs.

  ASSUMPTIONS Q18–Q22.

**What changes for users.**
- **Customers** appears in the sidebar, under the quote desk.
- **⌘K or /** opens a command palette on every page: search customers, requests and quotes, or go to any page. The inbox's
  box is now "Filter this list", covering the rows loaded on screen.
- The review screen links each sender to their customer page.
- Settings asks before unsaved edits are left: through the palette, a sidebar link, the browser's Back button, or
  closing the tab. TRIAL.md step 6 names the two paths that cannot ask.
- While the palette (or the receipt sheet on a narrow screen) is open, nothing behind it reacts to the keyboard or to
  clicks.

## Choose an order
| Order | During the window | Ends when |
|---|---|---|
| **Recommended: 0044 first, then the dashboard** | Nothing changes: the running dashboard never calls the new reads. | the new dashboard is promoted |
| Dashboard first, then 0044 | ⌘K shows "Search is not available right now" (its Go to commands work); Customers shows "The customers could not be read" (never an empty list). Everything else works. | 0044 is applied (seconds) |

## Apply (recommended order)
1. **Back up** the database (Supabase dashboard → Database → Backups).
2. **Check where `pg_trgm` lives** (read-only, in the SQL editor):
   `select extnamespace::regnamespace from pg_extension where extname = 'pg_trgm';`
   - No row, or `extensions`: go on.
   - Another schema (e.g. `public`): the file's two `extensions.gin_trgm_ops` must name that schema instead. Edit those
     two lines before applying, or move the extension with `alter extension pg_trgm set schema extensions;` if nothing
     else uses it.
3. **Apply `supabase/migrations/0044_customers_search.sql`** as the owner, as one file:
   `scripts/db.sh supabase/migrations/0044_customers_search.sql`.
   - Creating the triggers briefly holds writes on `quote_requests` (milliseconds).
   - The backfill and the six indexes touch only the new table: seconds at today's sizes.
   - Each later request write costs about a third of a millisecond more (measured locally, all index upkeep included).
4. **Check it landed** (read-only):
   ```sql
   select to_regprocedure('public.dashboard_search(text)') is not null as search_rpc,
          has_function_privilege('authenticated', 'public.dashboard_search(text)', 'EXECUTE')
            and has_function_privilege('authenticated', 'public.customer_list(integer, integer)', 'EXECUTE')
            and has_function_privilege('authenticated', 'public.customer_detail(text, integer, integer)', 'EXECUTE') as members_read,
          not has_function_privilege('anon', 'public.dashboard_search(text)', 'EXECUTE') as anon_refused,
          not has_table_privilege('authenticated', 'public.request_search', 'SELECT') as table_internal,
          (select count(*) from public.request_search) = (select count(*) from public.quote_requests) as backfilled,
          (select count(*) from pg_trigger where tgrelid = 'public.quote_requests'::regclass
             and tgname in ('trg_request_search_insert', 'trg_request_search_update')) = 2 as kept_in_step,
          (select count(*) from pg_indexes where schemaname = 'public' and tablename = 'request_search') = 7 as indexes,
          -- this database folds accents as the search assumes (its collation and Unicode normalisation)
          public.search_fold('São ZÜRICH') = 'sao zurich' as accents_fold,
          -- and its \s (the address parse's whitespace) is the set the dashboard mirrors (customers.ts PG_SPACE)
          (select md5(string_agg(i::text, ',' order by i)) from generate_series(1, 1114111) i
            where (i < 55296 or i > 57343) and chr(i) ~ '\s') = '8a2ebd0c432afe39a33c68959a534f3b' as whitespace_mirrored;
   ```
   All nine must be `true` (the last takes a second or two). **If `accents_fold` or `whitespace_mirrored` is `false`, the
   deploy check has failed: stop and do not promote the dashboard.**
   - `accents_fold` false: "sao" would not find "São" on this database. Report the value of `search_fold('São ZÜRICH')`.
   - `whitespace_mirrored` false: this database's ctype treats a different set of characters as whitespace. The
     dashboard's mirror would then drop or mis-key customers whose addresses hold one of the differing characters. List
     the set with the same query without `md5`, then update `PG_SPACE` in `apps/web/src/lib/customers.ts` and the
     `$spaces$` list in `supabase/tests/dash_customers_search.sql` together, before deploying.
5. **Build and promote the dashboard** of this release on Vercel.

The Supabase advisor will list `request_search` under "RLS enabled, no policy". That is intended, as for
`rate_import_summaries`: only the SECURITY DEFINER reads use it.

## After deploying
- **⌘K** (or **/**, or the sidebar's search) on any page: type three letters of a customer, a place or a code. Every word
  must match, case and accents aside: "sao paulo" finds "São Paulo". Results show customers, requests and quotes, each
  marked where it matched. ↑ ↓ move, Enter opens, Esc closes. Two letters do not search, but the Go to commands still
  filter.
- **Customers**: each address with its last contact, request count, quoted / escalated / awaiting, lanes, modes and reply
  languages. A customer's page shows how they write (names, spellings, a plus-address beside them) and their history,
  newest first; each request opens on the review screen with its quoted total.
- **Settings**: change a field, then press ⌘K and choose a page, click Inbox, or press Back. The browser asks before leaving;
  Cancel keeps the edit.
- A viewer sees all of it read-only, as everywhere else.

## Roll back
Redeploy the previous dashboard, then drop what 0044 added (the requests are untouched):
```sql
drop trigger if exists trg_request_search_insert on public.quote_requests;
drop trigger if exists trg_request_search_update on public.quote_requests;
drop function if exists public.dashboard_search(text), public.customer_detail(text, int, int), public.customer_list(int, int),
  public.customer_summary(uuid, text, int), public.request_search_sync(), public.request_search_row(public.quote_requests);
drop table if exists public.request_search;
drop function if exists public.search_hit(text, text, text, text, text[]), public.search_snippet(text, text[]), public.search_like(text),
  public.draft_language(text), public.request_search_text(text, text, jsonb), public.request_company(jsonb), public.request_route_text(jsonb),
  public.request_mode(jsonb), public.request_lane(jsonb, boolean), public.lane_end(jsonb, boolean), public.customer_mailbox(text),
  public.customer_key(text), public.customer_name(text), public.customer_address(text), public.sender_spelling(text), public.search_fold(text);
-- pg_trgm may stay installed (harmless); `drop extension if exists pg_trgm;` only if nothing else uses it.
```

## Proof
- `supabase/tests/dash_customers_search.sql`:
  - the sender rule's case table (shared with `apps/web` `customers.test.ts`);
  - `request_search` agrees with the rules for every row and follows inserts by the worker's role, edits and requeues;
  - allowlisted keys and canaries: no body, drafted reply, buy amount, margin, snapshot line or another company's text;
  - the fixture's customers, counts, languages, modes, lanes, names, spellings, the plus-addressed mailbox and the
    history;
  - 25 searches: multi-word AND, accents, `%` `_` `\` matched literally against twins, quotes and a statement
    terminator as plain text, two letters and symbols find nothing;
  - limits and keys refused (`22023`, `QA404`); a viewer reads the same; another company reads only its own;
  - no company, no session and anon refused;
  - odd writes never block and stay readable: a 3,000-character ASCII address, 990 CJK characters, a 100 KB subject,
    malformed extractions, a forced failure inside the trigger, and a backfill over legacy rows; a Hangul match keeps
    its snippet;
  - 22 mutation runs, one per guard.
- `dash_customers_search_perf.sql`: 50,000 requests, every search and page well under 300 ms; a rare word goes through the
  trigram index.
- Matrices: `hardening_function_privileges.sql`, `hardening_table_privileges.sql`.

Run them on a local stack with `bash scripts/db-test-local.sh`, never against the hosted project.
