-- Dashboard Stage 4 (migration 0044): search and the customer pages stay fast at scale.
-- Proves: with 50,000 requests over the last year for one company (and 20,000 for another) — 2,500 senders, ten of them
-- writing a fifth of all mail, display names, capitalised and plus-addressed variants, thirty places (accented ones too),
-- realistic extractions, a quote and a drafted reply for every request awaiting review — every search below answers in
-- well under 300 ms (a rare name, a place in a sixth of all subjects, words in nearly every row, a code, an address
-- fragment, an accent, three and many words, nothing at all), and so do the customers list (its first page and a page
-- 2,000 customers in) and the page of the company's biggest customer. A rare word goes through the trigram index (its
-- plan is checked); the figures agree with the rows counted the slow way. Timed three times each after one warm-up call;
-- the slowest must be under 300 ms. Failures are collected and raised together. Rolls back.
begin;

create temp table perf_failures (msg text) on commit drop;
create temp table perf_times (seq serial, label text, n int, ms numeric) on commit drop;
create temp table perf_out (label text primary key, v jsonb) on commit drop;
grant insert, select on perf_failures, perf_times, perf_out to authenticated;
grant usage on sequence perf_times_seq_seq to authenticated;

insert into public.tenants (id, name) values
  ('0e440000-0000-4000-8000-0000000000f1', 'Customers Perf Tenant'),
  ('0e440000-0000-4000-8000-0000000000f2', 'Customers Perf Neighbour');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000', '1e440000-0000-4000-8000-0000000000f1', 'authenticated', 'authenticated', 'cs-perf@test.local', now(), now());
insert into public.profiles (user_id, tenant_id, role) values ('1e440000-0000-4000-8000-0000000000f1', '0e440000-0000-4000-8000-0000000000f1', 'viewer');

create temp table perf_place (i int primary key, city text, code text) on commit drop;
insert into perf_place values
  (0, 'Shanghai', 'CNSHA'), (1, 'Rotterdam', 'NLRTM'), (2, 'Hamburg', 'DEHAM'), (3, 'Antwerp', 'BEANR'), (4, 'Ningbo', 'CNNGB'),
  (5, 'Singapore', 'SGSIN'), (6, 'Busan', 'KRPUS'), (7, 'Los Angeles', 'USLAX'), (8, 'New York', 'USNYC'), (9, 'Felixstowe', 'GBFXT'),
  (10, 'Valencia', 'ESVLC'), (11, 'Genoa', 'ITGOA'), (12, 'São Paulo', 'BRSAO'), (13, 'Santos', 'BRSSZ'), (14, 'Zürich', 'CHZRH'),
  (15, 'Málaga', 'ESAGP'), (16, 'Durban', 'ZADUR'), (17, 'Mumbai', 'INBOM'), (18, 'Jebel Ali', 'AEJEA'), (19, 'Kaohsiung', 'TWKHH'),
  (20, 'Venlo', 'NLVEN'), (21, 'Frankfurt', 'DEFRA'), (22, 'Duisburg', 'DEDUI'), (23, 'Lyon', 'FRLYS'), (24, 'Milan', 'ITMIL'),
  (25, 'Gdansk', 'PLGDN'), (26, 'Piraeus', 'GRPIR'), (27, 'Montreal', 'CAMTR'), (28, 'Yokohama', 'JPYOK'), (29, 'Hong Kong', 'HKHKG');

-- 50,000 + 20,000 requests over the last year. Sender: one of ten heavy senders for every fifth request, else one of
-- 2,500 (the neighbour: its own 1,000). Every seventh header is a capitalised bare address; every eleventh a plus address.
create temp table perf_req on commit drop as
with base as (
  select gen_random_uuid() as id, t.tenant_id, t.p, g,
         now() - make_interval(secs => (g::numeric * 365 * 86400 / t.n)::double precision) as created_at,
         case when g % 10 < 6 then 'awaiting_review' when g % 10 < 8 then 'escalated' when g % 10 = 8 then 'error' else 'received' end as status,
         case when g % 5 = 0 then (g / 5) % 10 else (g * 7919) % t.senders end as sid,
         (array['FCL', 'LCL', 'AIR', 'FTL', 'LTL'])[1 + g % 5] as mode
    from (values ('0e440000-0000-4000-8000-0000000000f1'::uuid, 'p', 50000, 2500),
                 ('0e440000-0000-4000-8000-0000000000f2'::uuid, 'n', 20000, 1000)) t(tenant_id, p, n, senders),
         generate_series(1, t.n) g
)
select b.*, o.city as ocity, o.code as ocode, d.city as dcity, d.code as dcode,
       case when b.sid = 1234 and b.p = 'p' then 'Chidi Okafor'
            else (array['Anna', 'Ben', 'Carla', 'Daan', 'Eva', 'Femi', 'Greta', 'Hugo', 'Ines', 'Jan', 'Kim', 'Lars', 'Mila', 'Noor', 'Omar', 'Pia', 'Quinn', 'Rosa', 'Sven', 'Tess'])[1 + b.sid % 20]
                 || ' ' || (array['Jansen', 'de Vries', 'Bakker', 'Visser', 'Smit', 'Meijer', 'Mulder', 'Bos', 'Vos', 'Peters', 'Hendriks', 'Dekker',
                                  'Brouwer', 'Dijkstra', 'Kok', 'Jacobs', 'Vermeulen', 'Willems', 'Schouten', 'Hoekstra', 'Koster', 'Prins', 'Huisman', 'Kuiper', 'Postma'])[1 + (b.sid / 20) % 25] end as person,
       case when b.sid < 10 then 'northwind.example' else b.p || 'firm' || (b.sid % 400) || '.example' end as domain
  from base b
  join perf_place o on o.i = (b.g * 31) % 30
  join perf_place d on d.i = (b.g * 17 + 5) % 30;

insert into public.quote_requests (id, tenant_id, source, from_email, subject, body, status, escalation_reason, extraction, created_at)
select r.id, r.tenant_id, 'sample',
       case when r.g % 7 = 0 then upper('sender' || r.sid || '@' || r.domain)
            when r.g % 11 = 0 then r.person || ' <sender' || r.sid || '+quotes@' || r.domain || '>'
            else r.person || ' <sender' || r.sid || '@' || r.domain || '>' end,
       case r.mode when 'FCL' then 'RFQ 2x40HC ' || r.ocity || ' - ' || r.dcity
                   when 'LCL' then 'LCL ' || r.ocity || ' to ' || r.dcity || ', 3 cbm'
                   when 'AIR' then 'Air freight ' || r.ocity || '-' || r.dcity || ' 300 kg'
                   when 'FTL' then 'FTL full truck ' || r.ocity || ' - ' || r.dcity
                   else 'Groupage quote ' || r.ocity || ' ' || r.dcity end || ' ref ' || r.g,
       'Perf body ' || r.g, r.status,
       case when r.status = 'escalated' then (array['out_of_scope_cargo', 'low_confidence', 'missing_required_field', 'rate_expired'])[1 + r.g % 4] end,
       jsonb_build_object(
         'mode', r.mode, 'service', 'PORT_TO_PORT',
         'origin', jsonb_build_object('raw', r.ocity, 'unlocode', r.ocode, 'iata', '', 'country', left(r.ocode, 2), 'postcode', ''),
         'destination', jsonb_build_object('raw', r.dcity, 'unlocode', r.dcode, 'iata', '', 'country', left(r.dcode, 2), 'postcode', ''),
         'cargo', jsonb_build_object('containers', jsonb_build_array(jsonb_build_object('type_raw', '40HC', 'qty', 2)), 'pieces', '[]'::jsonb,
                                     'stated_total_weight', null, 'stated_total_volume', null, 'commodity', 'furniture', 'dangerous_goods', false,
                                     'temperature_controlled', false),
         'incoterm', 'FOB', 'ready_date', null, 'requester_name', r.person, 'requester_company', 'Firm ' || (r.sid % 400),
         'field_confidence', jsonb_build_array(jsonb_build_object('field', 'origin', 'confidence', 0.95), jsonb_build_object('field', 'destination', 'confidence', 0.93)),
         'overall_confidence', 0.92, 'injection_detected', false, 'model_notes', jsonb_build_object('missing', '[]'::jsonb, 'conflicting', '[]'::jsonb)),
       r.created_at
  from perf_req r;
insert into public.quotes (request_id, tenant_id, quote_version, mode, currency, total_minor, option_count, validity_through, breakdown_snapshot)
select id, tenant_id, 2, mode, 'EUR', 100000 + g, 1 + g % 3, current_date + 14, '{}'::jsonb from perf_req where status = 'awaiting_review';
insert into public.drafts (request_id, tenant_id, subject, body)
select id, tenant_id, (array['Quotation ', 'Offerte ', 'Angebot ', 'Cotización ', 'Cotação ', '报价 '])[1 + sid % 6] || ocode || ' → ' || dcode, 'Perf draft'
  from perf_req where status = 'awaiting_review';
analyze public.quote_requests;
analyze public.request_search;
analyze public.quotes;
analyze public.drafts;

-- the searches and pages, timed as a viewer (any role reads them)
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e440000-0000-4000-8000-0000000000f1"}', true);
do $$
declare t0 timestamptz; v jsonb; c record; k int; v_big text;
begin
  for c in select * from (values
      ('rare name',        'okafor'),
      ('place, 1 in 6',    'rotterdam'),
      ('nearly every row', 'ref'),
      ('a code',           'cnsha'),
      ('address fragment', '@northwind'),
      ('accent',           'são paulo'),
      ('three words',      'shanghai rotterdam rfq'),
      ('many words',       'rfq 2x40hc shanghai rotterdam ref sender firm northwind'),
      ('nothing',          'zzzqqqxx'),
      ('long query',       'groupage quote venlo frankfurt firm sender northwind example ref air freight lcl to cbm full truck shanghai')) t(label, q) loop
    perform public.dashboard_search(c.q);  -- warm-up
    for k in 1 .. 3 loop
      t0 := clock_timestamp();
      v := public.dashboard_search(c.q);
      insert into perf_times (label, n, ms) values ('search: ' || c.label, k, round(extract(epoch from clock_timestamp() - t0) * 1000, 1));
    end loop;
    insert into perf_out values ('search: ' || c.label, v);
  end loop;
  for c in select * from (values ('customers, first page', 0), ('customers, 2,000 in', 2000)) t(label, off) loop
    perform public.customer_list(c.off, 50);
    for k in 1 .. 3 loop
      t0 := clock_timestamp();
      v := public.customer_list(c.off, 50);
      insert into perf_times (label, n, ms) values (c.label, k, round(extract(epoch from clock_timestamp() - t0) * 1000, 1));
    end loop;
    insert into perf_out values (c.label, v);
  end loop;
  v_big := (select i ->> 'key' from jsonb_array_elements((select o.v from perf_out o where o.label = 'customers, first page') -> 'items') i
             order by (i ->> 'requests')::int desc limit 1);
  perform public.customer_detail(v_big, 0, 50);
  for k in 1 .. 3 loop
    t0 := clock_timestamp();
    v := public.customer_detail(v_big, 0, 50);
    insert into perf_times (label, n, ms) values ('biggest customer''s page', k, round(extract(epoch from clock_timestamp() - t0) * 1000, 1));
  end loop;
  insert into perf_out values ('biggest customer''s page', v);
end $$;
reset role;

-- the figures agree with the rows counted the slow way; a rare word goes through the trigram index
do $$
declare v jsonb;
begin
  v := (select o.v from perf_out o where o.label = 'customers, first page');
  if (v ->> 'total')::int is distinct from (select count(distinct lower(regexp_replace(q.from_email, '^.*<|>$', '', 'g'))) from public.quote_requests q
                                             where q.tenant_id = '0e440000-0000-4000-8000-0000000000f1') then
    insert into perf_failures values (format('customers: %s listed, %s distinct addresses stored', v ->> 'total',
      (select count(distinct lower(regexp_replace(q.from_email, '^.*<|>$', '', 'g'))) from public.quote_requests q where q.tenant_id = '0e440000-0000-4000-8000-0000000000f1')));
  end if;
  if jsonb_array_length(v -> 'items') <> 50 or jsonb_array_length((select o.v from perf_out o where o.label = 'customers, 2,000 in') -> 'items') <> 50 then
    insert into perf_failures values ('customers: a page does not hold 50 customers');
  end if;
  v := (select o.v from perf_out o where o.label = 'biggest customer''s page');
  if (v -> 'history' ->> 'total')::int is distinct from (select count(*) from public.request_search s
                                                          where s.tenant_id = '0e440000-0000-4000-8000-0000000000f1' and s.sender_address = v -> 'customer' ->> 'address')
     or (v -> 'history' ->> 'total')::int < 900 or jsonb_array_length(v -> 'history' -> 'items') <> 50 then
    insert into perf_failures values (format('the biggest customer: %s requests in its history', v -> 'history' ->> 'total'));
  end if;
  v := (select o.v from perf_out o where o.label = 'search: rare name');
  -- Chidi Okafor writes as sender1234@… (also capitalised: the same customer) and as sender1234+quotes@… (another one)
  if (select count(*) from jsonb_array_elements(v -> 'results') r where r ->> 'type' = 'customer') <> 2
     or (select count(*) from jsonb_array_elements(v -> 'results') r where r ->> 'type' = 'request')
        <> least(6, (select count(*) from perf_req r where r.p = 'p' and r.sid = 1234 and r.status <> 'awaiting_review'))
     or (select count(*) from jsonb_array_elements(v -> 'results') r where r ->> 'type' = 'quote')
        <> least(6, (select count(*) from perf_req r where r.p = 'p' and r.sid = 1234 and r.status = 'awaiting_review')) then
    insert into perf_failures values (format('search okafor: %s', jsonb_path_query_array(v, '$.results[*].type')));
  end if;
  if exists (select 1 from perf_out o, jsonb_array_elements(o.v -> 'results') r
              where o.label like 'search:%' and r ->> 'type' in ('request', 'quote')
                and not exists (select 1 from public.quote_requests q where q.id = (r ->> 'id')::uuid and q.tenant_id = '0e440000-0000-4000-8000-0000000000f1')) then
    insert into perf_failures values ('a search returned another company''s request');
  end if;
  if jsonb_array_length((select o.v from perf_out o where o.label = 'search: nothing') -> 'results') <> 0 then
    insert into perf_failures values ('search zzzqqqxx found something');
  end if;
  if (select count(*) from jsonb_array_elements((select o.v from perf_out o where o.label = 'search: accent') -> 'results') r
       where r ->> 'type' = 'quote' and strpos(r ->> 'snippet', 'São Paulo') > 0) = 0 then
    insert into perf_failures values ('search "são paulo" found no quote with São Paulo in its snippet');
  end if;
end $$;

-- the plan of a rare word (EXPLAIN cannot look inside the function, so its query is explained here): through the trigram
-- index, never every row
do $$
declare v_plan text; l text;
begin
  for l in execute 'explain select s.request_id from public.request_search s where s.tenant_id = ''0e440000-0000-4000-8000-0000000000f1''
                      and s.search_text like ''%okafor%'' order by s.created_at desc, s.request_id desc limit 6' loop
    v_plan := concat_ws(E'\n', v_plan, l);
  end loop;
  if strpos(v_plan, 'request_search_text_trgm') = 0 then
    insert into perf_failures values (E'a rare word does not go through the trigram index:\n' || v_plan);
  end if;
  if (select max(ms) from perf_times) >= 300 then
    insert into perf_failures values (format('too slow (must be under 300 ms): %s',
      (select string_agg(format('%s %s ms', label, mx), '; ') from (select label, max(ms) as mx from perf_times group by label) t where mx >= 300)));
  end if;
end $$;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from perf_failures;
  if v_fail is not null then
    raise exception E'DASH CUSTOMERS SEARCH PERF FAIL:\n%', v_fail;
  end if;
end $$;

select format('PASS: over 50,000 requests (slowest of three after a warm-up) — %s',
              (select string_agg(format('%s %s ms', label, mx), ' · ' order by first) from
                 (select label, max(ms) as mx, min(seq) as first from perf_times group by label) t)) as result;

rollback;
