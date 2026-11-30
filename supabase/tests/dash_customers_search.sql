-- Dashboard Stage 4 (migration 0044): Customers and search — customer_list, customer_detail and dashboard_search, the
-- three role-checked read RPCs, and the rules under them (the sender's address, the one fold, the lane, the reply
-- language).
-- Proves:
--   * the sender rule is send_to's (0031) on text, ASCII letters lowercased, at most 320 octets: a display name, case
--     differences and surrounding space (the database's own \s, U+00A0 and U+0085 included, U+FEFF not) do not split a
--     customer; plus-addressing, a non-ASCII case difference, an over-long address and an unreadable header do not make or
--     merge one — ONE case table, which apps/web src/lib/customers.test.ts reads out of this file, with the database's \s
--     set beside it (checked against this database); the key is the first 32 hex of the address's SHA-256;
--   * request_search holds, for every fixture row, exactly what the functions derive, and follows the request when it is
--     inserted (by the worker's role too), edited and re-queued (the extraction cleared); and it never blocks a request
--     write: a 3,000-character address, 990 CJK characters, a 100 KB subject and malformed extractions are stored and
--     indexed, search and the customers still answer, the over-long senders count as unreadable; a derivation that fails
--     (forced) leaves the request stored with a minimal row; a long Hangul subject's snippet holds its match;
--   * the reply language is read from the drafted reply's subject — the phrasebook's subject words only; the lane and the
--     mode from the stored extraction (codes only when they have a code's shape; a place as the customer wrote it else);
--   * only allowlisted keys come back at any depth, no money other than a quote's customer-facing total, and none of the
--     fixture's bodies, drafted reply bodies, stored buy amounts, quote lines or another company's text;
--   * the figures are right against a hand-built fixture: the customers in last-contact order with their counts,
--     languages, modes and lanes, the requests with no readable sender, paging; a customer's names, spellings, the
--     plus-addressed mailbox beside it (not merged), and its history newest first with each request's status, lane,
--     mode, language and quote total; the search's customers, requests and quotes (a request appears once: as a quote
--     when it has one), multi-word AND across fields, accent- and case-insensitive, the snippet and the field it is from;
--   * input limits and injection safety: a null or over-long query is refused (22023); a query with no run of three
--     letters or digits finds nothing; % _ and \ are matched literally (each against a twin that only an unescaped
--     pattern would match); quotes and a statement terminator are plain text; offsets, limits and keys out of range are
--     refused (22023);
--   * tenant scope and roles: a viewer reads the same as a reviewer; another company's member reads only their own rows
--     (the same address in two companies is two customers; another company's key is QA404, like one that never existed);
--     a user with no company (QA403), no session (QA401) and anon (no EXECUTE) are refused;
--   * the functions: the three reads SECURITY DEFINER, STABLE, pinned search_path, authenticated only; every helper and the
--     trigger function have no API role; request_search has no API role either (RLS on); the indexes exist;
--   * every guard has teeth: each is mutated away in turn (the function rebuilt from its own definition without it) and
--     the check above it must then fail — 22 runs.
-- Failures are collected and raised together. Rolls back.
begin;

create temp table cs_failures (msg text) on commit drop;
create temp table mut_orig (fn regprocedure primary key, def text) on commit drop;
create temp table mut_runs (guard text primary key, caught boolean) on commit drop;
grant insert, select, update, delete on cs_failures, mut_runs to authenticated, anon, service_role;

create function pg_temp.ago(p_days int, p_hours int default 0) returns timestamptz language sql stable as $f$
  select date_trunc('hour', now()) - make_interval(days => p_days, hours => p_hours)
$f$;

-- ── 1. the sender rule — ONE table: apps/web src/lib/customers.test.ts reads these two JSON documents out of this file ──
-- Each case: the header (raw, or pre + repeat × times + post), the address (customer_address), how it was written
-- (sender_spelling), the display name (customer_name) and, when there is an address, its key (customer_key).
create temp table sender_cases on commit drop as
select t.*, coalesce(t.raw, coalesce(t.pre, '') || repeat(t.rep, t.times) || coalesce(t.post, '')) as header
  from jsonb_to_recordset($cases$
[
  {"raw": "Jane Doe <Jane.Doe@Acme.example>", "address": "jane.doe@acme.example", "spelling": "Jane.Doe@Acme.example", "name": "Jane Doe", "key": "7f0da4d2d19e78ed57e07f9f61e86546"},
  {"raw": "jane.doe@acme.example", "address": "jane.doe@acme.example", "spelling": "jane.doe@acme.example", "name": null, "key": "7f0da4d2d19e78ed57e07f9f61e86546"},
  {"raw": "\"Doe, Jane\" <JANE.DOE@ACME.EXAMPLE>", "address": "jane.doe@acme.example", "spelling": "JANE.DOE@ACME.EXAMPLE", "name": "Doe, Jane", "key": "7f0da4d2d19e78ed57e07f9f61e86546"},
  {"raw": "  Jane   Doe   <  jane.doe@acme.example  >  ", "address": "jane.doe@acme.example", "spelling": "jane.doe@acme.example", "name": "Jane Doe", "key": "7f0da4d2d19e78ed57e07f9f61e86546"},
  {"raw": "Jane Doe <jane.doe+quotes@acme.example>", "address": "jane.doe+quotes@acme.example", "spelling": "jane.doe+quotes@acme.example", "name": "Jane Doe", "key": "b6bb7468fc86fd8f6b232269d2b4c4c0"},
  {"raw": "Zoë Müller <zoe@muller.example>", "address": "zoe@muller.example", "spelling": "zoe@muller.example", "name": "Zoë Müller", "key": "260b8ce431ad7f81c07e50496e66ef2f"},
  {"raw": "ZOË@MÜLLER.EXAMPLE", "address": "zoË@mÜller.example", "spelling": "ZOË@MÜLLER.EXAMPLE", "name": null, "key": "5b32429cc70e263ce818b79891add2ff"},
  {"raw": "zoë@müller.example", "address": "zoë@müller.example", "spelling": "zoë@müller.example", "name": null, "key": "c14558b13d303a3117ad53c6e9d8eab4"},
  {"raw": "Mr. X <x@Sub.Domain.EXAMPLE>", "address": "x@sub.domain.example", "spelling": "x@Sub.Domain.EXAMPLE", "name": "Mr. X", "key": "8b6e23dc2fbf97bab2f7454caa63f5f4"},
  {"raw": "Two <a@x.example> <b@y.example>", "address": "b@y.example", "spelling": "b@y.example", "name": "Two <a@x.example>", "key": "e9b7ea18e3de60ce1786d22051355171"},
  {"raw": "\ufeffJane.Doe@Acme.example", "address": "\ufeffjane.doe@acme.example", "spelling": "\ufeffJane.Doe@Acme.example", "name": null, "key": "481e25f148108271d41b59f6a7c7dd37"},
  {"raw": "\u00a0jane.doe@acme.example\u0085", "address": "jane.doe@acme.example", "spelling": "jane.doe@acme.example", "name": null, "key": "7f0da4d2d19e78ed57e07f9f61e86546"},
  {"raw": "jane\u001c.doe@acme.example", "address": null, "spelling": null, "name": null, "key": null},
  {"pre": "", "rep": "a", "times": 310, "post": "@x.example", "address": "aaa…(320 octets)", "spelling": "same", "name": null, "key": "deb7e90e4cc3885fffed903f4a9fa3de"},
  {"pre": "", "rep": "a", "times": 311, "post": "@x.example", "address": null, "spelling": null, "name": null, "key": null},
  {"pre": "", "rep": "é", "times": 155, "post": "@x.example", "address": "ééé…(320 octets)", "spelling": "same", "name": null, "key": "a41d65d27a4a562e592267079b1efaac"},
  {"pre": "", "rep": "é", "times": 156, "post": "@x.example", "address": null, "spelling": null, "name": null, "key": null},
  {"pre": "Long <", "rep": "a", "times": 2990, "post": "@x.example>", "address": null, "spelling": null, "name": null, "key": null},
  {"pre": "", "rep": "漢", "times": 990, "post": "@cjk.example", "address": null, "spelling": null, "name": null, "key": null},
  {"raw": "a@x.example <b@y.example> trailing>", "address": null, "spelling": null, "name": null, "key": null},
  {"raw": "not an address", "address": null, "spelling": null, "name": null, "key": null},
  {"raw": "Jane <jane@acme>", "address": null, "spelling": null, "name": null, "key": null},
  {"raw": "<>", "address": null, "spelling": null, "name": null, "key": null},
  {"raw": "", "address": null, "spelling": null, "name": null, "key": null}
]
$cases$::jsonb) as t(raw text, pre text, rep text, times int, post text, address text, spelling text, name text, key text);
-- "aaa…(320 octets)" / "same": the address is the header itself, lowercased (it is too long to write out twice)
update sender_cases set address = translate(header, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz') where address like '%…(320 octets)';
update sender_cases set spelling = header where spelling = 'same';
grant select on sender_cases to authenticated;

-- The whitespace the address parse trims and refuses (send_to's and sender_spelling's \s) is the database's: these code
-- points, exactly, on this database's ctype — customers.ts mirrors them; on a database where they differ, this fails.
do $$
declare v_db text; v_doc text;
begin
  select string_agg(i::text, ',' order by i) into v_db
    from generate_series(1, 1114111) i where (i < 55296 or i > 57343) and chr(i) ~ '\s';
  select string_agg(x::text, ',' order by x::int) into v_doc from jsonb_array_elements_text($spaces$
[9, 10, 11, 12, 13, 28, 29, 30, 31, 32, 133, 160, 5760, 8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288]
$spaces$::jsonb) x;
  if v_db is distinct from v_doc then
    insert into cs_failures values (format('this database''s \s is {%s}, the mirrored set is {%s}', v_db, v_doc));
  end if;
end $$;

create function pg_temp.sender_rules() returns text language plpgsql as $f$
declare c record; v_bad text := '';
begin
  for c in select * from sender_cases loop
    if public.customer_address(c.header) is distinct from c.address then
      v_bad := v_bad || format('; customer_address(%s) = %L (expected %L)', left(c.header, 60), left(public.customer_address(c.header), 60), left(c.address, 60));
    end if;
    if public.sender_spelling(c.header) is distinct from c.spelling then
      v_bad := v_bad || format('; sender_spelling(%s) = %L (expected %L)', left(c.header, 60), left(public.sender_spelling(c.header), 60), left(c.spelling, 60));
    end if;
    if public.customer_name(c.header) is distinct from c.name then
      v_bad := v_bad || format('; customer_name(%s) = %L (expected %L)', left(c.header, 60), public.customer_name(c.header), c.name);
    end if;
    if public.customer_key(public.customer_address(c.header)) is distinct from c.key then
      v_bad := v_bad || format('; customer_key(customer_address(%s)) = %L (expected %L)', left(c.header, 60), public.customer_key(public.customer_address(c.header)), c.key);
    end if;
  end loop;
  if public.customer_address(null) is not null or public.customer_name(null) is not null or public.customer_key(null) is not null then
    v_bad := v_bad || '; a missing sender came back as something';
  end if;
  return nullif(v_bad, '');
end $f$;
grant execute on function pg_temp.sender_rules() to authenticated;
do $$
begin
  insert into cs_failures select 'sender rule' || pg_temp.sender_rules() where pg_temp.sender_rules() is not null;
end $$;

do $$
declare c record;
begin
  -- the plus-addressed mailbox (a hint only: never merged)
  if public.customer_mailbox('jane.doe+quotes@acme.example') is distinct from 'jane.doe@acme.example'
     or public.customer_mailbox('jane.doe@acme.example') is distinct from 'jane.doe@acme.example' then
    insert into cs_failures values ('customer_mailbox does not strip a plus tag (or strips something else)');
  end if;
  -- the fold: case and accents, nothing else
  if public.search_fold('São Paulo ZÜRICH Ærø') is distinct from 'sao paulo zurich ærø' then
    insert into cs_failures values (format('search_fold folded to %L', public.search_fold('São Paulo ZÜRICH Ærø')));
  end if;
  -- the reply language: the phrasebook's subject words (packages/core draft/phrasebook.ts — customers.test.ts compares)
  for c in select * from (values
    ('Quotation CNSHA → NLRTM', 'en'), ('Offerte NLVEN → DEFRA', 'nl'), ('Angebot BRSAO → DEHAM', 'de'),
    ('Cotización CNSHA → ESVLC', 'es'), ('Cotação BRSSZ → PTLIS', 'pt'), ('报价 CNSHA → NLRTM', 'zh'),
    ('Re: Quotation CNSHA', null), ('Quotations', null), ('quotation CNSHA', null), (null, null)
  ) as t(subject, lang) loop
    if public.draft_language(c.subject) is distinct from c.lang then
      insert into cs_failures values (format('draft_language(%L) = %L (expected %L)', c.subject, public.draft_language(c.subject), c.lang));
    end if;
  end loop;
  -- the lane: codes when they have a code's shape, the place as written else; the mode from the request's own list
  if public.request_lane('{"origin":{"raw":"Shanghai","unlocode":"CNSHA","iata":""},"destination":{"raw":"Rotterdam","unlocode":"NLRTM"}}', false) is distinct from 'CNSHA → NLRTM'
     or public.request_lane('{"origin":{"raw":"Shanghai","unlocode":"CNSHA","iata":""},"destination":{"raw":"Rotterdam","unlocode":"NLRTM"}}', true) is distinct from 'Shanghai (CNSHA) → Rotterdam (NLRTM)'
     or public.request_lane('{"origin":{"raw":"Amsterdam","unlocode":"","iata":"AMS"},"destination":{"raw":"  New\nYork ","iata":"JFK"}}', true) is distinct from 'Amsterdam (AMS) → New York (JFK)'
     or public.request_lane('{"origin":{"raw":"Ningbo","unlocode":"ningbo"},"destination":{"raw":"","unlocode":"DEHAM"}}', false) is distinct from 'Ningbo → DEHAM'
     or public.request_lane('{"origin":{"raw":"Venlo"}}', false) is distinct from 'Venlo → ?'
     or public.request_lane('{"origin":"Shanghai"}', false) is not null
     or public.request_lane('"text"', false) is not null
     or public.request_lane(null, false) is not null then
    insert into cs_failures values ('request_lane: a lane is not as specified');
  end if;
  if public.request_mode('{"mode":"FCL"}') is distinct from 'FCL' or public.request_mode('{"mode":"UNKNOWN"}') is not null
     or public.request_mode('{"mode":"<b>"}') is not null or public.request_mode('[1]') is not null then
    insert into cs_failures values ('request_mode: a mode is not as specified');
  end if;
end $$;

-- ── 2. the fixture ──
insert into public.tenants (id, name) values
  ('0e440000-0000-4000-8000-0000000000a1', 'Customers Tenant'),
  ('0e440000-0000-4000-8000-0000000000b1', 'Customers Other Tenant'),
  ('0e440000-0000-4000-8000-0000000000c1', 'Customers Worker Tenant');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000', '1e440000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'cs-reviewer@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000', '1e440000-0000-4000-8000-0000000000a2', 'authenticated', 'authenticated', 'cs-viewer@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000', '1e440000-0000-4000-8000-0000000000b1', 'authenticated', 'authenticated', 'cs-other@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000', '1e440000-0000-4000-8000-0000000000c1', 'authenticated', 'authenticated', 'cs-nobody@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000', '1e440000-0000-4000-8000-0000000000c3', 'authenticated', 'authenticated', 'cs-worker-desk@test.local', now(), now());
insert into public.profiles (user_id, tenant_id, role) values
  ('1e440000-0000-4000-8000-0000000000a1', '0e440000-0000-4000-8000-0000000000a1', 'reviewer'),
  ('1e440000-0000-4000-8000-0000000000a2', '0e440000-0000-4000-8000-0000000000a1', 'viewer'),
  ('1e440000-0000-4000-8000-0000000000b1', '0e440000-0000-4000-8000-0000000000b1', 'reviewer'),
  ('1e440000-0000-4000-8000-0000000000c3', '0e440000-0000-4000-8000-0000000000c1', 'reviewer');

-- Tenant A. Jane writes three ways (a display name, bare, "Doe, Jane" in capitals) and once from a plus-addressed mailbox;
-- Piet, Zoë and ops@promo.example write too; one header is no address at all. Every body is a canary.
insert into public.quote_requests (id, tenant_id, source, from_email, subject, body, status, escalation_reason, injection_flag, archived_at, extraction, created_at) values
  ('0c440000-0000-4000-8000-0000000000a1', '0e440000-0000-4000-8000-0000000000a1', 'sample', 'Jane Doe <Jane.Doe@Acme.example>', 'RFQ 2x40HC Shanghai - Rotterdam', 'BODYCANARY-1', 'awaiting_review', null, true, null,
   '{"mode":"FCL","origin":{"raw":"Shanghai","unlocode":"CNSHA","iata":"","country":"CN","postcode":""},"destination":{"raw":"Rotterdam","unlocode":"NLRTM","iata":"","country":"NL","postcode":""},"requester_company":"Acme Trading"}', pg_temp.ago(10)),
  ('0c440000-0000-4000-8000-0000000000a2', '0e440000-0000-4000-8000-0000000000a1', 'sample', 'jane.doe@acme.example', 'Air AMS-JFK 300 kg', 'BODYCANARY-2', 'awaiting_review', null, false, null,
   '{"mode":"AIR","origin":{"raw":"Amsterdam","unlocode":"","iata":"AMS","country":"NL","postcode":""},"destination":{"raw":"New York","unlocode":"","iata":"JFK","country":"US","postcode":""}}', pg_temp.ago(5)),
  ('0c440000-0000-4000-8000-0000000000a3', '0e440000-0000-4000-8000-0000000000a1', 'sample', '"Doe, Jane" <JANE.DOE@ACME.EXAMPLE>', 'LCL Ningbo to Hamburg?', 'BODYCANARY-3', 'escalated', 'missing_required_field', false, now(),
   '{"mode":"LCL","origin":{"raw":"Ningbo","unlocode":null,"iata":null,"country":"CN","postcode":null},"destination":{"raw":"Hamburg","unlocode":"DEHAM","iata":null,"country":"DE","postcode":null}}', pg_temp.ago(2)),
  ('0c440000-0000-4000-8000-0000000000a4', '0e440000-0000-4000-8000-0000000000a1', 'sample', 'Jane Doe <jane.doe+quotes@acme.example>', 'Second mailbox test', 'BODYCANARY-4', 'escalated', 'low_confidence', false, null, null, pg_temp.ago(1)),
  ('0c440000-0000-4000-8000-0000000000a5', '0e440000-0000-4000-8000-0000000000a1', 'sample', 'Piet Bakker <piet@bakker-transport.example>', 'Offerte LTL Venlo - Frankfurt', 'BODYCANARY-5', 'awaiting_review', null, false, null,
   '{"mode":"LTL","origin":{"raw":"Venlo","unlocode":"NLVEN","iata":null,"country":"NL","postcode":"5928"},"destination":{"raw":"Frankfurt","unlocode":"DEFRA","iata":null,"country":"DE","postcode":"60311"}}', pg_temp.ago(3)),
  ('0c440000-0000-4000-8000-0000000000a6', '0e440000-0000-4000-8000-0000000000a1', 'sample', 'Zoë Müller <zoe@muller.example>', 'Anfrage São Paulo → Hamburg', 'BODYCANARY-6', 'awaiting_review', null, false, null,
   '{"mode":"FCL","origin":{"raw":"São Paulo","unlocode":"BRSAO","iata":null,"country":"BR","postcode":null},"destination":{"raw":"Hamburg","unlocode":"DEHAM","iata":null,"country":"DE","postcode":null}}', pg_temp.ago(4)),
  ('0c440000-0000-4000-8000-0000000000a7', '0e440000-0000-4000-8000-0000000000a1', 'sample', 'not an address', 'Unreadable sender', 'BODYCANARY-7', 'escalated', 'ambiguous_request', false, null, null, pg_temp.ago(6)),
  ('0c440000-0000-4000-8000-0000000000a8', '0e440000-0000-4000-8000-0000000000a1', 'sample', 'ops@promo.example', 'Promo code 100%sure off_now', 'BODYCANARY-8', 'received', null, false, null, null, pg_temp.ago(7)),
  ('0c440000-0000-4000-8000-0000000000a9', '0e440000-0000-4000-8000-0000000000a1', 'sample', 'ops@promo.example', 'Promo code 100Xsure offXnow', 'BODYCANARY-9', 'received', null, false, null, null, pg_temp.ago(7, 1)),
  ('0c440000-0000-4000-8000-0000000000aa', '0e440000-0000-4000-8000-0000000000a1', 'sample', 'ops@promo.example', 'Quote for O''Reilly Freight', 'BODYCANARY-10', 'error', null, false, null, null, pg_temp.ago(8)),
  ('0c440000-0000-4000-8000-0000000000ab', '0e440000-0000-4000-8000-0000000000a1', 'sample', 'ops@promo.example', 'Path C:\temp\rates and tempXrates', 'BODYCANARY-11', 'received', null, false, null, null, pg_temp.ago(8, 1)),
  ('0c440000-0000-4000-8000-0000000000ac', '0e440000-0000-4000-8000-0000000000a1', 'sample', 'ops@promo.example', 'Long: ' || repeat('lorem ipsum ', 20) || 'Kaohsiung needle at the end', 'BODYCANARY-12', 'received', null, false, null, null, pg_temp.ago(9));
-- Tenant B: the same Jane (the same address), and a sender only B has. A's search must never see B's canary.
insert into public.quote_requests (id, tenant_id, source, from_email, subject, body, status, extraction, created_at) values
  ('0c440000-0000-4000-8000-0000000000b1', '0e440000-0000-4000-8000-0000000000b1', 'sample', 'Jane Doe <jane.doe@acme.example>', 'B Rotterdam request BCANARY', 'BODYCANARY-B1', 'awaiting_review',
   '{"mode":"FCL","origin":{"raw":"Shanghai","unlocode":"CNSHA"},"destination":{"raw":"Rotterdam","unlocode":"NLRTM"}}', pg_temp.ago(1)),
  ('0c440000-0000-4000-8000-0000000000b2', '0e440000-0000-4000-8000-0000000000b1', 'sample', 'piet-b@other.example', 'B only Bakker', 'BODYCANARY-B2', 'received', null, pg_temp.ago(2));

-- quotes (customer-facing totals; the snapshot's lines are canaries the reads never return), drafts (the reply's subject
-- carries the language; its body is a canary), and a stored pricing result with a buy amount
insert into public.quotes (request_id, tenant_id, quote_version, mode, currency, total_minor, option_count, validity_through, breakdown_snapshot) values
  ('0c440000-0000-4000-8000-0000000000a1', '0e440000-0000-4000-8000-0000000000a1', 2, 'FCL', 'EUR', 234000, 2, current_date + 14,
   '{"quote_version":2,"note":"SNAPCANARY","options":[{"lines":[{"code":"BAS","sell":{"minor":"55501","currency":"EUR"}}]}]}'),
  ('0c440000-0000-4000-8000-0000000000a2', '0e440000-0000-4000-8000-0000000000a1', 2, 'AIR', 'USD', 98050, 1, current_date + 7, '{"note":"SNAPCANARY"}'),
  ('0c440000-0000-4000-8000-0000000000a5', '0e440000-0000-4000-8000-0000000000a1', 2, 'LTL', 'EUR', 81000, 1, current_date + 10, '{"note":"SNAPCANARY"}'),
  ('0c440000-0000-4000-8000-0000000000a6', '0e440000-0000-4000-8000-0000000000a1', 2, 'FCL', 'EUR', 410000, 1, current_date + 14, '{"note":"SNAPCANARY"}');
insert into public.drafts (request_id, tenant_id, subject, body) values
  ('0c440000-0000-4000-8000-0000000000a1', '0e440000-0000-4000-8000-0000000000a1', 'Quotation CNSHA → NLRTM', 'DRAFTBODYCANARY-1'),
  ('0c440000-0000-4000-8000-0000000000a2', '0e440000-0000-4000-8000-0000000000a1', 'Quotation AMS → JFK', 'DRAFTBODYCANARY-2'),
  ('0c440000-0000-4000-8000-0000000000a5', '0e440000-0000-4000-8000-0000000000a1', 'Offerte NLVEN → DEFRA', 'DRAFTBODYCANARY-5'),
  ('0c440000-0000-4000-8000-0000000000a6', '0e440000-0000-4000-8000-0000000000a1', 'Angebot BRSAO → DEHAM', 'DRAFTBODYCANARY-6');
insert into public.quote_internals (request_id, tenant_id, pricing_result) values
  ('0c440000-0000-4000-8000-0000000000a1', '0e440000-0000-4000-8000-0000000000a1', '{"kind":"priced","buy_canary":987654,"margin":"MARGINCANARY"}');
-- a2 was approved and sent (the state machine's own settings)
select set_config('quoteagent.allow_sending', 'on', true);
update public.quote_requests set status = 'sending' where id = '0c440000-0000-4000-8000-0000000000a2';
select set_config('quoteagent.allow_sending', 'off', true);
select set_config('quoteagent.allow_sent', 'on', true);
update public.quote_requests set status = 'sent' where id = '0c440000-0000-4000-8000-0000000000a2';
select set_config('quoteagent.allow_sent', 'off', true);

-- request_search holds exactly what the functions derive, for every request (the address is send_to's, lowercased, when within 320 octets)
create function pg_temp.search_rows_agree() returns text language sql stable as $f$
  select string_agg(format('request %s: request_search %s, derived %s', q.id, to_jsonb(s), to_jsonb(public.request_search_row(q))), '; ')
    from public.quote_requests q
    left join public.request_search s on s.request_id = q.id
   where q.tenant_id in ('0e440000-0000-4000-8000-0000000000a1', '0e440000-0000-4000-8000-0000000000b1', '0e440000-0000-4000-8000-0000000000c1')
     and (s.request_id is null or to_jsonb(s) is distinct from to_jsonb(public.request_search_row(q))
          or s.sender_address is distinct from (select translate(a, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz') from public.send_to(q) a where octet_length(a) <= 320))
$f$;
do $$
begin
  insert into cs_failures select 'request_search: ' || pg_temp.search_rows_agree() where pg_temp.search_rows_agree() is not null;
  if (select count(*) from public.request_search where tenant_id in ('0e440000-0000-4000-8000-0000000000a1', '0e440000-0000-4000-8000-0000000000b1')) <> 14 then
    insert into cs_failures values ('request_search does not hold one row per fixture request');
  end if;
end $$;

-- it follows the request: inserted by the worker's role, edited, re-queued (clear_extraction_on_requeue nulls the extraction)
set local role service_role;
insert into public.quote_requests (id, tenant_id, source, from_email, subject, body, status, escalation_reason, extraction)
values ('0c440000-0000-4000-8000-0000000000c1', '0e440000-0000-4000-8000-0000000000c1', 'sample', 'Worker <Worker@Ingest.example>', 'worker insert', 'x',
        'escalated', 'low_confidence', '{"mode":"RAIL","origin":{"raw":"Duisburg","unlocode":"DEDUI"},"destination":{"raw":"Xi''an","unlocode":"CNXIY"}}');
reset role;
do $$
begin
  if (select s.sender_address || ' ' || s.lane || ' ' || s.mode from public.request_search s where s.request_id = '0c440000-0000-4000-8000-0000000000c1')
     is distinct from 'worker@ingest.example DEDUI → CNXIY RAIL' then
    insert into cs_failures values ('request_search: a request inserted by the service role is not there as derived');
  end if;
  update public.quote_requests set subject = 'worker edited' where id = '0c440000-0000-4000-8000-0000000000c1';
  if (select strpos(s.search_text, 'worker edited') > 0 from public.request_search s where s.request_id = '0c440000-0000-4000-8000-0000000000c1') is not true then
    insert into cs_failures values ('request_search: an edited subject did not reach it');
  end if;
  update public.quote_requests set status = 'received', escalation_reason = null where id = '0c440000-0000-4000-8000-0000000000c1';
  if (select s.lane is not null or s.mode is not null or strpos(s.search_text, 'dedui') > 0 from public.request_search s
       where s.request_id = '0c440000-0000-4000-8000-0000000000c1') is not false then
    insert into cs_failures values ('request_search: a re-queue (the extraction cleared) left the old lane searchable');
  end if;
  insert into cs_failures select 'request_search after the edits: ' || pg_temp.search_rows_agree() where pg_temp.search_rows_agree() is not null;
end $$;

-- it never blocks a request write (tenant C, whose desk member c3 reads it below): a 3,000-character ASCII address, 990
-- CJK characters, a 100 KB subject, malformed extractions, and a long Hangul subject whose match sits mid-way
do $$
begin
  insert into public.quote_requests (id, tenant_id, source, from_email, subject, body, status, extraction) values
    -- incompressible on purpose (a repeated letter compresses below the btree limit and would prove nothing)
    ('0c440000-0000-4000-8000-0000000000d1', '0e440000-0000-4000-8000-0000000000c1', 'sample',
     'Long <' || left((select string_agg(md5(i::text), '' order by i) from generate_series(1, 94) i), 2990) || '@x.example>', 'Long ascii sender', 'x', 'received', null),
    ('0c440000-0000-4000-8000-0000000000d2', '0e440000-0000-4000-8000-0000000000c1', 'sample',
     (select string_agg(chr(19968 + (i * 7919) % 20000), '' order by i) from generate_series(1, 990) i) || '@cjk.example',
     (select string_agg(chr(19968 + (i * 104729) % 20000), '' order by i) from generate_series(1, 990) i), 'x', 'received', null),
    ('0c440000-0000-4000-8000-0000000000d3', '0e440000-0000-4000-8000-0000000000c1', 'sample', 'Big <big@subject.example>', 'Hefty ' || repeat('subject words ', 7300), 'x', 'received', null),
    ('0c440000-0000-4000-8000-0000000000d4', '0e440000-0000-4000-8000-0000000000c1', 'sample', 'Odd <odd@extraction.example>', 'Malformed extraction', 'x', 'received',
     '{"origin": 5, "destination": [1, 2], "mode": {"x": 1}, "requester_company": 7}'),
    ('0c440000-0000-4000-8000-0000000000d5', '0e440000-0000-4000-8000-0000000000c1', 'sample', 'Str <str@extraction.example>', 'Extraction is a string', 'x', 'received', '"just text"'),
    ('0c440000-0000-4000-8000-0000000000d6', '0e440000-0000-4000-8000-0000000000c1', 'sample', 'Kim <kim@hangul.example>',
     repeat('가나다라 ', 20) || '부산항' || repeat(' 마바사', 40), 'x', 'received', null);
  if (select count(*) from public.request_search s where s.request_id in ('0c440000-0000-4000-8000-0000000000d1', '0c440000-0000-4000-8000-0000000000d2',
        '0c440000-0000-4000-8000-0000000000d3', '0c440000-0000-4000-8000-0000000000d4', '0c440000-0000-4000-8000-0000000000d5', '0c440000-0000-4000-8000-0000000000d6')) <> 6 then
    insert into cs_failures values ('an odd request has no request_search row');
  end if;
  insert into cs_failures select 'request_search after the odd writes: ' || pg_temp.search_rows_agree() where pg_temp.search_rows_agree() is not null;
exception when others then
  insert into cs_failures values (format('a request write was blocked: %s %s', sqlstate, sqlerrm));
end $$;

-- ── 3. the checks, as functions (the mutation section re-runs them against each mutant) ──
-- An expected refusal: null when `p_sql` raises `p_state`, else what happened.
create function pg_temp.refused(p_sql text, p_state text) returns text language plpgsql as $f$
begin
  execute p_sql;
  return format('%s was not refused (expected %s)', p_sql, p_state);
exception when others then
  if sqlstate = p_state then return null; end if;
  return format('%s raised %s %s (expected %s)', p_sql, sqlstate, sqlerrm, p_state);
end $f$;

-- Every key at any depth from the allowlist; no forbidden key; no canary anywhere in the text.
create function pg_temp.allowlisted(v jsonb, p_allowed text[]) returns text language plpgsql as $f$
declare
  v_keys text[];
  v_bad text;
  v_forbidden text[] := array['from_email', 'body', 'edited_body', 'extraction', 'breakdown_snapshot', 'pricing_result', 'internals',
                              'buy', 'cost', 'margin', 'sell', 'rate', 'amount', 'lines', 'tenant_id', 'model', 'est_cost_usd',
                              'fingerprint', 'approval_fingerprint', 'actor_email', 'detail', 'outcome_detail'];
begin
  select array_agg(distinct k) into v_keys
    from jsonb_path_query(v, 'strict $.**') j, lateral jsonb_object_keys(case when jsonb_typeof(j) = 'object' then j else '{}'::jsonb end) k;
  if exists (select 1 from unnest(v_keys) k where k = any (v_forbidden)) then
    return format('a forbidden key came back: %s', (select string_agg(k, ', ') from unnest(v_keys) k where k = any (v_forbidden)));
  end if;
  if exists (select 1 from unnest(v_keys) k where not k = any (p_allowed)) then
    return format('a key outside the allowlist came back: %s', (select string_agg(k, ', ') from unnest(v_keys) k where not k = any (p_allowed)));
  end if;
  select c into v_bad from unnest(array['BODYCANARY', 'DRAFTBODYCANARY', '987654', 'MARGINCANARY', 'SNAPCANARY', '55501', 'BCANARY', 'piet-b']) c
   where strpos(v::text, c) > 0 limit 1;
  if v_bad is not null then return format('a canary came back: %s', v_bad); end if;
  return null;
end $f$;

create function pg_temp.list_allowed() returns text[] language sql immutable as $f$
  select array['total', 'unreadable', 'offset', 'limit', 'items', 'key', 'address', 'domain', 'name', 'first_at', 'last_at',
               'requests', 'quoted', 'awaiting', 'escalated', 'other', 'languages', 'language', 'n', 'modes', 'mode', 'lanes', 'lane']
$f$;
create function pg_temp.detail_allowed() returns text[] language sql immutable as $f$
  select pg_temp.list_allowed() || array['customer', 'names', 'spellings', 'related', 'history', 'id', 'subject', 'received_at',
                                         'status', 'reason', 'archived', 'flagged', 'quote', 'total_minor', 'currency', 'options', 'valid_until']
$f$;
create function pg_temp.search_allowed() returns text[] language sql immutable as $f$
  select array['results', 'type', 'id', 'title', 'subtitle', 'snippet', 'field', 'at', 'status', 'archived', 'lane', 'mode', 'count',
               'total_minor', 'currency']
$f$;

-- The search's results as "type:id" in order (customers, then requests, then quotes).
create function pg_temp.ids(v jsonb) returns text language sql immutable as $f$
  select coalesce(string_agg((r ->> 'type') || ':' || (r ->> 'id'), ' ' order by o), '')
    from jsonb_array_elements(v -> 'results') with ordinality x(r, o)
$f$;
create function pg_temp.short(p_id text) returns text language sql immutable as $f$ select right(p_id, 2) $f$;
-- The same, with request ids shortened to their last two hex digits (a1 … ac) for readable expectations.
create function pg_temp.hits(v jsonb) returns text language sql immutable as $f$
  select coalesce(string_agg((r ->> 'type') || ':' || case when r ->> 'type' = 'customer' then left(r ->> 'id', 6) else right(r ->> 'id', 2) end, ' ' order by o), '')
    from jsonb_array_elements(v -> 'results') with ordinality x(r, o)
$f$;

-- Tenant A's list, as its reviewer sees it.
create function pg_temp.list_a() returns text language plpgsql as $f$
declare
  v jsonb := public.customer_list(0, 50);
  v_bad text := pg_temp.allowlisted(v, pg_temp.list_allowed());
  j jsonb;
begin
  if v_bad is not null then return 'customer_list: ' || v_bad; end if;
  if (v ->> 'total')::int is distinct from 5 or (v ->> 'unreadable')::int is distinct from 1 then
    return format('customer_list: total %s, unreadable %s (expected 5 and 1)', v ->> 'total', v ->> 'unreadable');
  end if;
  if (select string_agg(i ->> 'address', ' ' order by o) from jsonb_array_elements(v -> 'items') with ordinality x(i, o))
     is distinct from 'jane.doe+quotes@acme.example jane.doe@acme.example piet@bakker-transport.example zoe@muller.example ops@promo.example' then
    return format('customer_list: the customers or their order: %s', (select string_agg(i ->> 'address', ' ') from jsonb_array_elements(v -> 'items') i));
  end if;
  j := (select i from jsonb_array_elements(v -> 'items') i where i ->> 'address' = 'jane.doe@acme.example');
  if j is distinct from jsonb_build_object(
       'key', '7f0da4d2d19e78ed57e07f9f61e86546', 'address', 'jane.doe@acme.example', 'domain', 'acme.example', 'name', 'Doe, Jane',
       'first_at', pg_temp.ago(10), 'last_at', pg_temp.ago(2), 'requests', 3, 'quoted', 2, 'awaiting', 1, 'escalated', 1, 'other', 0,
       'languages', jsonb_build_array(jsonb_build_object('language', 'en', 'n', 2)),
       'modes', jsonb_build_array(jsonb_build_object('mode', 'AIR', 'n', 1), jsonb_build_object('mode', 'FCL', 'n', 1), jsonb_build_object('mode', 'LCL', 'n', 1)),
       'lanes', jsonb_build_array(jsonb_build_object('lane', 'AMS → JFK', 'n', 1), jsonb_build_object('lane', 'CNSHA → NLRTM', 'n', 1), jsonb_build_object('lane', 'Ningbo → DEHAM', 'n', 1))) then
    return format('customer_list: Jane is %s', j);
  end if;
  j := (select i from jsonb_array_elements(v -> 'items') i where i ->> 'address' = 'ops@promo.example');
  if (j ->> 'requests')::int is distinct from 5 or (j ->> 'other')::int is distinct from 5 or (j ->> 'quoted')::int is distinct from 0
     or j -> 'name' <> 'null'::jsonb or j -> 'languages' <> '[]'::jsonb or j -> 'lanes' <> '[]'::jsonb then
    return format('customer_list: ops@promo.example is %s', j);
  end if;
  j := (select i from jsonb_array_elements(v -> 'items') i where i ->> 'address' = 'piet@bakker-transport.example');
  if j -> 'languages' is distinct from '[{"language": "nl", "n": 1}]'::jsonb or (j ->> 'awaiting')::int is distinct from 1 then
    return format('customer_list: Piet is %s', j);
  end if;
  -- paging
  v := public.customer_list(0, 2);
  if (select string_agg(i ->> 'address', ' ' order by o) from jsonb_array_elements(v -> 'items') with ordinality x(i, o)) is distinct from 'jane.doe+quotes@acme.example jane.doe@acme.example'
     or (v ->> 'total')::int <> 5 then
    return format('customer_list(0, 2): %s', v);
  end if;
  v := public.customer_list(4, 2);
  if (select string_agg(i ->> 'address', ' ') from jsonb_array_elements(v -> 'items') i) is distinct from 'ops@promo.example' then
    return format('customer_list(4, 2): %s', v);
  end if;
  return null;
end $f$;

-- Jane's page, as tenant A's member sees it.
create function pg_temp.detail_a() returns text language plpgsql as $f$
declare
  v jsonb := public.customer_detail('7f0da4d2d19e78ed57e07f9f61e86546', 0, 50);
  v_bad text := pg_temp.allowlisted(v, pg_temp.detail_allowed());
  h jsonb;
begin
  if v_bad is not null then return 'customer_detail: ' || v_bad; end if;
  if v -> 'customer' ->> 'address' is distinct from 'jane.doe@acme.example' or (v -> 'customer' ->> 'requests')::int is distinct from 3
     or v -> 'customer' -> 'names' is distinct from '["Doe, Jane", "Jane Doe"]'::jsonb
     or v -> 'customer' -> 'spellings' is distinct from '["JANE.DOE@ACME.EXAMPLE", "jane.doe@acme.example", "Jane.Doe@Acme.example"]'::jsonb then
    return format('customer_detail: Jane is %s', v -> 'customer');
  end if;
  if v -> 'related' is distinct from jsonb_build_array(jsonb_build_object(
       'key', 'b6bb7468fc86fd8f6b232269d2b4c4c0', 'address', 'jane.doe+quotes@acme.example', 'requests', 1, 'last_at', pg_temp.ago(1))) then
    return format('customer_detail: the plus-addressed mailbox beside Jane is %s', v -> 'related');
  end if;
  h := v -> 'history';
  if (h ->> 'total')::int is distinct from 3
     or (select string_agg(right(i ->> 'id', 2), ' ' order by o) from jsonb_array_elements(h -> 'items') with ordinality x(i, o)) is distinct from 'a3 a2 a1' then
    return format('customer_detail: Jane''s history is %s', h);
  end if;
  if h -> 'items' -> 0 is distinct from jsonb_build_object(
       'id', '0c440000-0000-4000-8000-0000000000a3', 'subject', 'LCL Ningbo to Hamburg?', 'received_at', pg_temp.ago(2), 'status', 'escalated',
       'reason', 'missing_required_field', 'archived', true, 'flagged', false, 'mode', 'LCL', 'lane', 'Ningbo → DEHAM', 'language', null, 'quote', null)
     or h -> 'items' -> 1 -> 'quote' is distinct from jsonb_build_object('total_minor', '98050', 'currency', 'USD', 'options', 1, 'valid_until', current_date + 7)
     or h -> 'items' -> 1 ->> 'status' is distinct from 'sent' or h -> 'items' -> 1 ->> 'language' is distinct from 'en'
     or h -> 'items' -> 2 -> 'quote' ->> 'total_minor' is distinct from '234000' or (h -> 'items' -> 2 ->> 'flagged')::boolean is not true
     or h -> 'items' -> 2 ->> 'lane' is distinct from 'CNSHA → NLRTM' then
    return format('customer_detail: a history item is wrong: %s', h -> 'items');
  end if;
  v := public.customer_detail('7f0da4d2d19e78ed57e07f9f61e86546', 1, 1);
  if (v -> 'history' ->> 'total')::int <> 3 or (select string_agg(right(i ->> 'id', 2), ' ') from jsonb_array_elements(v -> 'history' -> 'items') i) is distinct from 'a2' then
    return format('customer_detail(…, 1, 1): %s', v -> 'history');
  end if;
  v := public.customer_detail('b6bb7468fc86fd8f6b232269d2b4c4c0', 0, 50);
  if v -> 'related' -> 0 ->> 'address' is distinct from 'jane.doe@acme.example' or (v -> 'customer' ->> 'requests')::int <> 1 then
    return format('customer_detail: the plus-addressed mailbox does not point back at Jane: %s', v);
  end if;
  return null;
end $f$;

-- Tenant A's searches.
create function pg_temp.search_a() returns text language plpgsql as $f$
declare
  v jsonb;
  v_bad text;
  c record;
begin
  for c in select * from (values
    ('jane',                'customer:b6bb74 customer:7f0da4 request:a4 request:a3 quote:a2 quote:a1'),
    ('JANE',                'customer:b6bb74 customer:7f0da4 request:a4 request:a3 quote:a2 quote:a1'),
    ('cnsha',               'quote:a1'),
    ('shanghai rotterdam',  'quote:a1'),
    ('rotterdam   jane',    'quote:a1'),
    ('jane hamburg',        'request:a3'),
    ('sao paulo',           'quote:a6'),
    ('são',                 'quote:a6'),
    ('muller',              'customer:260b8c quote:a6'),
    ('acme trading',        'quote:a1'),
    ('100%sure',            'request:a8'),
    ('off_now',             'request:a8'),
    ('temp\rates',          'request:ab'),
    ('o''reilly',           'request:aa'),
    ('kaohsiung',           'request:ac'),
    ('not an address',      'request:a7'),
    ('''; drop table public.quote_requests; --', ''),
    ('bakker',              'customer:fe3013 quote:a5'),
    ('ab',                  ''),
    ('%%%',                 ''),
    ('_',                   ''),
    ('',                    ''),
    ('   ',                 ''),
    ('bcanary',             ''),
    ('zzzqqq',              '')
  ) as t(q, expected) loop
    v := public.dashboard_search(c.q);
    v_bad := pg_temp.allowlisted(v, pg_temp.search_allowed());
    if v_bad is not null then return format('dashboard_search(%L): %s', c.q, v_bad); end if;
    if pg_temp.hits(v) is distinct from c.expected then
      return format('dashboard_search(%L) found %L (expected %L)', c.q, pg_temp.hits(v), c.expected);
    end if;
  end loop;
  -- what a result says
  v := public.dashboard_search('jane');
  if v -> 'results' -> 0 is distinct from jsonb_build_object(
       'type', 'customer', 'id', 'b6bb7468fc86fd8f6b232269d2b4c4c0', 'title', 'Jane Doe', 'subtitle', 'jane.doe+quotes@acme.example',
       'snippet', 'Jane Doe <jane.doe+quotes@acme.example>', 'field', 'sender', 'at', pg_temp.ago(1), 'count', 1)
     or v -> 'results' -> 1 ->> 'title' is distinct from 'Doe, Jane' or (v -> 'results' -> 1 ->> 'count')::int is distinct from 3 then
    return format('dashboard_search(jane): the customers are %s', v -> 'results');
  end if;
  if v -> 'results' -> 3 is distinct from jsonb_build_object(
       'type', 'request', 'id', '0c440000-0000-4000-8000-0000000000a3', 'title', 'LCL Ningbo to Hamburg?', 'subtitle', 'jane.doe@acme.example',
       'snippet', '"Doe, Jane" <JANE.DOE@ACME.EXAMPLE>', 'field', 'sender', 'at', pg_temp.ago(2), 'status', 'escalated', 'archived', true,
       'lane', 'Ningbo → DEHAM', 'mode', 'LCL', 'total_minor', null, 'currency', null) then
    return format('dashboard_search(jane): the escalated request reads %s', v -> 'results' -> 3);
  end if;
  if v -> 'results' -> 4 ->> 'total_minor' is distinct from '98050' or v -> 'results' -> 4 ->> 'currency' is distinct from 'USD'
     or v -> 'results' -> 4 ->> 'status' is distinct from 'sent' or v -> 'results' -> 4 ->> 'mode' is distinct from 'AIR' then
    return format('dashboard_search(jane): the sent quote reads %s', v -> 'results' -> 4);
  end if;
  v := public.dashboard_search('rotterdam jane');
  if v -> 'results' -> 0 ->> 'field' is distinct from 'subject' or v -> 'results' -> 0 ->> 'snippet' is distinct from 'RFQ 2x40HC Shanghai - Rotterdam' then
    return format('dashboard_search(rotterdam jane): the snippet is %s', v -> 'results' -> 0);
  end if;
  v := public.dashboard_search('cnsha');
  if v -> 'results' -> 0 ->> 'field' is distinct from 'lane' or v -> 'results' -> 0 ->> 'snippet' is distinct from 'Shanghai (CNSHA) → Rotterdam (NLRTM) · FCL' then
    return format('dashboard_search(cnsha): the snippet is %s', v -> 'results' -> 0);
  end if;
  v := public.dashboard_search('acme trading');
  if v -> 'results' -> 0 ->> 'field' is distinct from 'company' or v -> 'results' -> 0 ->> 'snippet' is distinct from 'Acme Trading' then
    return format('dashboard_search(acme trading): the snippet is %s', v -> 'results' -> 0);
  end if;
  -- a long field: a window of 120 characters around the match, marked where it was cut
  v := public.dashboard_search('kaohsiung');
  if left(v -> 'results' -> 0 ->> 'snippet', 1) <> '…' or strpos(v -> 'results' -> 0 ->> 'snippet', 'Kaohsiung needle at the end') = 0
     or char_length(v -> 'results' -> 0 ->> 'snippet') > 122 then
    return format('dashboard_search(kaohsiung): the snippet is %L', v -> 'results' -> 0 ->> 'snippet');
  end if;
  return null;
end $f$;

-- Tenant B's member: their own Jane and their own rows only; A's customers are not B's.
create function pg_temp.scope_b() returns text language plpgsql as $f$
declare v jsonb;
begin
  v := public.customer_list(0, 50);
  if (select string_agg(i ->> 'address', ' ' order by o) from jsonb_array_elements(v -> 'items') with ordinality x(i, o)) is distinct from 'jane.doe@acme.example piet-b@other.example'
     or (v ->> 'unreadable')::int <> 0 then
    return format('B''s customer_list: %s', v);
  end if;
  v := public.customer_detail('7f0da4d2d19e78ed57e07f9f61e86546', 0, 50);
  if (v -> 'customer' ->> 'requests')::int is distinct from 1 or (v -> 'history' ->> 'total')::int is distinct from 1
     or v -> 'history' -> 'items' -> 0 ->> 'id' is distinct from '0c440000-0000-4000-8000-0000000000b1' or v -> 'related' <> '[]'::jsonb
     or v -> 'customer' -> 'spellings' is distinct from '["jane.doe@acme.example"]'::jsonb then
    return format('B''s Jane: %s', v);
  end if;
  if pg_temp.refused('select public.customer_detail(''fe3013d662b560ab41baac0ff0e4f800'', 0, 50)', 'QA404') is not null then
    return 'B reading A''s customer (Piet): ' || pg_temp.refused('select public.customer_detail(''fe3013d662b560ab41baac0ff0e4f800'', 0, 50)', 'QA404');
  end if;
  v := public.dashboard_search('acme');
  if pg_temp.hits(v) is distinct from 'customer:7f0da4 request:b1' then
    return format('B''s search for acme: %s', pg_temp.hits(v));
  end if;
  if pg_temp.hits(public.dashboard_search('ningbo')) <> '' or pg_temp.hits(public.dashboard_search('promo')) <> ''
     or pg_temp.hits(public.dashboard_search('muller')) <> '' then
    return 'B''s search found tenant A''s rows';
  end if;
  return null;
end $f$;

-- The refusals of tenant A's reviewer: input bounds and keys.
create function pg_temp.bounds_a() returns text language plpgsql as $f$
declare v_bad text; c record;
begin
  for c in select * from (values
    ('select public.dashboard_search(null)'),
    ('select public.dashboard_search(repeat(''a'', 121))'),
    ('select public.dashboard_search(repeat(''jane '', 2000))'),
    ('select public.customer_list(null, 50)'),
    ('select public.customer_list(-1, 50)'),
    ('select public.customer_list(100001, 50)'),
    ('select public.customer_list(0, 0)'),
    ('select public.customer_list(0, 101)'),
    ('select public.customer_list(0, null)'),
    ('select public.customer_detail(null, 0, 50)'),
    ('select public.customer_detail(''zzz'', 0, 50)'),
    ('select public.customer_detail(''7F0DA4D2D19E78ED57E07F9F61E86546'', 0, 50)'),
    ('select public.customer_detail(''7f0da4d2d19e78ed57e07f9f61e86546'' || ''00'', 0, 50)'),
    ('select public.customer_detail(''jane.doe@acme.example'', 0, 50)'),
    ('select public.customer_detail(''7f0da4d2d19e78ed57e07f9f61e86546'', -1, 50)'),
    ('select public.customer_detail(''7f0da4d2d19e78ed57e07f9f61e86546'', 0, 201)')
  ) as t(q) loop
    v_bad := pg_temp.refused(c.q, '22023');
    if v_bad is not null then return v_bad; end if;
  end loop;
  -- a well-formed key no customer of this company has
  return pg_temp.refused('select public.customer_detail(''00000000000000000000000000000000'', 0, 50)', 'QA404');
end $f$;

-- Run a check as a member (or with no session: p_sub null).
-- The backfill (0044's own statement) over a legacy row — written before the trigger existed — whose sender could not be
-- indexed: it is filled (as unreadable) and the statement does not abort.
do $$
begin
  insert into public.tenants (id, name) values ('0e440000-0000-4000-8000-0000000000d9', 'Customers Legacy Tenant');
  alter table public.quote_requests disable trigger trg_request_search_insert;
  insert into public.quote_requests (id, tenant_id, source, from_email, subject, body, status) values
    ('0c440000-0000-4000-8000-0000000000d9', '0e440000-0000-4000-8000-0000000000d9', 'sample',
     (select string_agg(chr(19968 + (i * 6007) % 20000), '' order by i) from generate_series(1, 990) i) || '@legacy.example', 'Legacy row', 'x', 'received');
  alter table public.quote_requests enable trigger trg_request_search_insert;
  perform public.request_search_put(q) from public.quote_requests q
    where not exists (select 1 from public.request_search s where s.request_id = q.id);
  if not exists (select 1 from public.request_search s where s.request_id = '0c440000-0000-4000-8000-0000000000d9' and s.sender_address is null) then
    insert into cs_failures values ('the backfill did not fill the legacy row');
  end if;
exception when others then
  insert into cs_failures values (format('the backfill aborted on a legacy row: %s %s', sqlstate, sqlerrm));
end $$;

-- Tenant C's desk after the odd writes: every request stored and indexed; search and the customers still answer; the two
-- over-long senders count as unreadable; a long Hangul subject's snippet holds its match.
create function pg_temp.robust_c() returns text language plpgsql as $f$
declare v jsonb; v_bad text;
begin
  v := public.customer_list(0, 50);
  v_bad := pg_temp.allowlisted(v, pg_temp.list_allowed());
  if v_bad is not null then return 'C''s list: ' || v_bad; end if;
  if (v ->> 'unreadable')::int is distinct from 2
     or (select string_agg(i ->> 'address', ' ' order by i ->> 'address') from jsonb_array_elements(v -> 'items') i)
        is distinct from 'big@subject.example kim@hangul.example odd@extraction.example str@extraction.example worker@ingest.example' then
    return format('C''s list after the odd writes: %s', v);
  end if;
  if pg_temp.hits(public.dashboard_search('malformed')) <> 'request:d4' or pg_temp.hits(public.dashboard_search('hefty')) <> 'request:d3'
     or pg_temp.hits(public.dashboard_search('just text')) <> '' or pg_temp.hits(public.dashboard_search('long ascii')) <> 'request:d1' then
    return format('C''s search after the odd writes: %s / %s / %s', pg_temp.hits(public.dashboard_search('malformed')),
                  pg_temp.hits(public.dashboard_search('hefty')), pg_temp.hits(public.dashboard_search('long ascii')));
  end if;
  v := public.dashboard_search('부산항');
  if pg_temp.hits(v) <> 'request:d6' or strpos(v -> 'results' -> 0 ->> 'snippet', '부산항') = 0 or left(v -> 'results' -> 0 ->> 'snippet', 1) <> '…' then
    return format('the Hangul snippet does not hold its match: %s', v -> 'results' -> 0 ->> 'snippet');
  end if;
  return null;
end $f$;

create function pg_temp.as_member(p_sub text, p_check text) returns text language plpgsql as $f$
declare v text;
begin
  set local role authenticated;
  perform set_config('request.jwt.claims', case when p_sub is null then '' else format('{"sub":"%s"}', p_sub) end, true);
  execute p_check into v;
  reset role;
  return v;
end $f$;

-- ── 4. run the checks ──
do $$
declare v_bad text; v_r jsonb; v_v jsonb;
begin
  for v_bad in select x from (values
      (pg_temp.as_member('1e440000-0000-4000-8000-0000000000a1', 'select pg_temp.list_a()')),
      (pg_temp.as_member('1e440000-0000-4000-8000-0000000000a1', 'select pg_temp.detail_a()')),
      (pg_temp.as_member('1e440000-0000-4000-8000-0000000000a1', 'select pg_temp.search_a()')),
      (pg_temp.as_member('1e440000-0000-4000-8000-0000000000a1', 'select pg_temp.bounds_a()')),
      (pg_temp.as_member('1e440000-0000-4000-8000-0000000000a2', 'select pg_temp.list_a()')),
      (pg_temp.as_member('1e440000-0000-4000-8000-0000000000a2', 'select pg_temp.detail_a()')),
      (pg_temp.as_member('1e440000-0000-4000-8000-0000000000a2', 'select pg_temp.search_a()')),
      (pg_temp.as_member('1e440000-0000-4000-8000-0000000000b1', 'select pg_temp.scope_b()')),
      (pg_temp.as_member('1e440000-0000-4000-8000-0000000000c3', 'select pg_temp.robust_c()'))) t(x)
  where x is not null loop
    insert into cs_failures values (v_bad);
  end loop;

  -- a user with no company role, no session, anon
  for v_bad in select x from (values
      (pg_temp.as_member('1e440000-0000-4000-8000-0000000000c1', 'select pg_temp.refused(''select public.dashboard_search(''''jane'''')'', ''QA403'')')),
      (pg_temp.as_member('1e440000-0000-4000-8000-0000000000c1', 'select pg_temp.refused(''select public.customer_list(0, 50)'', ''QA403'')')),
      (pg_temp.as_member('1e440000-0000-4000-8000-0000000000c1', 'select pg_temp.refused(''select public.customer_detail(''''7f0da4d2d19e78ed57e07f9f61e86546'''', 0, 50)'', ''QA403'')')),
      (pg_temp.as_member(null, 'select pg_temp.refused(''select public.dashboard_search(''''jane'''')'', ''QA401'')')),
      (pg_temp.as_member(null, 'select pg_temp.refused(''select public.customer_list(0, 50)'', ''QA401'')')),
      (pg_temp.as_member(null, 'select pg_temp.refused(''select public.customer_detail(''''7f0da4d2d19e78ed57e07f9f61e86546'''', 0, 50)'', ''QA401'')'))) t(x)
  where x is not null loop
    insert into cs_failures values (v_bad);
  end loop;
end $$;

set local role anon;
do $$
declare v_bad text;
begin
  v_bad := coalesce(pg_temp.refused('select public.dashboard_search(''jane'')', '42501'), pg_temp.refused('select public.customer_list(0, 50)', '42501'),
                    pg_temp.refused('select public.customer_detail(''7f0da4d2d19e78ed57e07f9f61e86546'', 0, 50)', '42501'));
  if v_bad is not null then insert into cs_failures values ('anon: ' || v_bad); end if;
end $$;
reset role;

-- ── 5. the functions and indexes ──
do $$
declare f text;
begin
  foreach f in array array['public.customer_list(int, int)', 'public.customer_detail(text, int, int)', 'public.dashboard_search(text)'] loop
    if not exists (select 1 from pg_proc p where p.oid = f::regprocedure and p.prosecdef and p.provolatile = 's' and p.proconfig @> array['search_path=public']) then
      insert into cs_failures values (format('%s is not SECURITY DEFINER, STABLE, with a pinned search_path', f));
    end if;
    if not has_function_privilege('authenticated', f, 'EXECUTE') or has_function_privilege('anon', f, 'EXECUTE')
       or has_function_privilege('service_role', f, 'EXECUTE') then
      insert into cs_failures values (format('%s: EXECUTE is not authenticated-only', f));
    end if;
  end loop;
  -- the helpers and the trigger function: no API role (the trigger runs as its owner, so the worker needs none)
  foreach f in array array['public.search_fold(text)', 'public.sender_spelling(text)', 'public.customer_address(text)',
                           'public.request_search_text(text, text, jsonb)', 'public.request_lane(jsonb, boolean)', 'public.lane_end(jsonb, boolean)',
                           'public.request_mode(jsonb)', 'public.request_route_text(jsonb)', 'public.request_company(jsonb)', 'public.customer_key(text)',
                           'public.customer_mailbox(text)', 'public.customer_name(text)', 'public.draft_language(text)',
                           'public.search_like(text)', 'public.search_hit(text, text, text, text, text[])', 'public.search_snippet(text, text[])',
                           'public.customer_summary(uuid, text, int)', 'public.request_search_row(public.quote_requests)', 'public.request_search_sync()', 'public.request_search_put(public.quote_requests)'] loop
    if has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE')
       or has_function_privilege('service_role', f, 'EXECUTE') then
      insert into cs_failures values (format('%s has an API role (internal to the reads)', f));
    end if;
  end loop;
  insert into cs_failures select format('index %s is missing', i)
    from unnest(array['request_search_text_trgm', 'request_search_sender_trgm', 'request_search_recent', 'request_search_customer',
                      'request_search_key', 'request_search_mailbox']) i
   where not exists (select 1 from pg_indexes x where x.schemaname = 'public' and x.indexname = i);
  if has_table_privilege('authenticated', 'public.request_search', 'SELECT') or has_table_privilege('anon', 'public.request_search', 'SELECT')
     or has_table_privilege('service_role', 'public.request_search', 'SELECT')
     or not (select relrowsecurity from pg_class where oid = 'public.request_search'::regclass) then
    insert into cs_failures values ('request_search is readable by an API role, or has row-level security off');
  end if;
exception when others then
  insert into cs_failures values (format('the functions / indexes check raised %s %s', sqlstate, sqlerrm));
end $$;

-- ── 6. every guard has teeth: mutate it away, re-run its check, and the check must fail ──
create function pg_temp.mutate(p_fn regprocedure, p_from text, p_to text) returns void language plpgsql as $f$
declare d text := pg_get_functiondef(p_fn); m text := replace(pg_get_functiondef(p_fn), p_from, p_to);
begin
  if m = d then raise exception 'MUTATION SETUP: % does not contain %', p_fn, p_from; end if;
  insert into mut_orig values (p_fn, d) on conflict (fn) do nothing;
  execute m;
end $f$;
create function pg_temp.restore(p_fn regprocedure) returns void language plpgsql as $f$
begin
  execute (select def from mut_orig where fn = p_fn);
  delete from mut_orig where fn = p_fn;
end $f$;
-- A mutation is caught when the check (run as p_sub) reports a failure.
create function pg_temp.caught(p_guard text, p_sub text, p_check text) returns void language plpgsql as $f$
begin
  insert into mut_runs values (p_guard, pg_temp.as_member(p_sub, p_check) is not null);
end $f$;

-- M1–M3 the session guards (QA401)
select pg_temp.mutate('public.customer_list(int, int)', 'if v_uid is null then', 'if false then');
select pg_temp.caught('list session', null, 'select pg_temp.refused(''select public.customer_list(0, 50)'', ''QA401'')');
select pg_temp.restore('public.customer_list(int, int)');
select pg_temp.mutate('public.customer_detail(text, int, int)', 'if v_uid is null then', 'if false then');
select pg_temp.caught('detail session', null, 'select pg_temp.refused(''select public.customer_detail(''''7f0da4d2d19e78ed57e07f9f61e86546'''', 0, 50)'', ''QA401'')');
select pg_temp.restore('public.customer_detail(text, int, int)');
select pg_temp.mutate('public.dashboard_search(text)', 'if v_uid is null then', 'if false then');
select pg_temp.caught('search session', null, 'select pg_temp.refused(''select public.dashboard_search(''''jane'''')'', ''QA401'')');
select pg_temp.restore('public.dashboard_search(text)');

-- M4–M6 the company-role guards (QA403)
select pg_temp.mutate('public.customer_list(int, int)', 'if v_tenant is null or v_role is null then', 'if false then');
select pg_temp.caught('list role', '1e440000-0000-4000-8000-0000000000c1', 'select pg_temp.refused(''select public.customer_list(0, 50)'', ''QA403'')');
select pg_temp.restore('public.customer_list(int, int)');
select pg_temp.mutate('public.customer_detail(text, int, int)', 'if v_tenant is null or v_role is null then', 'if false then');
select pg_temp.caught('detail role', '1e440000-0000-4000-8000-0000000000c1', 'select pg_temp.refused(''select public.customer_detail(''''7f0da4d2d19e78ed57e07f9f61e86546'''', 0, 50)'', ''QA403'')');
select pg_temp.restore('public.customer_detail(text, int, int)');
select pg_temp.mutate('public.dashboard_search(text)', 'if v_tenant is null or v_role is null then', 'if false then');
select pg_temp.caught('search role', '1e440000-0000-4000-8000-0000000000c1', 'select pg_temp.refused(''select public.dashboard_search(''''jane'''')'', ''QA403'')');
select pg_temp.restore('public.dashboard_search(text)');

-- M7 the list's page bounds; M8 the detail's key shape; M9 the search's length bound
select pg_temp.mutate('public.customer_list(int, int)', 'or p_limit not between 1 and 100', 'or false');
select pg_temp.caught('list bounds', '1e440000-0000-4000-8000-0000000000a1', 'select pg_temp.bounds_a()');
select pg_temp.restore('public.customer_list(int, int)');
select pg_temp.mutate('public.customer_detail(text, int, int)', 'or p_key !~ ''^[0-9a-f]{32}$''', 'or false');
select pg_temp.caught('detail key', '1e440000-0000-4000-8000-0000000000a1', 'select pg_temp.bounds_a()');
select pg_temp.restore('public.customer_detail(text, int, int)');
select pg_temp.mutate('public.dashboard_search(text)', 'or char_length(p_query) > 120', 'or false');
select pg_temp.caught('search length', '1e440000-0000-4000-8000-0000000000a1', 'select pg_temp.bounds_a()');
select pg_temp.restore('public.dashboard_search(text)');

-- M10 the list's company scope (B's senders would be A's customers)
select pg_temp.mutate('public.customer_list(int, int)', 'where s.tenant_id = v_tenant and s.sender_address is not null', 'where s.sender_address is not null');
select pg_temp.caught('list tenant', '1e440000-0000-4000-8000-0000000000a1', 'select pg_temp.list_a()');
select pg_temp.restore('public.customer_list(int, int)');

-- M11 the detail's company scope when it finds the customer (B would read A's Piet instead of QA404)
select pg_temp.mutate('public.customer_detail(text, int, int)', 'where s.tenant_id = v_tenant and s.sender_key = p_key', 'where s.sender_key = p_key');
select pg_temp.caught('detail tenant', '1e440000-0000-4000-8000-0000000000b1', 'select pg_temp.scope_b()');
select pg_temp.restore('public.customer_detail(text, int, int)');

-- M12 the history's and the summary's company scope (B's Jane would carry A's requests)
select pg_temp.mutate('public.customer_summary(uuid, text, int)', 'where s.tenant_id = p_tenant and s.sender_address = p_address', 'where s.sender_address = p_address');
select pg_temp.caught('summary tenant', '1e440000-0000-4000-8000-0000000000b1', 'select pg_temp.scope_b()');
select pg_temp.restore('public.customer_summary(uuid, text, int)');
select pg_temp.mutate('public.customer_detail(text, int, int)', 'where h.tenant_id = v_tenant and h.sender_address = v_addr', 'where h.sender_address = v_addr');
select pg_temp.caught('history tenant', '1e440000-0000-4000-8000-0000000000b1', 'select pg_temp.scope_b()');
select pg_temp.restore('public.customer_detail(text, int, int)');

-- M13–M14 the search's company scope (customers; requests and quotes)
select pg_temp.mutate('public.dashboard_search(text)', 'where s.tenant_id = $1 and s.sender_address is not null and %s', 'where s.sender_address is not null and %s');
select pg_temp.caught('search customers tenant', '1e440000-0000-4000-8000-0000000000b1', 'select pg_temp.scope_b()');
select pg_temp.restore('public.dashboard_search(text)');
select pg_temp.mutate('public.dashboard_search(text)', 'where s.tenant_id = $1 and %s', 'where %s');
select pg_temp.caught('search requests tenant', '1e440000-0000-4000-8000-0000000000b1', 'select pg_temp.scope_b()');
select pg_temp.restore('public.dashboard_search(text)');

-- M15 the LIKE escape (% _ \ would be wildcards: 100Xsure, offXnow and "temprates" would match)
select pg_temp.mutate('public.search_like(text)', 'replace(replace(replace(p_word, ''\'', ''\\''), ''%'', ''\%''), ''_'', ''\_'')', 'p_word');
select pg_temp.caught('like escape', '1e440000-0000-4000-8000-0000000000a1', 'select pg_temp.search_a()');
select pg_temp.restore('public.search_like(text)');

-- M16 the three-character rule (a two-letter query would scan and match)
select pg_temp.mutate('public.dashboard_search(text)', 'where w ~ ''[[:alnum:]]{3}''', 'where true');
select pg_temp.caught('searchable', '1e440000-0000-4000-8000-0000000000a1', 'select pg_temp.search_a()');
select pg_temp.restore('public.dashboard_search(text)');

-- M17 every word must match (the first would do: "jane hamburg" would find all of Jane's rows)
select pg_temp.mutate('public.dashboard_search(text)', 'generate_series(1, cardinality(v_likes))', 'generate_series(1, 1)');
select pg_temp.caught('every word', '1e440000-0000-4000-8000-0000000000a1', 'select pg_temp.search_a()');
select pg_temp.restore('public.dashboard_search(text)');

-- M18 the output allowlist (a request result that also carried the body)
select pg_temp.mutate('public.dashboard_search(text)', '''status'', q.status,', '''status'', q.status, ''body'', q.body,');
select pg_temp.caught('allowlist', '1e440000-0000-4000-8000-0000000000a1', 'select pg_temp.search_a()');
select pg_temp.restore('public.dashboard_search(text)');

-- A derivation that fails (here: forced) never blocks the request's own write: the request is stored, with a minimal
-- request_search row (no sender, nothing to match), and a warning names it.
create function pg_temp.never_blocks() returns text language plpgsql as $f$
declare v_id uuid := gen_random_uuid(); v_err text;
begin
  perform pg_temp.mutate('public.request_search_row(public.quote_requests)', 'r.request_id      := q.id;', 'raise exception ''derivation failed on purpose'';');
  begin
    insert into public.quote_requests (id, tenant_id, source, from_email, subject, body, status)
    values (v_id, '0e440000-0000-4000-8000-0000000000c1', 'sample', 'Fail <fail@forced.example>', 'forced failure', 'x', 'received');
  exception when others then
    v_err := format('a failing derivation blocked the request write: %s %s', sqlstate, sqlerrm);
  end;
  perform pg_temp.restore('public.request_search_row(public.quote_requests)');
  if v_err is not null then return v_err; end if;
  if not exists (select 1 from public.quote_requests q where q.id = v_id) then return 'the request was not stored'; end if;
  if not exists (select 1 from public.request_search s where s.request_id = v_id and s.sender_address is null and s.search_text = '' and s.sender_text = '') then
    return 'no minimal request_search row for the request whose derivation failed';
  end if;
  return null;
end $f$;
do $$
begin
  insert into cs_failures select 'never blocks: ' || pg_temp.never_blocks() where pg_temp.never_blocks() is not null;
end $$;

-- M19 the trigger's safety net (a failing derivation would block the request write)
select pg_temp.mutate('public.request_search_put(public.quote_requests)', 'exception when others then', 'exception when sqlstate ''XX999'' then');
insert into mut_runs select 'never blocks', pg_temp.never_blocks() is not null;
select pg_temp.restore('public.request_search_put(public.quote_requests)');

-- M20 the 320-octet bound (an over-long address would be a customer — and an index row past the btree limit)
select pg_temp.mutate('public.sender_spelling(text)', ' and octet_length(a) <= 320', '');
insert into mut_runs select 'octet bound', pg_temp.sender_rules() is not null;
select pg_temp.restore('public.sender_spelling(text)');

-- M21 the snippet's per-character map (a Hangul match would fall outside its window)
select pg_temp.mutate('public.search_snippet(text, text[])', 'pos := v_map[pos];', 'pos := pos;');
select pg_temp.caught('snippet map', '1e440000-0000-4000-8000-0000000000c3', 'select pg_temp.robust_c()');
select pg_temp.restore('public.search_snippet(text, text[])');

do $$
begin
  insert into cs_failures select format('mutation "%s" survived: its check did not catch the guard''s removal', guard) from mut_runs where not caught;
  if (select count(*) from mut_runs) <> 22 then
    insert into cs_failures values (format('expected 22 mutation runs, got %s', (select count(*) from mut_runs)));
  end if;
  if exists (select 1 from mut_orig) then
    insert into cs_failures values ('a mutated function was not restored');
  end if;
end $$;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from cs_failures;
  if v_fail is not null then
    raise exception E'DASH CUSTOMERS SEARCH FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'PASS: customers and search read only allowlisted, cost-free figures for the caller''s company and any role; the sender rule, the fold and the escapes hold; every guard is load-bearing' as result;
