-- Dashboard Stage 1 (migration 0041; redefined by 0042): request_provenance — the receipt drawer's and the run timeline's
-- read path. Since 0042 it returns no tariff hash (content_hash): a line names its tariff id and version, and the
-- snapshot it priced from carries its id — no hash over an amount-bearing document reaches a member.
-- Proves: it never returns an amount, rate, margin or cost — no forbidden key anywhere in its output, none of the
-- stored money values or unit rates as a value, and every key from its allowlist; it returns provenance for the
-- caller's tenant (a reviewer, and a viewer — reading is every role's right): the presented options in order, rate-
-- backed lines only (margin lines left out), the FX rates, the run's counts (every candidate's lines + adjustments),
-- the model steps of the CURRENT run only (a usage row from before the run's claim — an earlier run, a requeue — is not
-- counted), and the activation record of a tariff that came through a rate import; a source reference is returned only
-- in a recognised structured format with no amount in it (else withheld); an unpriceable result's detail and the trace's
-- exclusions (which can state limits and amounts) never come back; the run lookup is served by its partial index; a member
-- of another tenant is refused (QA404 — indistinguishable from no such request), a user with no company (QA403) and
-- no session (QA401) are refused, and anon cannot execute it at all. A request without a pricing result reads as
-- no run and no options. Failures are collected and raised together. Rolls back.
begin;

create temp table prov_failures (msg text) on commit drop;
create temp table prov_out (k text primary key, v jsonb) on commit drop;
create function pg_temp.plan_of(q text) returns setof text language plpgsql as $f$
declare r record;
begin
  for r in execute 'explain ' || q loop return next r."QUERY PLAN"; end loop;
end $f$;
grant insert, select on prov_failures, prov_out to authenticated, anon, service_role;

insert into public.tenants (id, name) values
  ('0e410000-0000-4000-8000-0000000000a1', 'Provenance Tenant'),
  ('0e410000-0000-4000-8000-0000000000b1', 'Provenance Other Tenant');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000', '1e410000-0000-4000-8000-0000000000a1', 'authenticated', 'authenticated', 'prov-reviewer@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000', '1e410000-0000-4000-8000-0000000000a2', 'authenticated', 'authenticated', 'prov-viewer@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000', '1e410000-0000-4000-8000-0000000000b1', 'authenticated', 'authenticated', 'prov-other@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000', '1e410000-0000-4000-8000-0000000000c1', 'authenticated', 'authenticated', 'prov-nobody@test.local', now(), now());
insert into public.profiles (user_id, tenant_id, role) values
  ('1e410000-0000-4000-8000-0000000000a1', '0e410000-0000-4000-8000-0000000000a1', 'reviewer'),
  ('1e410000-0000-4000-8000-0000000000a2', '0e410000-0000-4000-8000-0000000000a1', 'viewer'),
  ('1e410000-0000-4000-8000-0000000000b1', '0e410000-0000-4000-8000-0000000000b1', 'reviewer');

-- a1: a quote awaiting review, with its full pricing result (buy, sell, rates, margins, FX amounts — all of it
-- cost-confidential) and its usage row; a2: escalated before pricing (no pricing result).
-- a3: unpriceable, its detail stating a limit and amounts; a4: re-queued (claimed_at cleared) with an earlier run's usage
-- row; a5: a newer run in progress (claimed after the last usage row).
insert into public.quote_requests (id, tenant_id, source, from_email, subject, status, claimed_at) values
  ('0c410000-0000-4000-8000-0000000000a1', '0e410000-0000-4000-8000-0000000000a1', 'sample', 'buyer@example.com', 'Quote', 'awaiting_review', now() - interval '1 hour'),
  ('0c410000-0000-4000-8000-0000000000a2', '0e410000-0000-4000-8000-0000000000a1', 'sample', 'buyer@example.com', 'DG', 'escalated', now() - interval '1 hour'),
  ('0c410000-0000-4000-8000-0000000000a3', '0e410000-0000-4000-8000-0000000000a1', 'sample', 'buyer@example.com', 'Heavy', 'escalated', now() - interval '1 hour'),
  ('0c410000-0000-4000-8000-0000000000a4', '0e410000-0000-4000-8000-0000000000a1', 'sample', 'buyer@example.com', 'Again', 'received', null),
  ('0c410000-0000-4000-8000-0000000000a5', '0e410000-0000-4000-8000-0000000000a1', 'sample', 'buyer@example.com', 'Running', 'processing', now());
insert into public.quote_internals (request_id, tenant_id, pricing_result) values ('0c410000-0000-4000-8000-0000000000a3', '0e410000-0000-4000-8000-0000000000a1', $json${
  "kind": "unpriceable", "reason": "pricing_capacity_exceeded",
  "detail": "weight 24000 kg exceeds the 22000 kg truck limit; buy EUR 1.234,56 at rate 1900 USD",
  "missing_fields": ["weight"],
  "trace": { "as_of": "2026-10-21", "pricing_date": "2026-10-21", "considered": 2, "excluded": [{ "key": "offer-z", "reason": "capacity 22000 kg < 24000 kg" }], "fx_age_days": 0, "margin_rule_ids": ["prov-margin-rule"], "pricing_date_source": "as_of" }
}$json$::jsonb);
insert into public.audit_log (tenant_id, request_id, event, model, created_at) values
  ('0e410000-0000-4000-8000-0000000000a1', '0c410000-0000-4000-8000-0000000000a4', 'quote', 'm-x (extract), m-y (draft)', now() - interval '2 hours'),
  ('0e410000-0000-4000-8000-0000000000a1', '0c410000-0000-4000-8000-0000000000a5', 'escalate', 'm-x (extract)', now() - interval '2 hours');
insert into public.quote_internals (request_id, tenant_id, pricing_result) values ('0c410000-0000-4000-8000-0000000000a1', '0e410000-0000-4000-8000-0000000000a1', $json${
  "kind": "priced", "quote_currency": "EUR", "presented": ["opt-b", "opt-a"],
  "trace": { "as_of": "2026-10-21", "pricing_date": "2026-10-21", "considered": 3, "excluded": [{ "key": "x", "reason": "secret-exclusion" }], "fx_age_days": 0, "margin_rule_ids": ["prov-margin-rule"], "pricing_date_source": "as_of" },
  "candidates": [
    { "id": "opt-a", "offer_key": "offer-a", "carrier": "Aurora Shipping", "tariff_id": "prov-ocean", "price_kind": "BUY", "transit_days": 36, "valid_until": "2026-11-04",
      "totals": { "by_currency": [{ "currency": "USD", "minor": "777001" }], "quote": { "currency": "EUR", "minor": "777002" } },
      "legs": [{ "mode": "FCL", "origin": "CNSHA", "destination": "NLRTM", "quantities": { "containers": { "45G1": "1" } }, "lines": [
        { "id": "l-of", "code": "OF", "description": "Ocean freight", "category": "FREIGHT", "basis": "PER_CONTAINER", "equipment": "45G1", "qty": "1", "rate": "777003",
          "buy": { "currency": "USD", "minor": "777004" }, "sell": { "currency": "USD", "minor": "777005" }, "clamped": null,
          "receipt": { "tariff_id": "prov-ocean", "tariff_version": "v1", "content_hash": "hash-ocean", "rate_line_id": "prov-ocean:CNSHA-NLRTM:45G1", "charge_id": "OF", "source_ref": "prov.xlsx!CNSHA-NLRTM!Aurora Shipping!45G1", "margin_rule_id": "prov-margin-rule", "rounding": "HALF_AWAY_FROM_ZERO" } },
        { "id": "l-doc", "code": "DOC", "description": "Documentation", "category": "DOCUMENT", "basis": "PER_BL", "equipment": null, "qty": "1", "rate": "777006",
          "buy": { "currency": "USD", "minor": "777007" }, "sell": { "currency": "USD", "minor": "777008" }, "clamped": "min",
          "receipt": { "tariff_id": "prov-ocean", "tariff_version": "v1", "content_hash": "hash-ocean", "rate_line_id": "prov-ocean:CNSHA-NLRTM:45G1", "charge_id": "DOC", "source_ref": null, "margin_rule_id": "prov-margin-rule", "rounding": "HALF_AWAY_FROM_ZERO",
                       "road": { "fuel": { "sell_base": { "currency": "EUR", "minor": "777009" } } } } },
        { "id": "l-ma", "code": "MARGIN_ADJ", "description": "Margin on freight", "category": "MARGIN", "basis": "MARGIN", "equipment": null, "qty": "1", "rate": "777026",
          "buy": null, "sell": { "currency": "USD", "minor": "777027" }, "clamped": null,
          "receipt": { "tariff_id": "prov-ocean", "tariff_version": "v1", "content_hash": "hash-ocean", "rate_line_id": "prov-ocean:CNSHA-NLRTM:45G1", "charge_id": "MARGIN_ADJ", "source_ref": null, "margin_rule_id": "prov-margin-rule", "rounding": "HALF_AWAY_FROM_ZERO" } } ] }],
      "adjustments": [
        { "id": "l-m", "code": "MARGIN_FLAT", "description": "Margin", "category": "MARGIN", "basis": "MARGIN", "equipment": null, "qty": "1", "rate": "777010",
          "buy": null, "sell": { "currency": "EUR", "minor": "777011" }, "clamped": null,
          "receipt": { "tariff_id": "prov-ocean", "tariff_version": "v1", "content_hash": "hash-ocean", "rate_line_id": null, "charge_id": "MARGIN_FLAT", "source_ref": null, "margin_rule_id": "prov-margin-rule", "rounding": "HALF_AWAY_FROM_ZERO" } } ],
      "fx_conversions": [
        { "kind": "BUY", "from": "USD", "to": "EUR", "base": "EUR", "rate_from": "1.1234", "rate_to": "1", "source": "ECB reference", "as_of": "2026-10-21", "input_minor": "777012", "output_minor": "777013", "rounding": "HALF_AWAY_FROM_ZERO" },
        { "kind": "SELL", "from": "USD", "to": "EUR", "base": "EUR", "rate_from": "1.1234", "rate_to": "1", "source": "ECB reference", "as_of": "2026-10-21", "input_minor": "777014", "output_minor": "777015", "rounding": "HALF_AWAY_FROM_ZERO" } ] },
    { "id": "opt-b", "offer_key": "offer-b", "carrier": "Northwind Lines", "tariff_id": "prov-other", "price_kind": "SELL", "transit_days": 33, "valid_until": "2026-11-04",
      "totals": { "by_currency": [{ "currency": "EUR", "minor": "777016" }], "quote": { "currency": "EUR", "minor": "777017" } },
      "legs": [{ "mode": "FCL", "origin": "CNSHA", "destination": "NLRTM", "quantities": {}, "lines": [
        { "id": "l-b", "code": "OF", "description": "Ocean freight", "category": "FREIGHT", "basis": "PER_CONTAINER", "equipment": "45G1", "qty": "1", "rate": "777018",
          "buy": null, "sell": { "currency": "EUR", "minor": "777019" }, "clamped": null,
          "receipt": { "tariff_id": "prov-other", "tariff_version": "2026-Q4", "content_hash": "hash-other", "rate_line_id": "prov-other:1", "charge_id": "OF", "source_ref": "other.xlsx!A!Northwind Lines rate 1900 USD!45G1", "margin_rule_id": null, "rounding": "HALF_AWAY_FROM_ZERO" } },
        { "id": "l-b2", "code": "BAF", "description": "Bunker", "category": "SURCHARGE", "basis": "PER_CONTAINER", "equipment": "45G1", "qty": "1", "rate": "777028",
          "buy": null, "sell": { "currency": "EUR", "minor": "777029" }, "clamped": null,
          "receipt": { "tariff_id": "prov-other", "tariff_version": "2026-Q4", "content_hash": "hash-other", "rate_line_id": "prov-other:1", "charge_id": "BAF", "source_ref": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa · Tarif EUR 1.234,56!B7 · linkport/x@3", "margin_rule_id": null, "rounding": "HALF_AWAY_FROM_ZERO" } },
        { "id": "l-b3", "code": "THC", "description": "Terminal handling", "category": "LOCAL", "basis": "PER_CONTAINER", "equipment": "45G1", "qty": "1", "rate": "777030",
          "buy": null, "sell": { "currency": "EUR", "minor": "777031" }, "clamped": null,
          "receipt": { "tariff_id": "prov-other", "tariff_version": "2026-Q4", "content_hash": "hash-other", "rate_line_id": "prov-other:1", "charge_id": "THC", "source_ref": "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb · FCL Q1!B7 · elbkai/fcl-wide@2", "margin_rule_id": null, "rounding": "HALF_AWAY_FROM_ZERO" } },
        { "id": "l-b4", "code": "ISPS", "description": "Port security", "category": "LOCAL", "basis": "PER_CONTAINER", "equipment": "45G1", "qty": "1", "rate": "777032",
          "buy": null, "sell": { "currency": "EUR", "minor": "777033" }, "clamped": null,
          "receipt": { "tariff_id": "prov-other", "tariff_version": "2026-Q4", "content_hash": "hash-other", "rate_line_id": "prov-other:1", "charge_id": "ISPS", "source_ref": "ask Bob: we pay them 85 a box", "margin_rule_id": null, "rounding": "HALF_AWAY_FROM_ZERO" } } ] }],
      "adjustments": [], "fx_conversions": [] },
    { "id": "opt-c", "offer_key": "offer-c", "carrier": "Unpresented Carrier", "tariff_id": "prov-hidden", "price_kind": "BUY", "transit_days": 40, "valid_until": "2026-11-04",
      "totals": { "by_currency": [], "quote": { "currency": "EUR", "minor": "777020" } },
      "legs": [{ "mode": "FCL", "origin": "CNSHA", "destination": "NLRTM", "quantities": {}, "lines": [
        { "id": "l-c", "code": "OF", "description": "Hidden freight", "category": "FREIGHT", "basis": "PER_CONTAINER", "equipment": "45G1", "qty": "1", "rate": "777021",
          "buy": { "currency": "EUR", "minor": "777022" }, "sell": { "currency": "EUR", "minor": "777023" }, "clamped": null,
          "receipt": { "tariff_id": "prov-hidden", "tariff_version": "h1", "content_hash": "hash-hidden", "rate_line_id": "prov-hidden:1", "charge_id": "OF", "source_ref": "hidden.xlsx!A1", "margin_rule_id": "prov-margin-rule", "rounding": "HALF_AWAY_FROM_ZERO" } } ] }],
      "adjustments": [], "fx_conversions": [{ "kind": "BUY", "from": "GBP", "to": "EUR", "base": "EUR", "rate_from": "0.85", "rate_to": "1", "source": "ECB reference", "as_of": "2026-10-21", "input_minor": "777024", "output_minor": "777025", "rounding": "HALF_AWAY_FROM_ZERO" }] }
  ]
}$json$::jsonb);
insert into public.audit_log (tenant_id, request_id, event, model, created_at) values
  ('0e410000-0000-4000-8000-0000000000a1', '0c410000-0000-4000-8000-0000000000a1', 'escalate', 'old (extract)', now() - interval '1 day'),
  ('0e410000-0000-4000-8000-0000000000a1', '0c410000-0000-4000-8000-0000000000a1', 'quote', 'm-x (extract), m-y (draft)', now());

-- the tariff of option "opt-a" came through a rate import, activated by the reviewer (the real path: 0036/0039)
set local role service_role;
select public.create_rate_import('0e410000-0000-4000-8000-0000000000a1', repeat('e', 64), 'prov.xlsx', 'proof/prov-ocean', 1,
  jsonb_build_object('mapping', 'proof/prov-ocean', 'version', 1), 'fp-prov', '[]'::jsonb,
  '{"tables":[{"sheet":"Rates","table":1,"data_rows":1,"mapped":1,"skipped":0,"rejected":0,"lines":1,"skipped_by_reason":{},"rejected_by_code":{},"balanced":true}],"totals":{"mapped":1,"skipped":0,"rejected":0,"lines":1}}'::jsonb,
  jsonb_build_array(jsonb_build_object(
    'id', 'prov-ocean', 'tenant_id', '0e410000-0000-4000-8000-0000000000a1', 'version', 'v1', 'source', jsonb_build_object('kind', 'sheet', 'ref', 'prov'),
    'valid_from', '2026-10-01', 'valid_to', '2026-12-31', 'port_groups', '{}'::jsonb,
    'canonical_hash', encode(sha256(convert_to('prov-ocean', 'UTF8')), 'hex'),
    'lines', jsonb_build_array(jsonb_build_object('id', 'prov-ocean:l1', 'offer_id', 'o1', 'mode', 'FCL', 'carrier', 'Aurora Shipping',
      'origin', jsonb_build_object('unlocode', 'CNSHA'), 'destination', jsonb_build_object('unlocode', 'NLRTM'), 'priority', 0,
      'price_kind', 'BUY', 'source_ref', 'prov!A1',
      'charges', jsonb_build_array(jsonb_build_object('id', 'OF', 'code', 'OF', 'description', 'Ocean freight',
        'category', 'FREIGHT', 'basis', 'PER_CONTAINER', 'rate', '2935', 'currency', 'USD')))))),
  '{"added":[]}'::jsonb, 'proof');
reset role;
-- the import's id, read as the owner (the browser has no direct read of rate_imports since 0042)
create temp table prov_imp on commit drop as select id from public.rate_imports where file_name = 'prov.xlsx';
grant select on prov_imp to authenticated;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e410000-0000-4000-8000-0000000000a1"}', true);
select public.activate_rate_import((select id from prov_imp), null);

-- ── 1. the reviewer reads its tenant's provenance ──
insert into prov_out values ('reviewer', public.request_provenance('0c410000-0000-4000-8000-0000000000a1'));
insert into prov_out values ('escalated', public.request_provenance('0c410000-0000-4000-8000-0000000000a2'));
insert into prov_out values ('unpriceable', public.request_provenance('0c410000-0000-4000-8000-0000000000a3'));
insert into prov_out values ('requeued', public.request_provenance('0c410000-0000-4000-8000-0000000000a4'));
insert into prov_out values ('running', public.request_provenance('0c410000-0000-4000-8000-0000000000a5'));

-- ── 2. a viewer may read its own tenant (reading is every role's right) ──
select set_config('request.jwt.claims', '{"sub":"1e410000-0000-4000-8000-0000000000a2"}', true);
insert into prov_out values ('viewer', public.request_provenance('0c410000-0000-4000-8000-0000000000a1'));

-- ── 3. another tenant's member is refused, as if the request did not exist ──
select set_config('request.jwt.claims', '{"sub":"1e410000-0000-4000-8000-0000000000b1"}', true);
do $$
begin
  begin
    perform public.request_provenance('0c410000-0000-4000-8000-0000000000a1');
    insert into prov_failures values ('another tenant''s reviewer read this tenant''s provenance');
  exception when sqlstate 'QA404' then null;
  end;
  begin
    perform public.request_provenance('0c410000-0000-4000-8000-00000000ffff');
    insert into prov_failures values ('a request that does not exist read as provenance');
  exception when sqlstate 'QA404' then null;
  end;
end $$;

-- ── 4. a signed-in user with no company, and no session at all, are refused ──
select set_config('request.jwt.claims', '{"sub":"1e410000-0000-4000-8000-0000000000c1"}', true);
do $$
begin
  perform public.request_provenance('0c410000-0000-4000-8000-0000000000a1');
  insert into prov_failures values ('a user with no company read provenance');
exception when sqlstate 'QA403' then null;
end $$;
select set_config('request.jwt.claims', '', true);
do $$
begin
  perform public.request_provenance('0c410000-0000-4000-8000-0000000000a1');
  insert into prov_failures values ('a call without a session read provenance');
exception when sqlstate 'QA401' then null;
end $$;
reset role;

-- ── 5. anon cannot execute it (the public anon key), nor can the worker role ──
set local role anon;
do $$
begin
  perform public.request_provenance('0c410000-0000-4000-8000-0000000000a1');
  insert into prov_failures values ('anon executed request_provenance');
exception when insufficient_privilege then null;
end $$;
reset role;
do $$
begin
  if has_function_privilege('anon', 'public.request_provenance(uuid)', 'EXECUTE')
     or has_function_privilege('service_role', 'public.request_provenance(uuid)', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.request_provenance(uuid)', 'EXECUTE') then
    insert into prov_failures values ('request_provenance EXECUTE is not authenticated-only');
  end if;
  if not (select p.prosecdef from pg_proc p where p.oid = 'public.request_provenance(uuid)'::regprocedure)
     or not exists (select 1 from pg_proc p where p.oid = 'public.request_provenance(uuid)'::regprocedure
                     and p.proconfig @> array['search_path=public']) then
    insert into prov_failures values ('request_provenance is not SECURITY DEFINER with a pinned search_path');
  end if;
end $$;

-- ── 6. what it returns ──
do $$
declare
  v jsonb := (select o.v from prov_out o where o.k = 'reviewer');
  v_keys text[];
  v_vals text[];
  v_forbidden text[] := array['buy', 'sell', 'rate', 'qty', 'amount', 'minor', 'total', 'totals', 'margin', 'margin_rule_id', 'margin_rule_ids',
                              'input_minor', 'output_minor', 'sell_base', 'cost', 'price_kind', 'offer_key', 'trace', 'excluded', 'road', 'air', 'clamped', 'kind_fx',
                              'content_hash', 'canonical_hash', 'diff_hash'];
  v_allowed text[] := array['run', 'model_calls', 'options', 'snapshots',
                            'kind', 'as_of', 'pricing_date', 'candidates', 'presented', 'lines_checked', 'fx_checked',
                            'option_id', 'n', 'carrier', 'lines', 'fx',
                            'code', 'description', 'category', 'equipment', 'mode', 'origin', 'destination', 'rate_line_id', 'charge_id', 'source_ref', 'tariff_id', 'tariff_version',
                            'source_withheld', 'from', 'to', 'base', 'rate_from', 'rate_to', 'source',
                            'id', 'version', 'valid_from', 'valid_to', 'status', 'activated_by_email', 'activated_at', 'file_name'];
begin
  -- every key at any depth, and every scalar value
  select array_agg(distinct k) into v_keys
    from jsonb_path_query(v, 'strict $.**') j, lateral jsonb_object_keys(case when jsonb_typeof(j) = 'object' then j else '{}'::jsonb end) k;
  select array_agg(distinct j #>> '{}') into v_vals
    from jsonb_path_query(v, 'strict $.**') j where jsonb_typeof(j) in ('string', 'number');
  if v_keys && v_forbidden then
    insert into prov_failures values (format('the output names a money/margin key: %s', array(select unnest(v_keys) intersect select unnest(v_forbidden))));
  end if;
  if not (v_keys <@ v_allowed) then
    insert into prov_failures values (format('the output has keys outside its allowlist: %s', array(select unnest(v_keys) except select unnest(v_allowed))));
  end if;
  if exists (select 1 from unnest(v_vals) x where x like '7770%' or x in ('2935', 'prov-margin-rule', 'secret-exclusion', 'offer-a', 'BUY', 'SELL')
             or x ~ '1900|1\.234,56|85 a box') then
    insert into prov_failures values (format('the output carries a stored amount, rate, margin rule or offer value: %s',
      array(select x from unnest(v_vals) x where x like '7770%' or x in ('2935', 'prov-margin-rule', 'secret-exclusion', 'offer-a', 'BUY', 'SELL') or x ~ '1900|1\.234,56|85 a box')));
  end if;
  -- source references: a structured one with no amount comes back; one with an amount, or free text, is withheld
  if (select jsonb_agg(jsonb_build_array(l ->> 'code', l ->> 'source_ref', l -> 'source_withheld') order by ord)
        from jsonb_array_elements(v -> 'options' -> 0 -> 'lines') with ordinality x(l, ord))
     is distinct from '[["OF", null, true], ["BAF", null, true], ["THC", "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb · FCL Q1!B7 · elbkai/fcl-wide@2", false], ["ISPS", null, true]]'::jsonb then
    insert into prov_failures values (format('option b''s source references read %s', v -> 'options' -> 0 -> 'lines'));
  end if;
  -- an unpriceable result: its kind and counts, never its detail or the trace's exclusions
  if (select o.v from prov_out o where o.k = 'unpriceable') is distinct from
     '{"run":{"kind":"unpriceable","as_of":"2026-10-21","pricing_date":"2026-10-21","candidates":0,"presented":0,"lines_checked":0,"fx_checked":0},"model_calls":null,"options":[],"snapshots":[]}'::jsonb then
    insert into prov_failures values (format('an unpriceable result reads %s', (select o.v from prov_out o where o.k = 'unpriceable')));
  end if;
  -- model steps: the current run's only (claimed_at is the run's start; a requeue clears it)
  if (select o.v ->> 'model_calls' from prov_out o where o.k = 'requeued') is not null
     or (select o.v ->> 'model_calls' from prov_out o where o.k = 'running') is not null then
    insert into prov_failures values ('an earlier run''s usage row was counted as the current run''s model steps');
  end if;

  -- the run's counts: every candidate's lines + adjustments (3+1 + 4 + 1), every conversion (2 + 0 + 1)
  if v -> 'run' is distinct from '{"kind":"priced","as_of":"2026-10-21","pricing_date":"2026-10-21","candidates":3,"presented":2,"lines_checked":9,"fx_checked":3}'::jsonb then
    insert into prov_failures values (format('the run counts read %s', v -> 'run'));
  end if;
  if (v ->> 'model_calls')::int is distinct from 2 then
    insert into prov_failures values (format('model calls of the latest run read %s (expected 2)', v ->> 'model_calls'));
  end if;
  -- presented options only, in presentation order; rate-backed lines only (no margin line); FX rates de-duplicated
  if (select array_agg(o ->> 'option_id' || '#' || (o ->> 'n') order by ord) from jsonb_array_elements(v -> 'options') with ordinality x(o, ord))
     is distinct from array['opt-b#1', 'opt-a#2'] then
    insert into prov_failures values (format('options read %s', v -> 'options'));
  end if;
  if (select array_agg(l ->> 'code' order by ord) from jsonb_array_elements(v -> 'options' -> 1 -> 'lines') with ordinality x(l, ord)) is distinct from array['OF', 'DOC'] then
    insert into prov_failures values (format('option a''s lines read %s (margin lines, in a leg or not, must be left out)', v -> 'options' -> 1 -> 'lines'));
  end if;
  if v -> 'options' -> 1 -> 'lines' -> 0 is distinct from
     '{"code":"OF","description":"Ocean freight","category":"FREIGHT","equipment":"45G1","mode":"FCL","origin":"CNSHA","destination":"NLRTM","rate_line_id":"prov-ocean:CNSHA-NLRTM:45G1","charge_id":"OF","source_ref":"prov.xlsx!CNSHA-NLRTM!Aurora Shipping!45G1","source_withheld":false,"tariff_id":"prov-ocean","tariff_version":"v1"}'::jsonb then
    insert into prov_failures values (format('a line reads %s', v -> 'options' -> 1 -> 'lines' -> 0));
  end if;
  if v -> 'options' -> 1 -> 'fx' is distinct from '[{"from":"USD","to":"EUR","base":"EUR","rate_from":"1.1234","rate_to":"1","source":"ECB reference","as_of":"2026-10-21"}]'::jsonb then
    insert into prov_failures values (format('option a''s FX reads %s', v -> 'options' -> 1 -> 'fx'));
  end if;
  if exists (select 1 from jsonb_path_query(v, 'strict $.**') j where j = '"Unpresented Carrier"'::jsonb or j = '"prov-hidden"'::jsonb) then
    insert into prov_failures values ('an unpresented candidate reached the output');
  end if;
  -- the activation record of the imported tariff (and none for the one loaded otherwise)
  if jsonb_array_length(v -> 'snapshots') <> 1
     or v -> 'snapshots' -> 0 ->> 'tariff_id' <> 'prov-ocean' or v -> 'snapshots' -> 0 ->> 'version' <> 'v1'
     or v -> 'snapshots' -> 0 ->> 'activated_by_email' <> 'prov-reviewer@test.local'
     or v -> 'snapshots' -> 0 ->> 'file_name' <> 'prov.xlsx'
     or v -> 'snapshots' -> 0 ->> 'valid_to' <> '2026-12-31'
     or (v -> 'snapshots' -> 0 ->> 'id')::uuid is distinct from (select s.id from public.tariff_snapshots s where s.tariff_id = 'prov-ocean' and s.version = 'v1') then
    insert into prov_failures values (format('snapshots read %s', v -> 'snapshots'));
  end if;

  if (select o.v from prov_out o where o.k = 'viewer') is distinct from v then
    insert into prov_failures values ('the viewer did not read the same provenance as the reviewer');
  end if;
  if (select o.v from prov_out o where o.k = 'escalated') is distinct from '{"run":null,"model_calls":null,"options":[],"snapshots":[]}'::jsonb then
    insert into prov_failures values (format('a request with no pricing result reads %s', (select o.v from prov_out o where o.k = 'escalated')));
  end if;
end $$;

-- ── 6b. the source-reference rule, one case per clause (apps/web src/lib/provenance.test.ts runs the same table) ──
do $$
declare c record;
begin
  for c in select * from (values
    ('linkport-fcl-q4.xlsx!CNSHA-NLRTM!Aurora Shipping!45G1', true),
    ('linkport-road-q4.xlsx!FTL!NL-5928-DE-60311!Rhein Cargo', true),
    ('linkport-air-q4.xlsx!AMS-JFK!Skyline Air', true),
    ('sha256:' || repeat('c', 64) || ' · FCL Q1!AB12 · elbkai/fcl-wide@2', true),
    ('rates.xlsx!A!EUR120!45G1', false),
    ('rates.xlsx!A!120 usd!45G1', false),
    ('rates.xlsx!A!€120!45G1', false),
    ('rates.xlsx!A!Q1 1,234.56!45G1', false),
    ('rates.xlsx!A!price: 99!45G1', false),
    ('free text', false),
    ('rates.txt!A!B', false),
    ('sha256:short · FCL Q1!B7 · m@1', false),
    ('sha256:' || repeat('c', 64) || ' · FCL Q1 · m@1', false)
  ) as t(ref, shown) loop
    if (public.provenance_source_ref(c.ref) is not null) is distinct from c.shown
       or (c.shown and public.provenance_source_ref(c.ref) is distinct from c.ref) then
      insert into prov_failures values (format('source reference %L: shown %s (expected %s)', c.ref, public.provenance_source_ref(c.ref) is not null, c.shown));
    end if;
  end loop;
  if public.provenance_source_ref(null) is not null then
    insert into prov_failures values ('a missing source reference came back as something');
  end if;
end $$;

-- ── 7. the run lookup is served by its partial index (forced off the sequential scan so the plan is deterministic) ──
do $$
declare v_plan text;
begin
  if not exists (select 1 from pg_indexes where schemaname = 'public' and tablename = 'audit_log' and indexname = 'audit_log_run_by_request'
                  and indexdef ~ '\(request_id, created_at DESC, seq DESC\) WHERE \(event = ANY') then
    insert into prov_failures values ('index audit_log_run_by_request (request_id, created_at desc, seq desc) where event in (quote, escalate) is missing');
  end if;
  set local enable_seqscan = off;
  set local enable_bitmapscan = off;
  select string_agg(line, E'\n') into v_plan from (
    select x as line from pg_temp.plan_of($q$select a.model from public.audit_log a
       where a.request_id = '0c410000-0000-4000-8000-0000000000a1' and a.tenant_id = '0e410000-0000-4000-8000-0000000000a1'
         and a.event in ('quote', 'escalate') and a.created_at >= now() - interval '1 hour'
       order by a.created_at desc, a.seq desc limit 1$q$) x) p;
  reset enable_seqscan;
  reset enable_bitmapscan;
  -- The lookup must be index-served, never a sequential scan of audit_log. Which audit_log index wins depends on
  -- table statistics: on a near-empty table (a fresh live project) the planner may prefer 0043's
  -- (tenant_id, created_at) index, which also matches this query's filters. Index existence is asserted above;
  -- speed at scale is proved by the perf proofs.
  if v_plan !~ 'Index (Only )?Scan( Backward)? using audit_log_' or v_plan ~ 'Seq Scan on audit_log' then
    insert into prov_failures values (format('the provenance run lookup is not served by an audit_log index: %s', v_plan));
  end if;
end $$;

do $$
declare v_fail text := (select string_agg(msg, E'\n  ') from prov_failures);
begin
  if v_fail is not null then
    raise exception E'REQUEST-PROVENANCE FAIL:\n  %', v_fail;
  end if;
end $$;
select 'PASS: request_provenance returns provenance only, to its own tenant' as result;

rollback;
