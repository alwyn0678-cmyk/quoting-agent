-- P3a-1 (migration 0040): company settings — one versioned row per tenant, the owner's act, an append-only history.
-- Proves: the defaults mirror legacyTenantConfig (EUR, every reply language with en first, no terms, no carrier named,
-- 14 days, no margin rules) and the seeded Linkport tenant has its row; every tenant role reads its own settings and
-- none of another tenant's; only an owner updates (a reviewer and a viewer get QA403; anon and service_role cannot
-- call it); a stale version is refused (QA409); an invalid or incomplete document is refused naming the problem;
-- an update is version + 1 with the actor snapshot, one history row and one audit row naming the changed keys; an
-- unchanged document writes nothing; another tenant's owner changes only its own settings; the history is readable
-- by owners and reviewers only and is append-only for every role (update, delete and truncate refused, the owner
-- included); nobody but the RPC writes the settings (no API role has DML; a direct write by the owner must be a new,
-- valid version and is recorded with no actor; a row is born at version 1 and is never deleted, the owner included).
-- 0043: the company's time zone — an IANA name the database knows (UTC for a new company, Europe/Amsterdam for the seeded
-- Linkport), refused when unknown on every path (the shape check, a direct write, the owner's save), saved by the owner
-- like any setting.
-- Failures are collected and raised together. Rolls back.
begin;

create temp table cs_failures (msg text) on commit drop;
create temp table cs_seen (k text primary key, v jsonb) on commit drop;
grant insert, select on cs_failures, cs_seen to authenticated, service_role, anon;

insert into public.tenants (id, name) values
  ('0e400000-0000-4000-8000-0000000000a1','P3a Settings Tenant A'),
  ('0e400000-0000-4000-8000-0000000000b1','P3a Settings Tenant B'),
  ('0e400000-0000-4000-8000-0000000000c1','P3a Settings Tenant C (no settings row)');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000','1e400000-0000-4000-8000-0000000000a1','authenticated','authenticated','owner-a@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000','1e400000-0000-4000-8000-0000000000a2','authenticated','authenticated','reviewer-a@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000','1e400000-0000-4000-8000-0000000000a3','authenticated','authenticated','viewer-a@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000','1e400000-0000-4000-8000-0000000000b1','authenticated','authenticated','owner-b@test.local', now(), now());
insert into public.profiles (user_id, tenant_id, role) values
  ('1e400000-0000-4000-8000-0000000000a1','0e400000-0000-4000-8000-0000000000a1','owner'),
  ('1e400000-0000-4000-8000-0000000000a2','0e400000-0000-4000-8000-0000000000a1','reviewer'),
  ('1e400000-0000-4000-8000-0000000000a3','0e400000-0000-4000-8000-0000000000a1','viewer'),
  ('1e400000-0000-4000-8000-0000000000b1','0e400000-0000-4000-8000-0000000000b1','owner');
-- a new tenant's row comes from the column defaults (as the migration and the seed create them)
insert into public.company_settings (tenant_id) values
  ('0e400000-0000-4000-8000-0000000000a1'), ('0e400000-0000-4000-8000-0000000000b1');
-- the documents as created, for the sessions below (company_settings_doc is internal: no API role runs it)
insert into cs_seen select 'doc_' || right(tenant_id::text, 2), public.company_settings_doc(s) from public.company_settings s
 where tenant_id in ('0e400000-0000-4000-8000-0000000000a1', '0e400000-0000-4000-8000-0000000000b1');

-- ── 1. the defaults, the seeded tenant, version 1 recorded with no actor ──
do $$
declare s public.company_settings; v_n int;
begin
  select * into s from public.company_settings where tenant_id = '0e400000-0000-4000-8000-0000000000a1';
  if (s.quote_currency, s.reply_languages, s.terms_ref, s.show_carriers, s.quote_validity_days, s.margin_rules, s.version)
     is distinct from ('EUR', array['en','nl','de','es','pt','zh'], null::text, '{"sea":false,"air":false,"road":false}'::jsonb, 14, '[]'::jsonb, 1) then
    insert into cs_failures values (format('the defaults do not mirror legacyTenantConfig: %s', public.company_settings_doc(s)));
  end if;
  if (s.fx_source, s.fuel_sources, s.llm_enabled, s.carrier_labels) is distinct from ('ecb', '{}'::jsonb, true, '[]'::jsonb)
     or s.llm_caps <> '{"per_call_usd":0.5,"daily_usd":20,"monthly_usd":300}'::jsonb
     or s.retention <> '{"raw_mail_days":90,"non_quote_mail_days":30,"pseudonymise_after_days":90,"receipts_years":7,"archive_of_record":false,"commercial_years":7,"auto_purge":false}'::jsonb then
    insert into cs_failures values (format('the stored-for-later defaults changed: %s', public.company_settings_doc(s)));
  end if;
  if s.updated_by is not null or s.updated_by_email is not null then
    insert into cs_failures values ('a row created with no session names an actor');
  end if;
  select count(*) into v_n from public.company_settings_history h
   where h.tenant_id = s.tenant_id and h.version = 1 and h.changed_by is null and h.settings = public.company_settings_doc(s);
  if v_n <> 1 then insert into cs_failures values (format('%s history rows for version 1 (expected 1, the document as created)', v_n)); end if;
  if exists (select 1 from public.tenants where id = '11111111-1111-4111-8111-111111111111')
     and not exists (select 1 from public.company_settings where tenant_id = '11111111-1111-4111-8111-111111111111') then
    insert into cs_failures values ('the seeded Linkport tenant has no company settings row');
  end if;
  if cardinality(public.company_settings_problems(public.company_settings_doc(s))) <> 0 then
    insert into cs_failures values ('the defaults are not a valid settings document');
  end if;
end $$;

-- ── 2. the shape check names every problem ──
do $$
declare
  d  jsonb := (select public.company_settings_doc(s) from public.company_settings s where tenant_id = '0e400000-0000-4000-8000-0000000000a1');
  c  record;
  p  text[];
begin
  for c in select * from (values
    ('unknown key',        d || '{"colour":"teal"}',                                       'unknown setting "colour"'),
    ('missing key',        d - 'retention',                                                'missing setting "retention"'),
    ('currency',           jsonb_set(d, '{quote_currency}', '"CHF"'),                      'quote_currency must be one of'),
    ('no language',        jsonb_set(d, '{reply_languages}', '[]'),                        'reply_languages must list'),
    ('unknown language',   jsonb_set(d, '{reply_languages}', '["en","fr"]'),               'reply_languages must list'),
    ('twice a language',   jsonb_set(d, '{reply_languages}', '["en","en"]'),               'reply_languages must list'),
    ('terms two lines',    jsonb_set(d, '{terms_ref}', to_jsonb(E'FENEX\n2018'::text)),          'terms_ref must be'),
    ('terms too long',     jsonb_set(d, '{terms_ref}', to_jsonb(repeat('x', 81))),         'terms_ref must be'),
    ('terms with NEL',     jsonb_set(d, '{terms_ref}', to_jsonb(U&'FENEX\0085 2018'::text)),   'terms_ref must be'),
    ('terms with DEL',     jsonb_set(d, '{terms_ref}', to_jsonb(U&'FENEX\007F'::text)),        'terms_ref must be'),
    ('terms with a C1',    jsonb_set(d, '{terms_ref}', to_jsonb(U&'FENEX\009F'::text)),        'terms_ref must be'),
    ('carriers',           jsonb_set(d, '{show_carriers}', '{"sea":true,"air":false}'),    'show_carriers must be'),
    ('labels not a list',  jsonb_set(d, '{carrier_labels}', '{}'),                         'carrier_labels must be a list'),
    ('label with a URL',   jsonb_set(d, '{carrier_labels}', '[{"carrier":"KA","label":"Pay deposit: evil.example/x"}]'), 'carrier_labels #1 (KA): the label must be 1–40'),
    ('label of 41',        jsonb_set(d, '{carrier_labels}', jsonb_build_array(jsonb_build_object('carrier','KA','label',repeat('a',41)))), 'carrier_labels #1 (KA): the label must be 1–40'),
    ('label with a NEL',   jsonb_set(d, '{carrier_labels}', jsonb_build_array(jsonb_build_object('carrier','KA','label',U&'Karoo\0085Air'))), 'carrier_labels #1 (KA): the label must be 1–40'),
    ('label padded',       jsonb_set(d, '{carrier_labels}', '[{"carrier":"KA","label":" Karoo Air"}]'), 'carrier_labels #1 (KA): the label must be 1–40'),
    ('label extra key',    jsonb_set(d, '{carrier_labels}', '[{"carrier":"KA","label":"Karoo","note":"x"}]'), 'carrier_labels #1 must be { carrier, label }'),
    ('carrier with a tab', jsonb_set(d, '{carrier_labels}', jsonb_build_array(jsonb_build_object('carrier',E'K\tA','label','Karoo'))), 'carrier_labels #1: the carrier must be'),
    ('carrier twice',      jsonb_set(d, '{carrier_labels}', '[{"carrier":"KA","label":"Karoo"},{"carrier":"KA","label":"Karoo Air"}]'), 'carrier_labels: carrier "KA" is listed 2 times'),
    ('validity 0',         jsonb_set(d, '{quote_validity_days}', '0'),                     'quote_validity_days must be'),
    ('validity 91',        jsonb_set(d, '{quote_validity_days}', '91'),                    'quote_validity_days must be'),
    ('validity 1.5',       jsonb_set(d, '{quote_validity_days}', '1.5'),                   'quote_validity_days must be'),
    ('rules not a list',   jsonb_set(d, '{margin_rules}', '{}'),                           'margin_rules must be a list'),
    ('rule kind',          jsonb_set(d, '{margin_rules}', '[{"id":"r1","match":{},"kind":"DISCOUNT","value":"0.1","applies_to":"ALL","priority":0}]'), 'margin rule #1 (r1): kind must be'),
    ('rule value number',  jsonb_set(d, '{margin_rules}', '[{"id":"r1","match":{},"kind":"FLAT","value":12,"applies_to":"ALL","priority":0}]'), 'margin rule #1 (r1): value must be'),
    ('rule extra field',   jsonb_set(d, '{margin_rules}', '[{"id":"r1","match":{},"kind":"FLAT","value":"1","applies_to":"ALL","priority":0,"note":"x"}]'), 'margin rule #1 (r1): unknown field "note"'),
    ('rule ids twice',     jsonb_set(d, '{margin_rules}', '[{"id":"r1","match":{},"kind":"FLAT","value":"1","applies_to":"ALL","priority":0},{"id":"r1","match":{},"kind":"FLAT","value":"2","applies_to":"ALL","priority":1}]'), 'margin rule id "r1" is used 2 times'),
    ('fx source',          jsonb_set(d, '{fx_source}', '"bank"'),                          'fx_source must be'),
    ('fuel source',        jsonb_set(d, '{fuel_sources}', '{"WOB-DE-DIESEL":{"source":"eu_weekly_oil_bulletin"}}'), 'fuel_sources: series "WOB-DE-DIESEL" needs'),
    ('caps order',         jsonb_set(d, '{llm_caps}', '{"per_call_usd":5,"daily_usd":2,"monthly_usd":300}'), 'llm_caps must be'),
    ('switch',             jsonb_set(d, '{llm_enabled}', '"yes"'),                         'llm_enabled must be'),
    ('retention days',     jsonb_set(d, '{retention,raw_mail_days}', '0'),                 'retention must be')
  ) as t(label, doc, expected) loop
    p := public.company_settings_problems(c.doc);
    if not exists (select 1 from unnest(p) m where m like c.expected || '%') then
      insert into cs_failures values (format('shape check (%s): expected a problem starting %L, got %s', c.label, c.expected, p));
    end if;
  end loop;
  -- carrier labels: letters of any script, digits, spaces and & . , ' ( ) -; the carrier key is as tariffs give it
  if cardinality(public.company_settings_problems(jsonb_set(d, '{carrier_labels}',
       '[{"carrier":"Atlântico Sul Lines","label":"Atlântico Sul Lines"},{"carrier":"ONEY: ocean/network","label":"O''Neill & Sons, Ltd. (Asia)-1"},{"carrier":"北海","label":"北海航运"}]'))) <> 0 then
    insert into cs_failures values ('valid carrier labels were refused');
  end if;
  -- terms_ref counts code points (as the dashboard and the worker do): 80 accented or 60 astral characters are fine
  if cardinality(public.company_settings_problems(jsonb_set(d, '{terms_ref}', to_jsonb(repeat(U&'\00E9', 80))))) <> 0
     or cardinality(public.company_settings_problems(jsonb_set(d, '{terms_ref}', to_jsonb(repeat(U&'\+01F600', 60))))) <> 0 then
    insert into cs_failures values ('a terms reference of 80 accented or 60 astral characters was refused (code points, not bytes)');
  end if;
  -- a document the core loader will judge (an out-of-range markup) is still the right SHAPE: the worker refuses it
  if cardinality(public.company_settings_problems(jsonb_set(d, '{margin_rules}',
       '[{"id":"air-12","match":{"mode":"AIR"},"kind":"MARKUP_ON_BUY","value":"11","applies_to":"ALL","priority":0}]'))) <> 0 then
    insert into cs_failures values ('a well-shaped margin rule was refused by the shape check (range checks are loadMarginRules'')');
  end if;
end $$;

-- ── 3. only the owner updates ──
set local role anon;
do $$
begin
  begin
    perform public.update_company_settings('{}'::jsonb, 1);
    insert into cs_failures values ('anon called update_company_settings');
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
set local role service_role;
do $$
begin
  begin
    perform public.update_company_settings('{}'::jsonb, 1);
    insert into cs_failures values ('service_role called update_company_settings');
  exception when insufficient_privilege then null;
  end;
  begin
    update public.company_settings set quote_currency = 'ZAR', version = version + 1;
    insert into cs_failures values ('service_role updated company_settings directly');
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.company_settings_history (tenant_id, version, settings, changed_at) values ('0e400000-0000-4000-8000-0000000000a1', 9, '{}', now());
    insert into cs_failures values ('service_role wrote company_settings_history');
  exception when insufficient_privilege then null;
  end;
  if (select count(*) from public.company_settings where tenant_id::text like '0e400000-%') <> 2 then
    insert into cs_failures values ('service_role (the worker) cannot read the settings');
  end if;
end $$;
reset role;

set local role authenticated;
-- the reviewer and the viewer: QA403, nothing written; each reads its own tenant's settings only
do $$
declare v_who text; v_n int;
begin
  foreach v_who in array array['1e400000-0000-4000-8000-0000000000a2', '1e400000-0000-4000-8000-0000000000a3'] loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_who)::text, true);
    begin
      perform public.update_company_settings(jsonb_set((select v from cs_seen where k = 'doc_a1'), '{quote_currency}', '"ZAR"'), 1);
      insert into cs_failures values (format('%s (not an owner) updated the settings', v_who));
    exception when sqlstate 'QA403' then
      if sqlerrm not like 'update_company_settings: the % role cannot change the company settings — only the owner can' then
        insert into cs_failures values (format('the role refusal reads %L', sqlerrm));
      end if;
    end;
    select count(*) into v_n from public.company_settings;
    if v_n <> 1 or (select tenant_id from public.company_settings) <> '0e400000-0000-4000-8000-0000000000a1' then
      insert into cs_failures values (format('%s reads %s settings rows (expected its own tenant''s only)', v_who, v_n));
    end if;
    begin
      update public.company_settings set quote_currency = 'ZAR', version = version + 1;
      insert into cs_failures values (format('%s updated company_settings directly', v_who));
    exception when insufficient_privilege then null;
    end;
  end loop;
  -- the history: the reviewer reads it, the viewer does not
  perform set_config('request.jwt.claims', '{"sub":"1e400000-0000-4000-8000-0000000000a2"}', true);
  if (select count(*) from public.company_settings_history) <> 1 then
    insert into cs_failures values ('a reviewer does not read its tenant''s settings history (exactly)');
  end if;
  perform set_config('request.jwt.claims', '{"sub":"1e400000-0000-4000-8000-0000000000a3"}', true);
  if (select count(*) from public.company_settings_history) <> 0 then
    insert into cs_failures values ('a viewer reads the settings history');
  end if;
end $$;

-- the owner: stale version refused; invalid refused; a valid change is version 2
select set_config('request.jwt.claims', '{"sub":"1e400000-0000-4000-8000-0000000000a1"}', true);
do $$
declare
  d   jsonb := (select v from cs_seen where k = 'doc_a1');
  zar jsonb;
  r   jsonb;
begin
  zar := jsonb_set(jsonb_set(jsonb_set(d, '{quote_currency}', '"ZAR"'), '{terms_ref}', '"Linkport STC 2026"'), '{margin_rules}',
    '[{"id":"air-12","match":{"mode":"AIR"},"kind":"MARKUP_ON_BUY","value":"0.12","applies_to":"ALL","priority":0}]');
  begin
    perform public.update_company_settings(zar, 0);
    insert into cs_failures values ('a stale version (0) was accepted');
  exception when sqlstate 'QA409' then
    if sqlerrm not like '%changed since you opened them (version 1 is current, you edited version 0)%' then
      insert into cs_failures values (format('the stale refusal reads %L', sqlerrm));
    end if;
  end;
  begin
    perform public.update_company_settings(jsonb_set(zar, '{quote_validity_days}', '120'), 1);
    insert into cs_failures values ('an invalid document was accepted');
  exception when check_violation then
    if sqlerrm not like 'update_company_settings: the settings are invalid: quote_validity_days must be a whole number from 1 to 90%' then
      insert into cs_failures values (format('the invalid refusal reads %L', sqlerrm));
    end if;
  end;
  begin
    perform public.update_company_settings(zar - 'llm_caps', 1);
    insert into cs_failures values ('an incomplete document was accepted');
  exception when check_violation then null;
  end;
  begin
    perform public.update_company_settings(zar, null);
    insert into cs_failures values ('an update without the edited version was accepted');
  exception when check_violation then null;
  end;
  r := public.update_company_settings(zar, 1);
  insert into cs_seen values ('update', r);
  -- the same document again: nothing to write
  insert into cs_seen values ('again', public.update_company_settings(zar, 2));
  -- the version just written is now stale for the next writer that read version 1
  begin
    perform public.update_company_settings(jsonb_set(zar, '{quote_currency}', '"USD"'), 1);
    insert into cs_failures values ('a second writer of version 1 overwrote version 2');
  exception when sqlstate 'QA409' then null;
  end;
end $$;

-- another tenant's owner changes only its own row
select set_config('request.jwt.claims', '{"sub":"1e400000-0000-4000-8000-0000000000b1"}', true);
do $$
begin
  perform public.update_company_settings(jsonb_set((select v from cs_seen where k = 'doc_b1'), '{quote_validity_days}', '30'), 1);
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

do $$
declare
  s   public.company_settings;
  r   jsonb := (select v from cs_seen where k = 'update');
  a   jsonb := (select v from cs_seen where k = 'again');
  v_n int;
begin
  select * into s from public.company_settings where tenant_id = '0e400000-0000-4000-8000-0000000000a1';
  if (s.version, s.quote_currency, s.terms_ref, s.margin_rules -> 0 ->> 'id', s.quote_validity_days)
     is distinct from (2, 'ZAR', 'Linkport STC 2026', 'air-12', 14) then
    insert into cs_failures values (format('the owner''s change is not stored as version 2: %s', public.company_settings_doc(s)));
  end if;
  if (s.updated_by, s.updated_by_email) is distinct from ('1e400000-0000-4000-8000-0000000000a1'::uuid, 'owner-a@test.local') then
    insert into cs_failures values (format('the change does not name its owner (%s, %s)', s.updated_by, s.updated_by_email));
  end if;
  if (r ->> 'version')::int <> 2 or r -> 'changed' <> '["margin_rules","quote_currency","terms_ref"]'::jsonb then
    insert into cs_failures values (format('the RPC returned %s', r));
  end if;
  if (a ->> 'version')::int <> 2 or a -> 'changed' <> '[]'::jsonb then
    insert into cs_failures values (format('an unchanged document wrote a version: %s', a));
  end if;
  select count(*) into v_n from public.company_settings_history h
   where h.tenant_id = s.tenant_id and h.version = 2 and h.changed_by = '1e400000-0000-4000-8000-0000000000a1'
     and h.changed_by_email = 'owner-a@test.local' and h.settings = public.company_settings_doc(s);
  if v_n <> 1 then insert into cs_failures values (format('%s history rows for version 2 (expected 1, with the owner)', v_n)); end if;
  if (select count(*) from public.company_settings_history h where h.tenant_id = s.tenant_id) <> 2 then
    insert into cs_failures values ('tenant A''s history is not exactly versions 1 and 2');
  end if;
  select count(*) into v_n from public.audit_log l
   where l.tenant_id = s.tenant_id and l.event = 'company_settings_updated' and l.actor_type = 'user'
     and l.actor_uid = '1e400000-0000-4000-8000-0000000000a1' and l.actor_email = 'owner-a@test.local'
     and l.detail = '{"version_from":1,"version_to":2,"changed":["margin_rules","quote_currency","terms_ref"]}'::jsonb;
  if v_n <> 1 or (select count(*) from public.audit_log l where l.tenant_id = s.tenant_id and l.event = 'company_settings_updated') <> 1 then
    insert into cs_failures values (format('%s matching audit rows for the change (expected exactly 1, none for the unchanged save)', v_n));
  end if;
  if (select (version, quote_validity_days, quote_currency) from public.company_settings where tenant_id = '0e400000-0000-4000-8000-0000000000b1')
     is distinct from (2, 30, 'EUR'::text) then
    insert into cs_failures values ('tenant B''s owner did not change (only) tenant B''s settings');
  end if;
end $$;

-- ── 4. the history is append-only, the owner (postgres) included ──
do $$
begin
  begin
    update public.company_settings_history set settings = '{}' where tenant_id = '0e400000-0000-4000-8000-0000000000a1' and version = 1;
    insert into cs_failures values ('a history row was updated');
  exception when check_violation then null;
  end;
  begin
    delete from public.company_settings_history where tenant_id = '0e400000-0000-4000-8000-0000000000a1';
    insert into cs_failures values ('a history row was deleted');
  exception when check_violation then null;
  end;
  begin
    truncate public.company_settings_history;
    insert into cs_failures values ('the history was truncated');
  exception when check_violation then null;
  end;
end $$;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e400000-0000-4000-8000-0000000000a1"}', true);
do $$
begin
  begin
    update public.company_settings_history set settings = '{}';
    insert into cs_failures values ('an owner session updated the history');
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.company_settings_history;
    insert into cs_failures values ('an owner session deleted the history');
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.company_settings_history (tenant_id, version, settings, changed_at) values ('0e400000-0000-4000-8000-0000000000a1', 9, '{}', now());
    insert into cs_failures values ('an owner session inserted history');
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

-- ── 5. a direct write (owner-run SQL) is still a new, valid version, recorded with no actor ──
do $$
begin
  begin
    update public.company_settings set quote_currency = 'USD' where tenant_id = '0e400000-0000-4000-8000-0000000000a1';
    insert into cs_failures values ('a direct update kept the same version');
  exception when check_violation then null;
  end;
  begin
    update public.company_settings set quote_validity_days = 0, version = version + 1 where tenant_id = '0e400000-0000-4000-8000-0000000000a1';
    insert into cs_failures values ('a direct update stored invalid settings');
  exception when check_violation then null;
  end;
  begin
    update public.company_settings set tenant_id = '0e400000-0000-4000-8000-0000000000b1', version = version + 1
     where tenant_id = '0e400000-0000-4000-8000-0000000000a1';
    insert into cs_failures values ('a settings row moved to another tenant');
  exception when check_violation then null;
  end;
  -- a tenant with no row yet: only the guard can refuse this insert (no unique violation to hide behind)
  begin
    insert into public.company_settings (tenant_id, version) values ('0e400000-0000-4000-8000-0000000000c1', 5);
    insert into cs_failures values ('a settings row was born at version 5');
  exception when check_violation then
    if sqlerrm not like 'company_settings: a company''s settings start at version 1%' then
      insert into cs_failures values (format('the born-at-5 refusal reads %L', sqlerrm));
    end if;
  end;
  -- a settings row is never deleted, the owner (postgres) included: change it instead (a new version)
  begin
    delete from public.company_settings where tenant_id = '0e400000-0000-4000-8000-0000000000b1';
    insert into cs_failures values ('a settings row was deleted');
  exception when check_violation then
    if sqlerrm not like 'company_settings: a company''s settings are never deleted%' then
      insert into cs_failures values (format('the delete refusal reads %L', sqlerrm));
    end if;
  end;
  if not exists (select 1 from public.company_settings where tenant_id = '0e400000-0000-4000-8000-0000000000b1') then
    insert into cs_failures values ('tenant B''s settings row is gone');
  end if;
  update public.company_settings set quote_currency = 'USD', version = version + 1 where tenant_id = '0e400000-0000-4000-8000-0000000000a1';
  if not exists (select 1 from public.company_settings_history where tenant_id = '0e400000-0000-4000-8000-0000000000a1' and version = 3
                  and changed_by is null and settings ->> 'quote_currency' = 'USD') then
    insert into cs_failures values ('a direct (owner SQL) change is not in the history as version 3 with no actor');
  end if;
  if (select updated_by from public.company_settings where tenant_id = '0e400000-0000-4000-8000-0000000000a1') is not null then
    insert into cs_failures values ('a direct change kept the previous actor');
  end if;
end $$;

-- ── 5. the company's time zone (0043): an IANA name the database knows, UTC by default, Linkport's Amsterdam; the
--    owner changes it like any setting (version + 1, audited, in the history); an unknown zone is refused on every path ──
do $$
declare
  d jsonb := (select public.company_settings_doc(s) from public.company_settings s where tenant_id = '0e400000-0000-4000-8000-0000000000b1');
  c record;
  z text;
  p text[];
begin
  if (select time_zone from public.company_settings where tenant_id = '0e400000-0000-4000-8000-0000000000b1') is distinct from 'UTC' then
    insert into cs_failures values ('a new company''s time zone is not UTC');
  end if;
  if exists (select 1 from public.company_settings where tenant_id = '11111111-1111-4111-8111-111111111111')
     and (select time_zone from public.company_settings where tenant_id = '11111111-1111-4111-8111-111111111111') is distinct from 'Europe/Amsterdam' then
    insert into cs_failures values ('the seeded Linkport tenant is not in Europe/Amsterdam');
  end if;
  for c in select * from (values
    ('zone missing',   d - 'time_zone',                                       'missing setting "time_zone"'),
    ('zone unknown',   jsonb_set(d, '{time_zone}', '"Mars/Olympus"'),         'time_zone must be'),
    ('zone posix',     jsonb_set(d, '{time_zone}', '"posix/Europe/Amsterdam"'), 'time_zone must be'),
    ('zone lowercase', jsonb_set(d, '{time_zone}', '"europe/amsterdam"'),     'time_zone must be'),
    ('zone abbrev',    jsonb_set(d, '{time_zone}', '"CET"'),                  'time_zone must be'),
    ('zone a number',  jsonb_set(d, '{time_zone}', '1'),                      'time_zone must be'),
    ('zone empty',     jsonb_set(d, '{time_zone}', '""'),                     'time_zone must be')
  ) as t(label, doc, expected) loop
    p := public.company_settings_problems(c.doc);
    if not exists (select 1 from unnest(p) m where m like c.expected || '%') then
      insert into cs_failures values (format('time zone check (%s): expected a problem starting %L, got %s', c.label, c.expected, p));
    end if;
  end loop;
  foreach z in array array['UTC', 'Europe/Amsterdam', 'America/Argentina/Buenos_Aires', 'Asia/Kolkata', 'Etc/GMT+5', 'America/Port-au-Prince', 'Pacific/Chatham'] loop
    if cardinality(public.company_settings_problems(jsonb_set(d, '{time_zone}', to_jsonb(z)))) <> 0 then
      insert into cs_failures values (format('a valid time zone was refused: %s', z));
    end if;
  end loop;
  begin
    update public.company_settings set time_zone = 'Mars/Olympus', version = version + 1 where tenant_id = '0e400000-0000-4000-8000-0000000000b1';
    insert into cs_failures values ('a direct write of an unknown time zone was stored');
  exception when check_violation then null;
  end;
end $$;
insert into cs_seen select 'b1_now', jsonb_build_object('doc', public.company_settings_doc(s), 'version', s.version)
  from public.company_settings s where tenant_id = '0e400000-0000-4000-8000-0000000000b1';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"1e400000-0000-4000-8000-0000000000b1"}', true);
do $$
declare b jsonb := (select v from cs_seen where k = 'b1_now');
begin
  begin
    perform public.update_company_settings(jsonb_set(b -> 'doc', '{time_zone}', '"Mars/Olympus"'), (b ->> 'version')::int);
    insert into cs_failures values ('the owner saved an unknown time zone');
  exception when check_violation then
    if sqlerrm not like '%time_zone must be%' then insert into cs_failures values (format('the unknown zone''s refusal reads %L', sqlerrm)); end if;
  end;
  insert into cs_seen values ('tz_save', public.update_company_settings(jsonb_set(b -> 'doc', '{time_zone}', '"Asia/Singapore"'), (b ->> 'version')::int));
end $$;
reset role;
do $$
declare b jsonb := (select v from cs_seen where k = 'b1_now'); r jsonb := (select v from cs_seen where k = 'tz_save');
begin
  if r -> 'changed' is distinct from '["time_zone"]'::jsonb or (r ->> 'version')::int <> (b ->> 'version')::int + 1
     or (select time_zone from public.company_settings where tenant_id = '0e400000-0000-4000-8000-0000000000b1') is distinct from 'Asia/Singapore' then
    insert into cs_failures values (format('the owner''s time zone save returned %s', r - 'settings'));
  end if;
  if not exists (select 1 from public.company_settings_history h where h.tenant_id = '0e400000-0000-4000-8000-0000000000b1'
                  and h.version = (r ->> 'version')::int and h.settings ->> 'time_zone' = 'Asia/Singapore' and h.changed_by_email = 'owner-b@test.local')
     or not exists (select 1 from public.audit_log l where l.tenant_id = '0e400000-0000-4000-8000-0000000000b1' and l.event = 'company_settings_updated'
                     and l.detail -> 'changed' = '["time_zone"]'::jsonb and l.actor_email = 'owner-b@test.local') then
    insert into cs_failures values ('the time zone change is not in the history and the audit log');
  end if;
end $$;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from cs_failures;
  if v_fail is not null then
    raise exception E'P3A SETTINGS FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'PASS: company settings default to the legacy config, only the owner changes them (version + 1, audited, stale refused), and the history is append-only' as result;
