-- 0044 — dashboard Stage 4 (spec docs/superpowers/specs/2026-11-29-dashboard-adaptive-design.md items 8–9): Customers and
-- search. Everything is derived from what is already stored — the sender header, the subject, the run's extraction, the
-- quote's customer-facing total, the drafted reply's subject — and read through three role-checked, tenant-scoped
-- SECURITY DEFINER reads that return allowlisted keys only: never a body, an extraction, a quote snapshot or line, a buy
-- amount, a margin or a cost. Apply after 0043 (docs/setup/dashboard-stage4-deploy.md).
--
-- The rules (one each, mirrored by apps/web src/lib/customers.ts and search.ts; a shared case table proves they agree):
--   sender_spelling(from)   send_to's parse (0031) on text: the LAST <…> group (nothing but text after it), else the bare
--                           header; an address is one @, a dot in the domain, no space or angle bracket (\s is the
--                           database's own, checked by the proof against the set customers.ts mirrors) and at most 320
--                           octets; anything else is no address (null). Case is kept: this is how the sender wrote it.
--   customer_address(from)  the customer's identity: sender_spelling with the ASCII letters A–Z lowercased (domains are
--                           case-insensitive, and mail providers treat the local part's case as the same mailbox). Nothing
--                           else is merged: a plus tag (jane+quotes@) is a different address — subaddressing is a provider's
--                           convention, not a rule — dots stay, and a non-ASCII letter keeps its case (ASCII-only folding is
--                           the same in SQL and the browser, whatever the database's collation). The display name is never
--                           part of the identity: one person may write several, two people may share one.
--   customer_name(from)     the display name before the address: whitespace collapsed, surrounding quotes removed, at most
--                           120 characters; null when there is none (or no address).
--   customer_key(address)   the first 32 hex digits of the address's SHA-256 (UTF-8): the customer page's URL, so addresses
--                           stay out of URLs, browser history and server logs. The same address in two companies has the
--                           same key; each company reads only its own requests under it.
--   customer_mailbox(addr)  the address without its plus tag: shown as "possibly the same mailbox", never merged.
--   search_fold(text)       lowercase, Unicode NFD, combining marks U+0300–U+036F removed: "São" finds "sao", "ZÜRICH" finds
--                           "zurich" (ø, æ, ß have no mark and stay as they are).
--   request_lane(x, long)   the stored extraction's ends: a UN/LOCODE or IATA code when the field has a code's shape, else the
--                           place as the customer wrote it (whitespace collapsed, 40 characters); "CNSHA → NLRTM", or in the
--                           long form "Shanghai (CNSHA) → Rotterdam (NLRTM)"; an unknown end is "?"; null when neither is known.
--   request_mode(x)         the extraction's mode when it is one of the request schema's modes (UNKNOWN is none).
--   draft_language(subject) the reply's language from the drafted reply's subject — code-rendered from the phrasebook
--                           (packages/core draft/phrasebook.ts "subject"): "Quotation …" en, "Offerte …" nl, "Angebot …" de,
--                           "Cotización …" es, "Cotação …" pt, "报价 …" zh; anything else is none. That is the language the
--                           reply was drafted in: the customer's own when the company answers in it (ASSUMPTIONS P9). The
--                           customer's language is not stored on its own.
--
--   request_search — one row per request, derived from it and nothing else, kept by the database: AFTER triggers on
--     quote_requests (request_search_sync, SECURITY DEFINER) write it when a request is inserted and whenever its sender,
--     subject, extraction, company or receipt time changes (a requeue that clears the extraction included); a deleted request
--     takes its row with it. Columns: the request's company and receipt time; its sender's address, key, plus-stripped
--     mailbox, display name, spelling and folded header (sender_text); search_text (the folded header, subject (300), long
--     lane and mode, requester_company (160)); the lane, the long lane with mode (route), the mode and the
--     requester_company. No API role reads or writes it (RLS on, no policy): only the three reads below. Members could
--     already read every input through RLS. quote_requests itself is unchanged: no column added, no existing trigger or
--     function edited (its whole-row checks in a BEFORE trigger stay exactly as they are).
--     It never blocks a request write: every indexed column is bounded (an address at most 320 octets, the folded header
--     400 characters, the search text about 900), and request_search_put catches whatever else goes wrong, stores the row
--     minimal (no sender, nothing to match) and raises a WARNING naming the request — never an error into the insert or
--     the update. The backfill goes through the same path, so a bad legacy row cannot abort the migration.
--
--   customer_list(p_offset, p_limit) → jsonb
--   customer_detail(p_key, p_offset, p_limit) → jsonb
--   dashboard_search(p_query) → jsonb
--     Caller: a signed-in member of a company, any role (owner | reviewer | viewer). No session → QA401; no company role →
--     QA403. The company is the caller's own (auth_tenant_id); no function takes a company id. Out-of-range input → 22023.
--
--     customer_list: p_offset 0–100,000, p_limit 1–100. Every sender address of the company (requests with no readable
--       address are counted as `unreadable`, not listed), most recent contact first (then by address): total, unreadable,
--       offset, limit, items[]. An item (customer_summary, top 3 of each list):
--         key, address, domain, name (the latest display name), first_at / last_at (the first and last request received),
--         requests, quoted (awaiting review + sending + sent, as the Overview counts it), awaiting (awaiting review, not
--         archived), escalated, other (received, processing or a run error), languages [{language, n}] (requests whose
--         drafted reply is in it), modes [{mode, n}], lanes [{lane, n}] — most first, then by name.
--     customer_detail: p_key 32 lowercase hex, p_offset 0–100,000, p_limit 1–200. A key no request of the caller's company
--       has → QA404 (another company's customer is indistinguishable from one that does not exist). Returns
--         customer   the summary above with the top 10 of each list, plus names (every display name, most recent first, 10)
--                    and spellings (every way the address was written, most recent first, 10);
--         related    the company's other addresses with the same plus-stripped mailbox (5): key, address, requests, last_at;
--         history    total, offset, limit, items[] newest first: id, subject (160), received_at, status, reason (the
--                    escalation reason), archived, flagged, mode, lane, language, quote ({total_minor (text), currency,
--                    options, valid_until} — the customer-facing total of the first option, as the review list shows it; a
--                    v1 rate-card quote's whole-euro total in cents) or null.
--     dashboard_search: p_query up to 120 characters (null or longer → 22023). Its words are the folded query split on
--       whitespace, each at least 2 characters, the first 8 (duplicates dropped). Unless one word has a run of 3 letters or
--       digits (what a trigram index can use) it finds nothing. A row matches when EVERY word is in it, literally (LIKE with
--       % _ \ escaped; every word is its own condition on the trigram index, which intersects them). Returns
--       results[], customers first, then requests, then quotes, each group newest first:
--         customer  up to 5 senders whose header matches: id = key, title (the latest display name, else the address),
--                   subtitle (the address), snippet (the latest matching header), field 'sender', at (last contact),
--                   count (requests);
--         request   up to 6 requests WITHOUT a quote whose search_text matches;
--         quote     up to 6 requests WITH a quote whose search_text matches (a request appears once, as a quote when it
--                   has one): id (the request's), title (the subject, 160), subtitle (the sender's address, else the header),
--                   snippet and field (the field with the most of the words — subject, lane, sender, company, in that order on
--                   a tie — as a window of 120 characters around the first word found, "…" where it was cut), at (received),
--                   status, archived, lane, mode, total_minor / currency (a quote's customer-facing total; null for a
--                   request).
--       The three lookups are dynamic SQL planned for each query's own words: the SQL text holds only numbered placeholders
--       ("s.search_text like $2[1] and …", built from the word count), the escaped words are bound parameters — never text.
--   SECURITY DEFINER (they read request_search, which no API role can, and the drafts and quotes of many requests) with a
--   pinned search_path; STABLE; authenticated only.
--
--   Indexes on request_search: pg_trgm (in the extensions schema) GIN on search_text and on sender_text — fastupdate off, so
--   a search never walks a pending list; (tenant_id, created_at desc, request_id desc); (tenant_id, sender_address,
--   created_at desc); the key and the mailbox by company.
-- Proof: supabase/tests/dash_customers_search.sql (19 mutation runs), dash_customers_search_perf.sql (50,000 requests);
-- matrices: hardening_function_privileges.sql, hardening_table_privileges.sql. ASSUMPTIONS Q18–Q22.

create extension if not exists pg_trgm with schema extensions;

-- ── 1. the rules ─────────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.search_fold(p text)
returns text
language plpgsql
immutable
parallel safe
set search_path = public
as $$
begin
  return regexp_replace(normalize(lower(coalesce(p, '')), NFD), '[\u0300-\u036f]', '', 'g');
end;
$$;

create or replace function public.sender_spelling(p_from text)
returns text
language plpgsql
immutable
parallel safe
set search_path = public
as $$
declare
  m text[] := regexp_match(p_from, '^(.*)<([^<>]*)>([^<>]*)$');
  a text;
begin
  if m is not null then
    a := regexp_replace(m[2], '^\s+|\s+$', '', 'g');
  elsif coalesce(p_from, '') ~ '[<>]' then
    return null;
  else
    a := regexp_replace(coalesce(p_from, ''), '^\s+|\s+$', '', 'g');
  end if;
  -- at most 320 octets: a longer one is no customer (it could not be indexed, and no mail system sends to it)
  return case when a ~ '^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$' and octet_length(a) <= 320 then a end;
end;
$$;

create or replace function public.customer_address(p_from text)
returns text
language plpgsql
immutable
parallel safe
set search_path = public
as $$
begin
  return translate(public.sender_spelling(p_from), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz');
end;
$$;

create or replace function public.customer_name(p_from text)
returns text
language plpgsql
immutable
parallel safe
set search_path = public
as $$
declare
  m text[] := regexp_match(p_from, '^(.*)<([^<>]*)>([^<>]*)$');
begin
  if m is null or public.sender_spelling(p_from) is null then
    return null;
  end if;
  return nullif(left(btrim(regexp_replace(btrim(regexp_replace(m[1], '[\t\n\v\f\r ]+', ' ', 'g')), '^"(.*)"$', '\1')), 120), '');
end;
$$;

-- convert_to is STABLE only because it reads the database's encoding, which a database never changes.
create or replace function public.customer_key(p_address text)
returns text
language plpgsql
immutable
parallel safe
set search_path = public
as $$
begin
  return case when p_address is not null then left(encode(sha256(convert_to(p_address, 'UTF8')), 'hex'), 32) end;
end;
$$;

create or replace function public.customer_mailbox(p_address text)
returns text
language plpgsql
immutable
parallel safe
set search_path = public
as $$
begin
  return regexp_replace(p_address, '^([^@+]*)\+[^@]*@', '\1@');
end;
$$;

create or replace function public.lane_end(p jsonb, p_long boolean)
returns text
language plpgsql
immutable
parallel safe
set search_path = public
as $$
declare
  v_code text;
  v_raw  text;
begin
  if jsonb_typeof(p) is distinct from 'object' then
    return null;
  end if;
  if jsonb_typeof(p -> 'unlocode') = 'string' and p ->> 'unlocode' ~ '^[A-Z]{2}[A-Z2-9]{3}$' then
    v_code := p ->> 'unlocode';
  elsif jsonb_typeof(p -> 'iata') = 'string' and p ->> 'iata' ~ '^[A-Z]{3}$' then
    v_code := p ->> 'iata';
  end if;
  if jsonb_typeof(p -> 'raw') = 'string' then
    v_raw := nullif(left(btrim(regexp_replace(p ->> 'raw', '[\t\n\v\f\r ]+', ' ', 'g')), 40), '');
  end if;
  if not p_long then
    return coalesce(v_code, v_raw);
  end if;
  return case when v_raw is not null and v_code is not null then v_raw || ' (' || v_code || ')' else coalesce(v_raw, v_code) end;
end;
$$;

create or replace function public.request_lane(p_x jsonb, p_long boolean)
returns text
language plpgsql
immutable
parallel safe
set search_path = public
as $$
declare
  o text;
  d text;
begin
  if jsonb_typeof(p_x) is distinct from 'object' then
    return null;
  end if;
  o := public.lane_end(p_x -> 'origin', p_long);
  d := public.lane_end(p_x -> 'destination', p_long);
  if o is null and d is null then
    return null;
  end if;
  return coalesce(o, '?') || ' → ' || coalesce(d, '?');
end;
$$;

create or replace function public.request_mode(p_x jsonb)
returns text
language plpgsql
immutable
parallel safe
set search_path = public
as $$
begin
  return case when jsonb_typeof(p_x) = 'object' and jsonb_typeof(p_x -> 'mode') = 'string'
                          and p_x ->> 'mode' in ('FCL', 'LCL', 'AIR', 'EXPRESS', 'FTL', 'LTL', 'DRAYAGE', 'RAIL', 'BARGE', 'MULTIMODAL')
                     then p_x ->> 'mode' end;
end;
$$;

-- The lane as the search shows it: "Shanghai (CNSHA) → Rotterdam (NLRTM) · FCL".
create or replace function public.request_route_text(p_x jsonb)
returns text
language plpgsql
immutable
parallel safe
set search_path = public
as $$
begin
  return nullif(concat_ws(' · ', public.request_lane(p_x, true), public.request_mode(p_x)), '');
end;
$$;

-- The company the email's signature names, as the extraction read it (untrusted text, shown as text).
create or replace function public.request_company(p_x jsonb)
returns text
language plpgsql
immutable
parallel safe
set search_path = public
as $$
begin
  return case when jsonb_typeof(p_x) = 'object' and jsonb_typeof(p_x -> 'requester_company') = 'string'
                     then nullif(left(btrim(regexp_replace(p_x ->> 'requester_company', '[\t\n\v\f\r ]+', ' ', 'g')), 160), '') end;
end;
$$;

create or replace function public.request_search_text(p_from text, p_subject text, p_x jsonb)
returns text
language plpgsql
immutable
parallel safe
set search_path = public
as $$
begin
  return public.search_fold(concat_ws(' ', left(p_from, 320), left(p_subject, 300), public.request_route_text(p_x), public.request_company(p_x)));
end;
$$;

-- The phrasebook's subject words (packages/core/src/draft/phrasebook.ts — apps/web customers.test.ts compares this list).
create or replace function public.draft_language(p_subject text)
returns text
language plpgsql
immutable
parallel safe
set search_path = public
as $$
begin
  return case when starts_with(p_subject, 'Quotation ') then 'en'
                     when starts_with(p_subject, 'Offerte ') then 'nl'
                     when starts_with(p_subject, 'Angebot ') then 'de'
                     when starts_with(p_subject, 'Cotización ') then 'es'
                     when starts_with(p_subject, 'Cotação ') then 'pt'
                     when starts_with(p_subject, '报价 ') then 'zh' end;
end;
$$;

-- A word for LIKE: % _ and \ match themselves.
create or replace function public.search_like(p_word text)
returns text
language plpgsql
immutable
parallel safe
set search_path = public
as $$
begin
  return '%' || replace(replace(replace(p_word, '\', '\\'), '%', '\%'), '_', '\_') || '%';
end;
$$;

-- A window of 120 characters around the first of the words found (whitespace collapsed), "…" where it was cut. The text
-- is folded character by character, keeping which character each folded one came from: NFD can turn one character into
-- several (a Hangul syllable into its jamo), so a position in the folded text is not one in the text (as search.ts).
create or replace function public.search_snippet(p_text text, p_words text[])
returns text
language plpgsql
immutable
parallel safe
set search_path = public
as $$
declare
  t text := btrim(regexp_replace(coalesce(p_text, ''), '[\t\n\v\f\r ]+', ' ', 'g'));
  f text := '';
  c text;
  v_map int[] := '{}';
  n int;
  i int;
  w text;
  pos int := 0;
  s int;
begin
  n := char_length(t);
  if n <= 120 then return nullif(t, ''); end if;
  for i in 1 .. n loop
    c := public.search_fold(substr(t, i, 1));
    f := f || c;
    v_map := v_map || array_fill(i, array[char_length(c)]);
  end loop;
  foreach w in array coalesce(p_words, '{}') loop
    pos := strpos(f, w);
    exit when pos > 0;
  end loop;
  if pos > 0 then
    pos := v_map[pos];
  end if;
  s := greatest(1, least(pos - 40, n - 119));
  return case when s > 1 then '…' else '' end || substr(t, s, 120) || case when s + 119 < n then '…' else '' end;
end;
$$;

-- The field of a request that holds the most of the words (subject, lane, sender, company on a tie), and its snippet.
create or replace function public.search_hit(p_subject text, p_route text, p_from text, p_company text, p_words text[])
returns jsonb
language plpgsql
immutable
parallel safe
set search_path = public
as $$
declare
  v_names text[] := array['subject', 'lane', 'sender', 'company'];
  v_texts text[] := array[p_subject, p_route, p_from, p_company];
  v_best int := 1;
  v_most int := -1;
  v_n int;
  i int;
begin
  for i in 1 .. 4 loop
    continue when v_texts[i] is null;
    select count(*) into v_n from unnest(coalesce(p_words, '{}')) w where strpos(public.search_fold(v_texts[i]), w) > 0;
    if v_n > v_most then
      v_best := i;
      v_most := v_n;
    end if;
  end loop;
  return jsonb_build_object('field', v_names[v_best], 'snippet', public.search_snippet(v_texts[v_best], p_words));
end;
$$;

-- ── 2. request_search: what a request is searched and grouped by, kept by the database ──────────────────────────────
create table if not exists public.request_search (
  request_id      uuid primary key references public.quote_requests(id) on delete cascade,
  tenant_id       uuid not null references public.tenants(id),
  created_at      timestamptz not null,
  sender_address  text,
  sender_key      text,
  sender_mailbox  text,
  sender_name     text,
  sender_spelling text,
  sender_text     text not null,
  search_text     text not null,
  lane            text,
  route           text,
  mode            text,
  company         text
);
alter table public.request_search enable row level security;
revoke all on table public.request_search from public, anon, authenticated, service_role;

create or replace function public.request_search_row(q public.quote_requests)
returns public.request_search
language plpgsql
immutable
set search_path = public
as $$
declare
  r public.request_search;
begin
  r.request_id      := q.id;
  r.tenant_id       := q.tenant_id;
  r.created_at      := q.created_at;
  r.sender_address  := public.customer_address(q.from_email);
  r.sender_key      := public.customer_key(r.sender_address);
  r.sender_mailbox  := public.customer_mailbox(r.sender_address);
  r.sender_name     := public.customer_name(q.from_email);
  r.sender_spelling := public.sender_spelling(q.from_email);
  r.sender_text     := public.search_fold(left(q.from_email, 400));
  r.search_text     := public.request_search_text(q.from_email, q.subject, q.extraction);
  r.lane            := public.request_lane(q.extraction, false);
  r.route           := public.request_route_text(q.extraction);
  r.mode            := public.request_mode(q.extraction);
  r.company         := public.request_company(q.extraction);
  return r;
end;
$$;

-- Writes a request's row. It never raises: whatever goes wrong deriving or storing it (bad data, a limit, a bug), the
-- request's own write goes on — the row is stored minimal (no sender, nothing to match: the request is still listed in
-- the inbox and counted as a sender with no readable address) and a WARNING names the request and the error.
create or replace function public.request_search_put(q public.quote_requests)
returns void
language plpgsql
set search_path = public
as $$
declare
  r public.request_search;
begin
  begin
    r := public.request_search_row(q);  -- derived once (a row-valued call expanded with .* would run per column)
    insert into public.request_search values (r.*)
    on conflict (request_id) do update set
      tenant_id = excluded.tenant_id, created_at = excluded.created_at, sender_address = excluded.sender_address,
      sender_key = excluded.sender_key, sender_mailbox = excluded.sender_mailbox, sender_name = excluded.sender_name,
      sender_spelling = excluded.sender_spelling, sender_text = excluded.sender_text, search_text = excluded.search_text,
      lane = excluded.lane, route = excluded.route, mode = excluded.mode, company = excluded.company;
  exception when others then
    raise warning 'request_search: request % could not be indexed (% %) — stored without its search fields', q.id, sqlstate, sqlerrm;
    begin
      insert into public.request_search (request_id, tenant_id, created_at, sender_text, search_text)
      values (q.id, q.tenant_id, q.created_at, '', '')
      on conflict (request_id) do update set
        tenant_id = excluded.tenant_id, created_at = excluded.created_at, sender_address = null, sender_key = null, sender_mailbox = null,
        sender_name = null, sender_spelling = null, sender_text = '', search_text = '', lane = null, route = null, mode = null, company = null;
    exception when others then
      raise warning 'request_search: request % has no row (% %)', q.id, sqlstate, sqlerrm;
    end;
  end;
end;
$$;

create or replace function public.request_search_sync()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.request_search_put(new);
  return null;
end;
$$;

drop trigger if exists trg_request_search_insert on public.quote_requests;
create trigger trg_request_search_insert after insert on public.quote_requests
  for each row execute function public.request_search_sync();
drop trigger if exists trg_request_search_update on public.quote_requests;
create trigger trg_request_search_update after update on public.quote_requests
  for each row when (old.from_email is distinct from new.from_email or old.subject is distinct from new.subject
                     or old.extraction is distinct from new.extraction or old.created_at is distinct from new.created_at
                     or old.tenant_id is distinct from new.tenant_id)
  execute function public.request_search_sync();

-- every request stored before 0044, one at a time through the same never-raising path (a bad legacy row cannot abort
-- the migration)
do $$
begin
  perform public.request_search_put(q) from public.quote_requests q
    where not exists (select 1 from public.request_search s where s.request_id = q.id);
end $$;

create index if not exists request_search_text_trgm on public.request_search
  using gin (search_text extensions.gin_trgm_ops) with (fastupdate = off);
create index if not exists request_search_sender_trgm on public.request_search
  using gin (sender_text extensions.gin_trgm_ops) with (fastupdate = off);
create index if not exists request_search_recent on public.request_search (tenant_id, created_at desc, request_id desc);
create index if not exists request_search_customer on public.request_search (tenant_id, sender_address, created_at desc)
  where sender_address is not null;
create index if not exists request_search_key on public.request_search (tenant_id, sender_key) where sender_key is not null;
create index if not exists request_search_mailbox on public.request_search (tenant_id, sender_mailbox) where sender_mailbox is not null;

-- ── 3. one customer, as the list and the page show it (internal) ────────────────────────────────────────────────────
create or replace function public.customer_summary(p_tenant uuid, p_address text, p_top int)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'key', public.customer_key(p_address),
    'address', p_address,
    'domain', substring(p_address from '@(.*)$'),
    'name', (select s.sender_name from public.request_search s
              where s.tenant_id = p_tenant and s.sender_address = p_address and s.sender_name is not null
              order by s.created_at desc, s.request_id desc limit 1),
    'first_at', a.first_at, 'last_at', a.last_at, 'requests', a.requests, 'quoted', a.quoted, 'awaiting', a.awaiting,
    'escalated', a.escalated, 'other', a.other,
    'languages', (select coalesce(jsonb_agg(jsonb_build_object('language', x.l, 'n', x.n) order by x.n desc, x.l), '[]'::jsonb)
                    from (select public.draft_language(d.subject) as l, count(*) as n
                            from public.request_search s
                            join public.drafts d on d.request_id = s.request_id
                           where s.tenant_id = p_tenant and s.sender_address = p_address and public.draft_language(d.subject) is not null
                           group by 1 order by 2 desc, 1 limit p_top) x),
    'modes', (select coalesce(jsonb_agg(jsonb_build_object('mode', x.m, 'n', x.n) order by x.n desc, x.m), '[]'::jsonb)
                from (select s.mode as m, count(*) as n
                        from public.request_search s
                       where s.tenant_id = p_tenant and s.sender_address = p_address and s.mode is not null
                       group by 1 order by 2 desc, 1 limit p_top) x),
    'lanes', (select coalesce(jsonb_agg(jsonb_build_object('lane', x.l, 'n', x.n) order by x.n desc, x.l), '[]'::jsonb)
                from (select s.lane as l, count(*) as n
                        from public.request_search s
                       where s.tenant_id = p_tenant and s.sender_address = p_address and s.lane is not null
                       group by 1 order by 2 desc, 1 limit p_top) x))
    from (select min(s.created_at) as first_at, max(s.created_at) as last_at, count(*) as requests,
                 count(*) filter (where q.status in ('awaiting_review', 'sending', 'sent')) as quoted,
                 count(*) filter (where q.status = 'awaiting_review' and q.archived_at is null) as awaiting,
                 count(*) filter (where q.status = 'escalated') as escalated,
                 count(*) filter (where q.status in ('received', 'processing', 'error')) as other
            from public.request_search s
            join public.quote_requests q on q.id = s.request_id
           where s.tenant_id = p_tenant and s.sender_address = p_address) a
$$;

-- ── 4. the browser's reads ──────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.customer_list(p_offset int, p_limit int)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_tenant uuid := public.auth_tenant_id();
  v_role   public.tenant_role := public.auth_role();
  v_out    jsonb;
begin
  if v_uid is null then
    raise exception 'customer_list: sign in to read the customers' using errcode = 'QA401';
  end if;
  if v_tenant is null or v_role is null then
    raise exception 'customer_list: your account has no company role' using errcode = 'QA403';
  end if;
  if p_offset is null or p_offset < 0 or p_offset > 100000 or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'customer_list: a page is an offset from 0 to 100000 and 1 to 100 customers' using errcode = '22023';
  end if;
  with g as (
    select s.sender_address as a, max(s.created_at) as last_at
      from public.request_search s
     where s.tenant_id = v_tenant and s.sender_address is not null
     group by s.sender_address
  ), p as (
    select g.a, g.last_at from g order by g.last_at desc, g.a offset p_offset limit p_limit
  )
  select jsonb_build_object(
    'total', (select count(*) from g),
    'unreadable', (select count(*) from public.request_search u where u.tenant_id = v_tenant and u.sender_address is null),
    'offset', p_offset,
    'limit', p_limit,
    'items', coalesce((select jsonb_agg(public.customer_summary(v_tenant, p.a, 3) order by p.last_at desc, p.a) from p), '[]'::jsonb))
    into v_out;
  return v_out;
end;
$$;

create or replace function public.customer_detail(p_key text, p_offset int, p_limit int)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_tenant uuid := public.auth_tenant_id();
  v_role   public.tenant_role := public.auth_role();
  v_addr   text;
begin
  if v_uid is null then
    raise exception 'customer_detail: sign in to read a customer' using errcode = 'QA401';
  end if;
  if v_tenant is null or v_role is null then
    raise exception 'customer_detail: your account has no company role' using errcode = 'QA403';
  end if;
  if p_key is null or p_key !~ '^[0-9a-f]{32}$' or p_offset is null or p_offset < 0 or p_offset > 100000 or p_limit is null or p_limit not between 1 and 200 then
    raise exception 'customer_detail: a customer key is 32 lowercase hex digits; a page an offset from 0 to 100000 and 1 to 200 requests' using errcode = '22023';
  end if;
  select s.sender_address into v_addr
    from public.request_search s
   where s.tenant_id = v_tenant and s.sender_key = p_key
   limit 1;
  if v_addr is null then
    raise exception 'customer_detail: no customer % in your company', p_key using errcode = 'QA404';
  end if;
  return jsonb_build_object(
    'customer', public.customer_summary(v_tenant, v_addr, 10) || jsonb_build_object(
      'names', (select coalesce(jsonb_agg(x.n order by x.at desc, x.n), '[]'::jsonb)
                  from (select s.sender_name as n, max(s.created_at) as at
                          from public.request_search s
                         where s.tenant_id = v_tenant and s.sender_address = v_addr and s.sender_name is not null
                         group by 1 order by 2 desc, 1 limit 10) x),
      'spellings', (select coalesce(jsonb_agg(x.sp order by x.at desc, x.sp), '[]'::jsonb)
                      from (select s.sender_spelling as sp, max(s.created_at) as at
                              from public.request_search s
                             where s.tenant_id = v_tenant and s.sender_address = v_addr
                             group by 1 order by 2 desc, 1 limit 10) x)),
    'related', (select coalesce(jsonb_agg(jsonb_build_object('key', public.customer_key(x.a), 'address', x.a, 'requests', x.n, 'last_at', x.at)
                                          order by x.at desc, x.a), '[]'::jsonb)
                  from (select r.sender_address as a, count(*) as n, max(r.created_at) as at
                          from public.request_search r
                         where r.tenant_id = v_tenant and r.sender_mailbox = public.customer_mailbox(v_addr) and r.sender_address <> v_addr
                         group by 1 order by 3 desc, 1 limit 5) x),
    'history', jsonb_build_object(
      'total', (select count(*) from public.request_search h where h.tenant_id = v_tenant and h.sender_address = v_addr),
      'offset', p_offset,
      'limit', p_limit,
      'items', (select coalesce(jsonb_agg(jsonb_build_object(
                         'id', q.id, 'subject', left(q.subject, 160), 'received_at', q.created_at, 'status', q.status,
                         'reason', q.escalation_reason, 'archived', q.archived_at is not null, 'flagged', q.injection_flag,
                         'mode', x.mode, 'lane', x.lane,
                         'language', (select public.draft_language(d.subject) from public.drafts d where d.request_id = q.id and d.tenant_id = v_tenant),
                         'quote', (select jsonb_build_object(
                                            'total_minor', case when k.quote_version = 1 then (k.all_in_total::bigint * 100)::text else k.total_minor::text end,
                                            'currency', case when k.quote_version = 1 then 'EUR' else k.currency end,
                                            'options', coalesce(k.option_count, 1),
                                            'valid_until', k.validity_through)
                                     from public.quotes k where k.request_id = q.id and k.tenant_id = v_tenant))
                       order by x.created_at desc, x.request_id desc), '[]'::jsonb)
                  from (select h.request_id, h.created_at, h.mode, h.lane
                          from public.request_search h
                         where h.tenant_id = v_tenant and h.sender_address = v_addr
                         order by h.created_at desc, h.request_id desc
                        offset p_offset limit p_limit) x
                  join public.quote_requests q on q.id = x.request_id)));
end;
$$;

create or replace function public.dashboard_search(p_query text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid       uuid := auth.uid();
  v_tenant    uuid := public.auth_tenant_id();
  v_role      public.tenant_role := public.auth_role();
  v_words     text[];
  v_likes     text[];
  v_sender    text;   -- "s.sender_text like $2[1] and s.sender_text like $2[2] …": every word, each an index condition
  v_text      text;   -- the same on s.search_text
  v_g         jsonb;
  v_ids       uuid[];
  v_qids      uuid[];
  v_customers jsonb;
  v_requests  jsonb;
  v_quotes    jsonb;
begin
  if v_uid is null then
    raise exception 'dashboard_search: sign in to search' using errcode = 'QA401';
  end if;
  if v_tenant is null or v_role is null then
    raise exception 'dashboard_search: your account has no company role' using errcode = 'QA403';
  end if;
  if p_query is null or char_length(p_query) > 120 then
    raise exception 'dashboard_search: a search is at most 120 characters' using errcode = '22023';
  end if;
  v_words := array(select x.w from (select t.w, min(t.o) as o
                                      from regexp_split_to_table(public.search_fold(p_query), '[\t\n\v\f\r ]+') with ordinality t(w, o)
                                     where char_length(t.w) >= 2
                                     group by t.w) x
                    order by x.o limit 8);
  -- the trigram index needs a run of three letters or digits in one word at least; else nothing is searched
  if not exists (select 1 from unnest(v_words) w where w ~ '[[:alnum:]]{3}') then
    return jsonb_build_object('results', '[]'::jsonb);
  end if;
  -- Every word is one LIKE (% _ \ escaped) on the trigram-indexed column, so the index intersects them. The SQL text holds
  -- only these numbered placeholders; the words themselves are bound parameters ($2), never part of the text.
  v_likes := array(select public.search_like(w) from unnest(v_words) w);
  v_sender := (select string_agg(format('s.sender_text like $2[%s]', i), ' and ') from generate_series(1, cardinality(v_likes)) i);
  v_text := (select string_agg(format('s.search_text like $2[%s]', i), ' and ') from generate_series(1, cardinality(v_likes)) i);

  -- customers: senders whose header holds every word
  execute format($q$
    select coalesce(jsonb_agg(jsonb_build_object('a', g.a, 'last_at', g.last_at, 'latest', g.latest) order by g.last_at desc, g.a), '[]'::jsonb)
      from (select s.sender_address as a, max(s.created_at) as last_at,
                   (array_agg(s.request_id order by s.created_at desc, s.request_id desc))[1] as latest
              from public.request_search s
             where s.tenant_id = $1 and s.sender_address is not null and %s
             group by s.sender_address
             order by 2 desc, 1 limit 5) g$q$, v_sender)
    into v_g using v_tenant, v_likes;
  select coalesce(jsonb_agg(jsonb_build_object(
           'type', 'customer', 'id', public.customer_key(g.a),
           'title', coalesce((select c.sender_name from public.request_search c
                               where c.tenant_id = v_tenant and c.sender_address = g.a and c.sender_name is not null
                               order by c.created_at desc, c.request_id desc limit 1), g.a),
           'subtitle', g.a,
           'snippet', public.search_snippet((select q.from_email from public.quote_requests q where q.id = g.latest), v_words),
           'field', 'sender', 'at', g.last_at,
           'count', (select count(*) from public.request_search c where c.tenant_id = v_tenant and c.sender_address = g.a))
         order by g.last_at desc, g.a), '[]'::jsonb)
    into v_customers
    from jsonb_to_recordset(v_g) as g(a text, last_at timestamptz, latest uuid);

  -- requests (no quote) and quotes (a request with one), each request once, newest first
  execute format($q$
    select coalesce(array_agg(x.id order by x.created_at desc, x.id desc), '{}')
      from (select s.request_id as id, s.created_at from public.request_search s
             where s.tenant_id = $1 and %s
               and not exists (select 1 from public.quotes k where k.request_id = s.request_id)
             order by s.created_at desc, s.request_id desc limit 6) x$q$, v_text)
    into v_ids using v_tenant, v_likes;
  execute format($q$
    select coalesce(array_agg(x.id order by x.created_at desc, x.id desc), '{}')
      from (select s.request_id as id, s.created_at from public.request_search s
             where s.tenant_id = $1 and %s
               and exists (select 1 from public.quotes k where k.request_id = s.request_id)
             order by s.created_at desc, s.request_id desc limit 6) x$q$, v_text)
    into v_qids using v_tenant, v_likes;

  with hits as (
    select h.id, false as quoted from unnest(v_ids) h(id)
    union all
    select h.id, true as quoted from unnest(v_qids) h(id)
  ), rows as (
    select h.quoted, q.created_at, q.id, jsonb_build_object(
             'type', case when h.quoted then 'quote' else 'request' end, 'id', q.id, 'title', left(q.subject, 160),
             'subtitle', coalesce(s.sender_address, left(q.from_email, 160)),
             'at', q.created_at, 'status', q.status, 'archived', q.archived_at is not null,
             'lane', s.lane, 'mode', coalesce(s.mode, k.mode),
             'total_minor', case when k.quote_version = 1 then (k.all_in_total::bigint * 100)::text else k.total_minor::text end,
             'currency', case when k.quote_version = 1 then 'EUR' else k.currency end)
           || public.search_hit(q.subject, s.route, q.from_email, s.company, v_words) as r
      from hits h
      join public.quote_requests q on q.id = h.id
      join public.request_search s on s.request_id = h.id
      left join public.quotes k on k.request_id = h.id and k.tenant_id = v_tenant
  )
  select coalesce(jsonb_agg(r order by created_at desc, id desc) filter (where not quoted), '[]'::jsonb),
         coalesce(jsonb_agg(r order by created_at desc, id desc) filter (where quoted), '[]'::jsonb)
    into v_requests, v_quotes
    from rows;

  return jsonb_build_object('results', v_customers || v_requests || v_quotes);
end;
$$;

-- ── 5. access: the three reads for members; everything else internal (the triggers run as their owner) ────────────
revoke all on function public.search_fold(text) from public, anon, authenticated, service_role;
revoke all on function public.sender_spelling(text) from public, anon, authenticated, service_role;
revoke all on function public.customer_address(text) from public, anon, authenticated, service_role;
revoke all on function public.customer_name(text) from public, anon, authenticated, service_role;
revoke all on function public.customer_key(text) from public, anon, authenticated, service_role;
revoke all on function public.customer_mailbox(text) from public, anon, authenticated, service_role;
revoke all on function public.lane_end(jsonb, boolean) from public, anon, authenticated, service_role;
revoke all on function public.request_lane(jsonb, boolean) from public, anon, authenticated, service_role;
revoke all on function public.request_mode(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.request_route_text(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.request_company(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.request_search_text(text, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.draft_language(text) from public, anon, authenticated, service_role;
revoke all on function public.search_like(text) from public, anon, authenticated, service_role;
revoke all on function public.search_snippet(text, text[]) from public, anon, authenticated, service_role;
revoke all on function public.search_hit(text, text, text, text, text[]) from public, anon, authenticated, service_role;
revoke all on function public.request_search_row(public.quote_requests) from public, anon, authenticated, service_role;
revoke all on function public.request_search_sync() from public, anon, authenticated, service_role;
revoke all on function public.request_search_put(public.quote_requests) from public, anon, authenticated, service_role;
revoke all on function public.customer_summary(uuid, text, int) from public, anon, authenticated, service_role;
revoke all on function public.customer_list(int, int) from public, anon, service_role;
revoke all on function public.customer_detail(text, int, int) from public, anon, service_role;
revoke all on function public.dashboard_search(text) from public, anon, service_role;
grant execute on function public.customer_list(int, int) to authenticated;
grant execute on function public.customer_detail(text, int, int) to authenticated;
grant execute on function public.dashboard_search(text) to authenticated;
