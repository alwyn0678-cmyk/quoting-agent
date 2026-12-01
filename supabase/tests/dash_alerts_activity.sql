-- Dashboard Stage 5 (migration 0045): alerts (dashboard_alerts / dashboard_alerts_at), their two settings, and the activity
-- timeline (activity_feed).
-- Proves:
--   * the alert settings are the settings document's 14th and 15th keys: defaults 14 days / 4 hours; the owner saves them
--     like any setting (a new version, a history row, an audit row naming them); a value out of range, fractional, a
--     string or missing is refused;
--   * snapshot alerts count the company's calendar days in its time zone (company_settings.time_zone): an active snapshot
--     whose last valid day is at most N days after today, local — today included, a lapsed but still active one included,
--     N + 1 days out not; a superseded snapshot and another company's never; 23:30 UTC on 30 November is already 1 December
--     in Amsterdam; a shared case table (with apps/web alerts.test.ts) pins the day maths across zones and DST changes;
--     the owner's N changes the selection;
--   * escalation alerts: escalated, unarchived requests that have waited at least the company's hours since their LATEST
--     escalation (their receipt when none is recorded); archived ones, ones under the threshold, re-escalated ones and
--     another company's are not listed; the six longest waiting first;
--   * dashboard_alerts: allowlisted keys only (no body, sender, tariff content or amount), any role reads it, another
--     company reads its own, no session QA401, no company QA403;
--   * activity: only activity rows (a run's usage row — model, tokens, cost, extraction — and the pipeline's intermediate
--     moves never), newest first, every kind labelled from activity_kinds() and every kind of it reachable; each item's
--     keys and each kind's detail allowlisted; canaries (a cost, a model, a diff and file hash, snapshot hashes, an
--     extraction, a body) never appear; an invitee's address for owners only; another company's rows never;
--   * keyset paging on (time, seq): pages of 3 walk the whole timeline exactly once, ties on time included; filters by
--     kind, by person (a member, or the system) and by the company's local days; bad input is 22023;
--   * an invitee's address comes from the caller's company's invitation (never from the audit row's detail), for owners;
--   * Realtime isolation: audit_log (in the supabase_realtime publication; postgres_changes are filtered by the
--     subscriber's RLS) has RLS on and exactly one read policy, tenant_id = auth_tenant_id(); a member reads their own
--     company's rows and never another's, by direct read;
--   * every guard has teeth: each is mutated away in turn and its check must then report THAT guard's failure — 24 runs,
--     each with its expected outcome; any other outcome (a setup that raised, a broken check) is reported as not caught.
-- Failures are collected and raised together. Rolls back.
begin;

create temp table aa_failures (msg text) on commit drop;
create temp table aa_seen (k text primary key, v jsonb) on commit drop;
create temp table mut_orig (fn regprocedure primary key, def text) on commit drop;
create temp table mut_runs (guard text primary key, expect text not null, outcome text) on commit drop;
grant insert, select, update, delete on aa_failures, aa_seen, mut_runs to authenticated, anon, service_role;

create function pg_temp.fail(p_msg text) returns void language sql as $f$ insert into aa_failures values (p_msg) $f$;
create function pg_temp.check(p_ok boolean, p_msg text) returns void language plpgsql as $f$
begin
  if not coalesce(p_ok, false) then insert into aa_failures values (p_msg); end if;
end $f$;
create function pg_temp.refused(p_sql text, p_state text) returns text language plpgsql as $f$
begin
  execute p_sql;
  return format('%s was not refused (expected %s)', p_sql, p_state);
exception when others then
  if sqlstate = p_state then return null; end if;
  return format('%s raised %s %s (expected %s)', p_sql, sqlstate, sqlerrm, p_state);
end $f$;
create function pg_temp.as_user(p_sub text, p_sql text) returns jsonb language plpgsql as $f$
declare v jsonb;
begin
  set local role authenticated;
  perform set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', p_sub), true);
  execute p_sql into v;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v;
exception when others then
  reset role;
  perform set_config('request.jwt.claims', '', true);
  raise;
end $f$;
create function pg_temp.refused_as(p_sub text, p_sql text, p_state text) returns text language plpgsql as $f$
declare v text;
begin
  set local role authenticated;
  perform set_config('request.jwt.claims', case when p_sub is null then '' else format('{"sub":"%s","role":"authenticated"}', p_sub) end, true);
  v := pg_temp.refused(p_sql, p_state);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v;
end $f$;

-- ── fixture ──
insert into public.tenants (id, name) values
  ('0e450000-0000-4000-8000-0000000000c1', 'Alerts Tenant A'),
  ('0e450000-0000-4000-8000-0000000000d1', 'Alerts Tenant B');
insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000c1', 'authenticated', 'authenticated', 'al-owner@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000c2', 'authenticated', 'authenticated', 'al-reviewer@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000c3', 'authenticated', 'authenticated', 'al-viewer@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000d1', 'authenticated', 'authenticated', 'al-other@test.local', now(), now()),
  ('00000000-0000-0000-0000-000000000000', '1e450000-0000-4000-8000-0000000000e1', 'authenticated', 'authenticated', 'al-nobody@test.local', now(), now());
insert into public.profiles (user_id, tenant_id, role) values
  ('1e450000-0000-4000-8000-0000000000c1', '0e450000-0000-4000-8000-0000000000c1', 'owner'),
  ('1e450000-0000-4000-8000-0000000000c2', '0e450000-0000-4000-8000-0000000000c1', 'reviewer'),
  ('1e450000-0000-4000-8000-0000000000c3', '0e450000-0000-4000-8000-0000000000c1', 'viewer'),
  ('1e450000-0000-4000-8000-0000000000d1', '0e450000-0000-4000-8000-0000000000d1', 'owner');
insert into public.company_settings (tenant_id, time_zone) values ('0e450000-0000-4000-8000-0000000000c1', 'Europe/Amsterdam');
insert into public.company_settings (tenant_id) values ('0e450000-0000-4000-8000-0000000000d1');

-- ── 1. the two settings ──
select pg_temp.check(s.alert_snapshot_days = 14 and s.alert_escalation_hours = 4
                     and public.company_settings_doc(s) ->> 'alert_snapshot_days' = '14' and public.company_settings_doc(s) ->> 'alert_escalation_hours' = '4'
                     and (select count(*) from jsonb_object_keys(public.company_settings_doc(s))) = 15,
                     'the alert settings are not the document''s 14th and 15th keys with defaults 14 / 4')
  from public.company_settings s where s.tenant_id = '0e450000-0000-4000-8000-0000000000c1';
select pg_temp.fail(format('%s: %s', label, coalesce(array_to_string(public.company_settings_problems(doc), '; '), 'accepted')))
  from (select label, doc, want from (values
    ('days 0', 'alert_snapshot_days', '0'::jsonb, 'alert_snapshot_days must be'),
    ('days 91', 'alert_snapshot_days', '91', 'alert_snapshot_days must be'),
    ('days 1.5', 'alert_snapshot_days', '1.5', 'alert_snapshot_days must be'),
    ('days string', 'alert_snapshot_days', '"14"', 'alert_snapshot_days must be'),
    ('days null', 'alert_snapshot_days', 'null', 'alert_snapshot_days must be'),
    ('hours 0', 'alert_escalation_hours', '0', 'alert_escalation_hours must be'),
    ('hours 169', 'alert_escalation_hours', '169', 'alert_escalation_hours must be'),
    ('hours -4', 'alert_escalation_hours', '-4', 'alert_escalation_hours must be'),
    ('hours string', 'alert_escalation_hours', '"4"', 'alert_escalation_hours must be')) t(label, k, val, want),
    lateral (select jsonb_set(public.company_settings_doc(s), array[t.k], t.val) as doc from public.company_settings s
              where s.tenant_id = '0e450000-0000-4000-8000-0000000000c1') d) c
 where not exists (select 1 from unnest(public.company_settings_problems(doc)) p where p like want || '%');
select pg_temp.check(exists (select 1 from unnest(public.company_settings_problems(public.company_settings_doc(s) - 'alert_escalation_hours')) p
                              where p = 'missing setting "alert_escalation_hours"')
                     and cardinality(public.company_settings_problems(jsonb_set(jsonb_set(public.company_settings_doc(s), '{alert_snapshot_days}', '90'), '{alert_escalation_hours}', '168'))) = 0
                     and cardinality(public.company_settings_problems(jsonb_set(jsonb_set(public.company_settings_doc(s), '{alert_snapshot_days}', '1'), '{alert_escalation_hours}', '1'))) = 0,
                     'a missing alert setting is accepted, or the bounds 1 / 90 / 168 are refused')
  from public.company_settings s where s.tenant_id = '0e450000-0000-4000-8000-0000000000c1';
-- the owner saves them like any setting: a version, a history row, an audit row naming them
insert into aa_seen select 'save', pg_temp.as_user('1e450000-0000-4000-8000-0000000000c1', format(
  'select public.update_company_settings(%L, %s)',
  jsonb_set(jsonb_set(public.company_settings_doc(s), '{alert_snapshot_days}', '21'), '{alert_escalation_hours}', '8'), s.version))
  from public.company_settings s where s.tenant_id = '0e450000-0000-4000-8000-0000000000c1';
select pg_temp.check(v -> 'changed' = '["alert_escalation_hours", "alert_snapshot_days"]'::jsonb
                     and exists (select 1 from public.company_settings_history h where h.tenant_id = '0e450000-0000-4000-8000-0000000000c1'
                                  and h.version = (v ->> 'version')::int and h.settings ->> 'alert_snapshot_days' = '21' and h.settings ->> 'alert_escalation_hours' = '8')
                     and exists (select 1 from public.audit_log a where a.tenant_id = '0e450000-0000-4000-8000-0000000000c1' and a.event = 'company_settings_updated'
                                  and a.detail -> 'changed' = '["alert_escalation_hours", "alert_snapshot_days"]'::jsonb),
                     format('saving the alert settings: %s', v)) from aa_seen where k = 'save';
-- back to 14 / 4 for the cases below (another version)
select pg_temp.as_user('1e450000-0000-4000-8000-0000000000c1', format('select public.update_company_settings(%L, %s)',
  jsonb_set(jsonb_set(public.company_settings_doc(s), '{alert_snapshot_days}', '14'), '{alert_escalation_hours}', '4'), s.version))
  from public.company_settings s where s.tenant_id = '0e450000-0000-4000-8000-0000000000c1';
select pg_temp.fail(m) from (values
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000c2', format('select public.update_company_settings(%L, 1)',
     (select public.company_settings_doc(s) from public.company_settings s where s.tenant_id = '0e450000-0000-4000-8000-0000000000c1')), 'QA403'))) t(m) where m is not null;

-- ── 2. the day maths: one case table, shared with apps/web src/lib/alerts.ts (alerts.test.ts reads it) ──
-- $alert-cases$ as_of | tz | valid_to | days_left
create temp table aa_day_cases (as_of timestamptz, tz text, valid_to date, days_left int);
insert into aa_day_cases values
  ('2026-11-30T23:30:00Z', 'Europe/Amsterdam', '2026-12-01', 0),
  ('2026-11-30T23:30:00Z', 'UTC', '2026-12-01', 1),
  ('2026-11-30T22:59:59Z', 'Europe/Amsterdam', '2026-12-01', 1),
  ('2026-03-29T00:30:00Z', 'Europe/Amsterdam', '2026-03-29', 0),
  ('2026-03-28T23:30:00Z', 'Europe/Amsterdam', '2026-04-11', 13),
  ('2026-10-24T22:30:00Z', 'Europe/Amsterdam', '2026-10-25', 0),
  ('2026-10-25T23:30:00Z', 'Europe/Amsterdam', '2026-10-26', 0),
  ('2026-12-31T23:59:59Z', 'America/New_York', '2027-01-01', 1),
  ('2026-06-01T00:00:00Z', 'Asia/Tokyo', '2026-05-31', -1),
  ('2026-06-01T00:00:00Z', 'Pacific/Kiritimati', '2026-06-01', 0),
  ('2026-06-01T10:59:59Z', 'Pacific/Pago_Pago', '2026-06-15', 15),
  ('2026-06-01T11:00:00Z', 'Pacific/Pago_Pago', '2026-06-15', 14),
  ('2027-02-28T12:00:00Z', 'UTC', '2027-03-01', 1),
  ('2028-02-28T12:00:00Z', 'UTC', '2028-03-01', 2);
-- $end-alert-cases$
select pg_temp.fail(format('day maths: at %s in %s, %s is %s days away (expected %s)', as_of, tz, valid_to, valid_to - (as_of at time zone tz)::date, days_left))
  from aa_day_cases where valid_to - (as_of at time zone tz)::date <> days_left;

-- ── 3. alerts fixture: snapshots and escalations, "now" = 2026-11-30 23:30 UTC (1 December, 00:30 in Amsterdam) ──
insert into public.rate_mappings (tenant_id, mapping_id, version, spec, fingerprint) values
  ('0e450000-0000-4000-8000-0000000000c1', 'al/fcl', 1, '{"mapping":"al/fcl"}', 'fp-al'),
  ('0e450000-0000-4000-8000-0000000000d1', 'al/fcl', 1, '{"mapping":"al/fcl"}', 'fp-al-b');
insert into public.rate_imports (id, tenant_id, file_sha256, file_name, mapping_id, mapping_version, status, issues, reconciliation, tariffs, diff, created_by) values
  ('a1450000-0000-4000-8000-0000000000c1', '0e450000-0000-4000-8000-0000000000c1', repeat('a', 64), 'alerts.xlsx', 'al/fcl', 1, 'ready', '[]', '{}', '[]', '{}', 'test'),
  ('a1450000-0000-4000-8000-0000000000d1', '0e450000-0000-4000-8000-0000000000d1', repeat('b', 64), 'alerts-b.xlsx', 'al/fcl', 1, 'ready', '[]', '{}', '[]', '{}', 'test');
do $$
begin
  perform set_config('quoteagent.allow_rate_activation', 'on', true);
  insert into public.tariff_snapshots (id, tenant_id, import_id, tariff_id, version, modes, tariff, valid_from, valid_to, status, activated_by, activated_at) values
    ('5a450000-0000-4000-8000-000000000001', '0e450000-0000-4000-8000-0000000000c1', 'a1450000-0000-4000-8000-0000000000c1', 'lapsed', 'v1', array['FCL'], '{"lines":[{"rate":"999 USD canary-amount"}]}', '2026-09-01', '2026-11-30', 'active', '1e450000-0000-4000-8000-0000000000c1', now()),
    ('5a450000-0000-4000-8000-000000000002', '0e450000-0000-4000-8000-0000000000c1', 'a1450000-0000-4000-8000-0000000000c1', 'last-day', 'v1', array['FCL'], '{}', '2026-09-01', '2026-12-01', 'active', '1e450000-0000-4000-8000-0000000000c1', now()),
    ('5a450000-0000-4000-8000-000000000003', '0e450000-0000-4000-8000-0000000000c1', 'a1450000-0000-4000-8000-0000000000c1', 'in-14', 'v2', array['FCL', 'LCL'], '{}', '2026-09-01', '2026-12-15', 'active', '1e450000-0000-4000-8000-0000000000c1', now()),
    ('5a450000-0000-4000-8000-000000000004', '0e450000-0000-4000-8000-0000000000c1', 'a1450000-0000-4000-8000-0000000000c1', 'in-15', 'v1', array['AIR'], '{}', '2026-09-01', '2026-12-16', 'active', '1e450000-0000-4000-8000-0000000000c1', now()),
    ('5a450000-0000-4000-8000-000000000005', '0e450000-0000-4000-8000-0000000000c1', 'a1450000-0000-4000-8000-0000000000c1', 'old', 'v1', array['FCL'], '{}', '2026-09-01', '2026-12-02', 'active', '1e450000-0000-4000-8000-0000000000c1', now()),
    ('5a450000-0000-4000-8000-000000000006', '0e450000-0000-4000-8000-0000000000d1', 'a1450000-0000-4000-8000-0000000000d1', 'b-only', 'v1', array['FCL'], '{}', '2026-09-01', '2026-12-02', 'active', '1e450000-0000-4000-8000-0000000000d1', now());
  update public.tariff_snapshots set status = 'superseded', superseded_at = now(), superseded_from = '2026-11-01', superseded_by_import = 'a1450000-0000-4000-8000-0000000000c1'
   where id = '5a450000-0000-4000-8000-000000000005';
  perform set_config('quoteagent.allow_rate_activation', 'off', true);
end $$;
-- escalations, relative to "now" (N): E1 escalated N − 5 h (listed), E2 N − 3 h (under 4 h), E3 N − 9 h but archived,
-- E4 received N − 6 h with no transition recorded (listed, by its receipt), E5 escalated N − 30 h then re-run and escalated
-- again N − 1 h (its latest: not listed), B1 another company's at N − 10 h
create function pg_temp.n() returns timestamptz language sql immutable as $f$ select '2026-11-30T23:30:00Z'::timestamptz $f$;
insert into public.quote_requests (id, tenant_id, source, from_email, subject, body, status, escalation_reason, archived_at, created_at) values
  ('0c450000-0000-4000-8000-0000000000e1', '0e450000-0000-4000-8000-0000000000c1', 'sample', 'canary-e1@example.com', 'E1 dangerous goods', 'canary body e1', 'escalated', 'out_of_scope_cargo', null, pg_temp.n() - interval '6 hours'),
  ('0c450000-0000-4000-8000-0000000000e2', '0e450000-0000-4000-8000-0000000000c1', 'sample', 'canary-e2@example.com', 'E2 recent', 'canary body e2', 'escalated', 'missing_required_field', null, pg_temp.n() - interval '4 hours'),
  ('0c450000-0000-4000-8000-0000000000e3', '0e450000-0000-4000-8000-0000000000c1', 'sample', 'canary-e3@example.com', 'E3 archived', 'canary body e3', 'escalated', 'missing_required_field', pg_temp.n() - interval '1 hour', pg_temp.n() - interval '10 hours'),
  ('0c450000-0000-4000-8000-0000000000e4', '0e450000-0000-4000-8000-0000000000c1', 'sample', 'canary-e4@example.com', 'E4 no transition', 'canary body e4', 'escalated', null, null, pg_temp.n() - interval '6 hours'),
  ('0c450000-0000-4000-8000-0000000000e5', '0e450000-0000-4000-8000-0000000000c1', 'sample', 'canary-e5@example.com', 'E5 again', 'canary body e5', 'escalated', 'missing_required_field', null, pg_temp.n() - interval '31 hours'),
  ('0c450000-0000-4000-8000-0000000000b9', '0e450000-0000-4000-8000-0000000000d1', 'sample', 'canary-b1@example.com', 'B1 other company', 'canary body b1', 'escalated', 'missing_required_field', null, pg_temp.n() - interval '11 hours');
insert into public.audit_log (tenant_id, request_id, event, actor_type, detail, created_at) values
  ('0e450000-0000-4000-8000-0000000000c1', '0c450000-0000-4000-8000-0000000000e1', 'transition', 'system', '{"from":"processing","to":"escalated","reason":"out_of_scope_cargo"}', pg_temp.n() - interval '5 hours'),
  ('0e450000-0000-4000-8000-0000000000c1', '0c450000-0000-4000-8000-0000000000e2', 'transition', 'system', '{"from":"processing","to":"escalated","reason":"missing_required_field"}', pg_temp.n() - interval '3 hours'),
  ('0e450000-0000-4000-8000-0000000000c1', '0c450000-0000-4000-8000-0000000000e3', 'transition', 'system', '{"from":"processing","to":"escalated","reason":"missing_required_field"}', pg_temp.n() - interval '9 hours'),
  ('0e450000-0000-4000-8000-0000000000c1', '0c450000-0000-4000-8000-0000000000e5', 'transition', 'system', '{"from":"processing","to":"escalated","reason":"missing_required_field"}', pg_temp.n() - interval '30 hours'),
  ('0e450000-0000-4000-8000-0000000000c1', '0c450000-0000-4000-8000-0000000000e5', 'transition', 'system', '{"from":"processing","to":"escalated","reason":"missing_required_field"}', pg_temp.n() - interval '1 hour'),
  ('0e450000-0000-4000-8000-0000000000d1', '0c450000-0000-4000-8000-0000000000b9', 'transition', 'system', '{"from":"processing","to":"escalated","reason":"missing_required_field"}', pg_temp.n() - interval '10 hours');

create function pg_temp.alerts_a(v jsonb) returns text language plpgsql as $f$
begin
  if (select array_agg(k order by k) from jsonb_object_keys(v) k) <> array['as_of', 'escalations', 'settings', 'snapshots', 'today', 'tz'] then
    return format('alert keys %s', (select array_agg(k order by k) from jsonb_object_keys(v) k));
  end if;
  if v ->> 'tz' <> 'Europe/Amsterdam' or v ->> 'today' <> '2026-12-01' or v -> 'settings' <> '{"snapshot_days": 14, "escalation_hours": 4}' then
    return format('alerts: tz %s, today %s, settings %s', v ->> 'tz', v ->> 'today', v -> 'settings');
  end if;
  if (v -> 'snapshots' ->> 'total')::int <> 3
     or (select string_agg(s ->> 'tariff_id', ',' order by o) from jsonb_array_elements(v -> 'snapshots' -> 'items') with ordinality x(s, o)) <> 'lapsed,last-day,in-14' then
    return format('snapshot alerts: %s', v -> 'snapshots');
  end if;
  if exists (select 1 from jsonb_array_elements(v -> 'snapshots' -> 'items') s
              where (select array_agg(k order by k) from jsonb_object_keys(s) k) <> array['id', 'import_id', 'modes', 'tariff_id', 'valid_to', 'version']) then
    return 'a snapshot alert carries a key outside the allowlist';
  end if;
  if v -> 'snapshots' -> 'items' -> 2 <> '{"id": "5a450000-0000-4000-8000-000000000003", "import_id": "a1450000-0000-4000-8000-0000000000c1", "tariff_id": "in-14", "version": "v2", "modes": ["FCL", "LCL"], "valid_to": "2026-12-15"}'::jsonb then
    return format('the in-14 alert reads %s', v -> 'snapshots' -> 'items' -> 2);
  end if;
  if (v -> 'escalations' ->> 'total')::int <> 2
     or (select string_agg(e ->> 'subject', ',' order by o) from jsonb_array_elements(v -> 'escalations' -> 'items') with ordinality x(e, o)) <> 'E4 no transition,E1 dangerous goods' then
    return format('escalation alerts: %s', v -> 'escalations');
  end if;
  if v -> 'escalations' -> 'items' -> 1 <> jsonb_build_object('id', '0c450000-0000-4000-8000-0000000000e1', 'subject', 'E1 dangerous goods', 'reason', 'out_of_scope_cargo',
                                                               'escalated_at', pg_temp.n() - interval '5 hours')
     or v -> 'escalations' -> 'items' -> 0 -> 'reason' <> 'null' then
    return format('an escalation alert reads %s', v -> 'escalations' -> 'items');
  end if;
  if v::text ~ '(canary|example\.com|USD|"body"|from_email|"tariff")' then
    return 'an alert leaks a body, a sender, tariff content or an amount';
  end if;
  return null;
end $f$;
insert into aa_seen values ('alerts_a', public.dashboard_alerts_at('0e450000-0000-4000-8000-0000000000c1', pg_temp.n()));
select pg_temp.fail('alerts A: ' || pg_temp.alerts_a(v)) from aa_seen where k = 'alerts_a' and pg_temp.alerts_a(v) is not null;
-- B: its own snapshot (valid to 2 December, UTC) and its own escalation, none of A's
select pg_temp.check((v -> 'snapshots' ->> 'total')::int = 1 and v -> 'snapshots' -> 'items' -> 0 ->> 'tariff_id' = 'b-only'
                     and (v -> 'escalations' ->> 'total')::int = 1 and v -> 'escalations' -> 'items' -> 0 ->> 'subject' = 'B1 other company'
                     and v ->> 'tz' = 'UTC' and v ->> 'today' = '2026-11-30',
                     format('alerts B: %s', v))
  from (select public.dashboard_alerts_at('0e450000-0000-4000-8000-0000000000d1', pg_temp.n()) v) b;
-- the owner's N moves the window: 15 days takes in-15
update public.company_settings set alert_snapshot_days = 15, version = version + 1 where tenant_id = '0e450000-0000-4000-8000-0000000000c1';
select pg_temp.check((public.dashboard_alerts_at('0e450000-0000-4000-8000-0000000000c1', pg_temp.n()) -> 'snapshots' ->> 'total')::int = 4, 'a 15-day window did not take in in-15');
update public.company_settings set alert_snapshot_days = 14, alert_escalation_hours = 6, version = version + 1 where tenant_id = '0e450000-0000-4000-8000-0000000000c1';
select pg_temp.check((public.dashboard_alerts_at('0e450000-0000-4000-8000-0000000000c1', pg_temp.n()) -> 'escalations' ->> 'total')::int = 1, 'a 6-hour threshold did not drop E1');
update public.company_settings set alert_escalation_hours = 4, version = version + 1 where tenant_id = '0e450000-0000-4000-8000-0000000000c1';
-- the wrapper: roles and refusals
-- (dashboard_alerts reads the real clock: only what does not depend on it is checked)
select pg_temp.check(pg_temp.as_user('1e450000-0000-4000-8000-0000000000c3', 'select public.dashboard_alerts()') ->> 'tz' = 'Europe/Amsterdam'
                     and pg_temp.as_user('1e450000-0000-4000-8000-0000000000c3', 'select public.dashboard_alerts()') -> 'settings' = '{"snapshot_days": 14, "escalation_hours": 4}',
                     'a viewer does not read the company''s alerts');
select pg_temp.fail(m) from (values
  (pg_temp.refused_as(null, 'select public.dashboard_alerts()', 'QA401')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000e1', 'select public.dashboard_alerts()', 'QA403'))) t(m) where m is not null;
select pg_temp.check(not has_function_privilege('anon', 'public.dashboard_alerts()', 'EXECUTE')
                     and not has_function_privilege('authenticated', 'public.dashboard_alerts_at(uuid, timestamptz)', 'EXECUTE')
                     and not has_function_privilege('service_role', 'public.dashboard_alerts_at(uuid, timestamptz)', 'EXECUTE'),
                     'dashboard_alerts is anon-callable, or its body has an API role');

-- ── 4. activity fixture (company A, and one row of B's) ──
-- times: T = 2026-11-29 12:00 UTC, each row a minute later; two rows share a time (the tie the cursor must split)
create function pg_temp.t(p_min int) returns timestamptz language sql immutable as $f$ select '2026-11-29T12:00:00Z'::timestamptz + make_interval(mins => p_min) $f$;
insert into public.quote_requests (id, tenant_id, source, from_email, subject, body, status, created_at) values
  ('0c450000-0000-4000-8000-0000000000f1', '0e450000-0000-4000-8000-0000000000c1', 'sample', 'canary-f1@example.com', 'F1 reefer to Santos', 'canary body f1', 'awaiting_review', pg_temp.t(0));
insert into public.audit_log (tenant_id, request_id, event, actor_type, actor_id, actor_uid, actor_email, model, input_tokens, output_tokens, est_cost_usd, detail, created_at) values
  ('0e450000-0000-4000-8000-0000000000c1', '0c450000-0000-4000-8000-0000000000f1', 'transition', 'system', null, null, null, null, null, null, null, '{"from":"received","to":"processing"}', pg_temp.t(1)),
  ('0e450000-0000-4000-8000-0000000000c1', '0c450000-0000-4000-8000-0000000000f1', 'quote', 'system', null, null, null, 'canary-model', 1234, 567, 0.0123, '{"extraction":{"origin":"canary-extraction"},"outcome":{"total":"canary-total"}}', pg_temp.t(2)),
  ('0e450000-0000-4000-8000-0000000000c1', '0c450000-0000-4000-8000-0000000000f1', 'transition', 'system', null, null, null, null, null, null, null, '{"from":"processing","to":"awaiting_review"}', pg_temp.t(2)),
  ('0e450000-0000-4000-8000-0000000000c1', '0c450000-0000-4000-8000-0000000000f1', 'transition', 'user', '1e450000-0000-4000-8000-0000000000c2', '1e450000-0000-4000-8000-0000000000c2', 'al-reviewer@test.local', null, null, null, null, '{"from":"awaiting_review","to":"sending"}', pg_temp.t(3)),
  ('0e450000-0000-4000-8000-0000000000c1', '0c450000-0000-4000-8000-0000000000f1', 'transition', 'system', null, null, null, null, null, null, null, '{"from":"sending","to":"awaiting_review"}', pg_temp.t(4)),
  ('0e450000-0000-4000-8000-0000000000c1', '0c450000-0000-4000-8000-0000000000f1', 'transition', 'user', '1e450000-0000-4000-8000-0000000000c1', '1e450000-0000-4000-8000-0000000000c1', 'al-owner@test.local', null, null, null, null, '{"from":"awaiting_review","to":"sending"}', pg_temp.t(5)),
  ('0e450000-0000-4000-8000-0000000000c1', '0c450000-0000-4000-8000-0000000000f1', 'transition', 'system', null, null, null, null, null, null, null, '{"from":"sending","to":"sent"}', pg_temp.t(6)),
  ('0e450000-0000-4000-8000-0000000000c1', '0c450000-0000-4000-8000-0000000000e1', 'transition', 'system', null, null, null, null, null, null, null, '{"from":"processing","to":"escalated","reason":"out_of_scope_cargo"}', pg_temp.t(7)),
  ('0e450000-0000-4000-8000-0000000000c1', '0c450000-0000-4000-8000-0000000000e1', 'transition', 'user', '1e450000-0000-4000-8000-0000000000c2', '1e450000-0000-4000-8000-0000000000c2', 'al-reviewer@test.local', null, null, null, null, '{"from":"escalated","to":"received"}', pg_temp.t(8)),
  ('0e450000-0000-4000-8000-0000000000c1', '0c450000-0000-4000-8000-0000000000e1', 'transition', 'system', null, null, null, null, null, null, null, '{"from":"processing","to":"error"}', pg_temp.t(9)),
  ('0e450000-0000-4000-8000-0000000000c1', '0c450000-0000-4000-8000-0000000000e1', 'archived', 'user', '1e450000-0000-4000-8000-0000000000c2', '1e450000-0000-4000-8000-0000000000c2', 'al-reviewer@test.local', null, null, null, null, null, pg_temp.t(10)),
  ('0e450000-0000-4000-8000-0000000000c1', '0c450000-0000-4000-8000-0000000000e1', 'unarchived', 'user', '1e450000-0000-4000-8000-0000000000c2', '1e450000-0000-4000-8000-0000000000c2', 'al-reviewer@test.local', null, null, null, null, null, pg_temp.t(10)),
  ('0e450000-0000-4000-8000-0000000000c1', null, 'rate_import_activated', 'user', '1e450000-0000-4000-8000-0000000000c2', '1e450000-0000-4000-8000-0000000000c2', 'al-reviewer@test.local', null, null, null, null,
   '{"import_id":"a1450000-0000-4000-8000-0000000000c1","mapping_id":"al/fcl","mapping_version":1,"diff_hash":"canary-diff-hash","snapshots":[{"id":"x","content_hash":"canary-content-hash","canonical_hash":"canary-canonical"},{"id":"y"}]}', pg_temp.t(11)),
  ('0e450000-0000-4000-8000-0000000000c1', null, 'rate_import_rejected', 'user', '1e450000-0000-4000-8000-0000000000c2', '1e450000-0000-4000-8000-0000000000c2', 'al-reviewer@test.local', null, null, null, null,
   '{"import_id":"a1450000-0000-4000-8000-0000000000c1","mapping_id":"al/fcl","reason":"Wrong quarter","file_sha256":"canary-file-sha"}', pg_temp.t(12)),
  ('0e450000-0000-4000-8000-0000000000c1', null, 'company_settings_updated', 'user', '1e450000-0000-4000-8000-0000000000c1', '1e450000-0000-4000-8000-0000000000c1', 'al-owner@test.local', null, null, null, null,
   '{"version_from":3,"version_to":4,"changed":["time_zone","canary_key"]}', pg_temp.t(13)),
  ('0e450000-0000-4000-8000-0000000000c1', null, 'profile_role_changed', 'user', '1e450000-0000-4000-8000-0000000000c1', '1e450000-0000-4000-8000-0000000000c1', 'al-owner@test.local', null, null, null, null,
   '{"user_id":"1e450000-0000-4000-8000-0000000000c2","from":"viewer","to":"reviewer"}', pg_temp.t(14)),
  ('0e450000-0000-4000-8000-0000000000c1', null, 'member_invited', 'user', '1e450000-0000-4000-8000-0000000000c1', '1e450000-0000-4000-8000-0000000000c1', 'al-owner@test.local', null, null, null, null,
   '{"invitation_id":"5e450000-0000-4000-8000-0000000000f1","role":"viewer"}', pg_temp.t(15)),
  ('0e450000-0000-4000-8000-0000000000c1', null, 'invitation_resent', 'user', '1e450000-0000-4000-8000-0000000000c1', '1e450000-0000-4000-8000-0000000000c1', 'al-owner@test.local', null, null, null, null,
   '{"invitation_id":"5e450000-0000-4000-8000-0000000000f1","email":"canary-stray@new.example","role":"viewer","send_count":2}', pg_temp.t(16)),
  ('0e450000-0000-4000-8000-0000000000c1', null, 'invitation_revoked', 'user', '1e450000-0000-4000-8000-0000000000c1', '1e450000-0000-4000-8000-0000000000c1', 'al-owner@test.local', null, null, null, null,
   '{"invitation_id":"5e450000-0000-4000-8000-0000000000f1","role":"viewer","link_revoked":true}', pg_temp.t(17)),
  ('0e450000-0000-4000-8000-0000000000c1', null, 'invitation_accepted', 'user', '1e450000-0000-4000-8000-0000000000c3', '1e450000-0000-4000-8000-0000000000c3', 'al-viewer@test.local', null, null, null, null,
   '{"invitation_id":"5e450000-0000-4000-8000-0000000000f2","role":"viewer","user_id":"1e450000-0000-4000-8000-0000000000c3"}', pg_temp.t(18)),
  ('0e450000-0000-4000-8000-0000000000c1', null, 'member_removed', 'user', '1e450000-0000-4000-8000-0000000000c1', '1e450000-0000-4000-8000-0000000000c1', 'al-owner@test.local', null, null, null, null,
   '{"user_id":"1e450000-0000-4000-8000-0000000000c3"}', pg_temp.t(19)),
  ('0e450000-0000-4000-8000-0000000000c1', null, 'member_restored', 'system', null, null, null, null, null, null, null,
   '{"user_id":"1e450000-0000-4000-8000-0000000000c3"}', pg_temp.t(20)),
  ('0e450000-0000-4000-8000-0000000000c1', '0c450000-0000-4000-8000-0000000000e4', 'transition', 'system', null, null, null, null, null, null, null, '{"from":"processing","to":"escalated","reason":"BAD reason!"}', pg_temp.t(21)),
  ('0e450000-0000-4000-8000-0000000000d1', '0c450000-0000-4000-8000-0000000000b9', 'transition', 'user', '1e450000-0000-4000-8000-0000000000d1', '1e450000-0000-4000-8000-0000000000d1', 'al-other@test.local', null, null, null, null, '{"from":"awaiting_review","to":"sending"}', pg_temp.t(22));
-- the invitations those rows name (the address is read from here, for owners); B's own invitation, which a forged A row names
insert into public.member_invitations (id, tenant_id, email, role, state, expires_at, last_sent_at, revoked_at, accepted_at) values
  ('5e450000-0000-4000-8000-0000000000f1', '0e450000-0000-4000-8000-0000000000c1', 'new.colleague@new.example', 'viewer', 'revoked', now() + interval '6 days', now(), now(), null),
  ('5e450000-0000-4000-8000-0000000000f2', '0e450000-0000-4000-8000-0000000000c1', 'al-viewer@test.local', 'viewer', 'accepted', now() + interval '6 days', now(), null, now()),
  ('5e450000-0000-4000-8000-0000000000f3', '0e450000-0000-4000-8000-0000000000d1', 'b-secret@new.example', 'viewer', 'pending', now() + interval '6 days', now(), null, null);
insert into public.audit_log (tenant_id, request_id, event, actor_type, actor_id, actor_uid, actor_email, detail, created_at) values
  ('0e450000-0000-4000-8000-0000000000c1', null, 'member_invited', 'user', '1e450000-0000-4000-8000-0000000000c1', '1e450000-0000-4000-8000-0000000000c1', 'al-owner@test.local',
   '{"invitation_id":"5e450000-0000-4000-8000-0000000000f3","role":"viewer"}', '2026-11-28T12:00:00Z');
-- (the settings saves of §1 and the A escalations of §3 are activity too: the cases below filter to the fixture's day)

-- the fixture's day, 29 November (Amsterdam) — its rows only
create function pg_temp.feed(p_sub text, p_kinds text, p_actor text, p_limit int, p_before_at text default null, p_before_seq bigint default null) returns jsonb language sql as $f$
  select pg_temp.as_user(p_sub, format('select public.activity_feed(%s, %s, %L, %L, %s, %s, %s)',
    coalesce(quote_literal(p_kinds) || '::text[]', 'null'), coalesce(quote_literal(p_actor), 'null'), '2026-11-29', '2026-11-29',
    coalesce(quote_literal(p_before_at) || '::timestamptz', 'null'), coalesce(p_before_seq::text, 'null'), p_limit))
$f$;
insert into aa_seen values ('feed_owner', pg_temp.feed('1e450000-0000-4000-8000-0000000000c1', null, null, 100));
insert into aa_seen values ('feed_reviewer', pg_temp.feed('1e450000-0000-4000-8000-0000000000c2', null, null, 100));

create function pg_temp.feed_shape(v jsonb) returns text language plpgsql as $f$
declare it jsonb; want text[];
begin
  if (select array_agg(k order by k) from jsonb_object_keys(v) k) <> array['items', 'next', 'tz'] then
    return format('feed keys %s', (select array_agg(k order by k) from jsonb_object_keys(v) k));
  end if;
  for it in select * from jsonb_array_elements(v -> 'items') loop
    if (select array_agg(k order by k) from jsonb_object_keys(it) k) <> array['actor', 'at', 'detail', 'kind', 'request', 'seq'] then
      return format('an item carries keys %s', (select array_agg(k order by k) from jsonb_object_keys(it) k));
    end if;
    if (select array_agg(k order by k) from jsonb_object_keys(it -> 'actor') k) <> array['email', 'id', 'type'] then
      return format('an actor carries keys %s', it -> 'actor');
    end if;
    if it -> 'request' <> 'null' and (select array_agg(k order by k) from jsonb_object_keys(it -> 'request') k) <> array['archived', 'id', 'subject'] then
      return format('a request carries keys %s', it -> 'request');
    end if;
    if not (it ->> 'kind' = any (public.activity_kinds())) then
      return format('kind %s is not in activity_kinds()', it ->> 'kind');
    end if;
    want := case
      when it ->> 'kind' = 'rerun' then array['from']
      when it ->> 'kind' = 'escalated' then array['reason']
      when it ->> 'kind' = 'rate_import_activated' then array['import_id', 'mapping_id', 'snapshots']
      when it ->> 'kind' = 'rate_import_rejected' then array['import_id', 'mapping_id', 'reason']
      when it ->> 'kind' = 'settings_updated' then array['changed', 'version_from', 'version_to']
      when it ->> 'kind' = 'role_changed' then array['from', 'member', 'to']
      when it ->> 'kind' in ('member_removed', 'member_restored') then array['member']
      when it ->> 'kind' in ('member_invited', 'invitation_resent', 'invitation_revoked', 'invitation_accepted') then array['email', 'invitation_id', 'role']
      else null end;
    if coalesce((select array_agg(k order by k) from jsonb_object_keys(it -> 'detail') k), '{}') <> coalesce(want, '{}') then
      return format('%s detail carries %s', it ->> 'kind', it -> 'detail');
    end if;
  end loop;
  if v::text ~* '(canary|est_cost|tokens|"model"|diff_hash|file_sha|content_hash|canonical|extraction|outcome|"body"|example\.com)' then
    return format('the feed leaks a cost, a model, a hash, an extraction, a body or a sender: %s', v);
  end if;
  if v::text ~ '(Alerts Tenant B|al-other@|0c450000-0000-4000-8000-0000000000b9)' then
    return 'another company''s activity leaks into the feed';
  end if;
  return null;
end $f$;
-- what is never activity: the run's usage rows and the pipeline's own intermediate moves
create function pg_temp.not_activity() returns text language sql as $f$
  select string_agg(format('%s/%s/%s→%s', e, t, f, o), ', ') from (values
    ('quote', 'system', null, null), ('escalate', 'system', null, null), ('transition', 'system', 'received', 'processing'),
    ('transition', 'system', 'awaiting_review', 'sending'), ('transition', 'system', 'escalated', 'received'), ('usage', 'system', null, null),
    ('rate_import_created', 'system', null, null)) x(e, t, f, o)
   where public.activity_kind(e, t, f, o) is not null
$f$;
select pg_temp.fail('these rows are activity: ' || pg_temp.not_activity()) where pg_temp.not_activity() is not null;
select pg_temp.fail('owner feed: ' || pg_temp.feed_shape(v)) from aa_seen where k = 'feed_owner' and pg_temp.feed_shape(v) is not null;
select pg_temp.fail('reviewer feed: ' || pg_temp.feed_shape(v)) from aa_seen where k = 'feed_reviewer' and pg_temp.feed_shape(v) is not null;
-- the timeline, newest first: every activity row of the day, the usage row and the intermediate move left out
select pg_temp.check((select string_agg(i ->> 'kind', ',' order by o) from jsonb_array_elements(v -> 'items') with ordinality x(i, o))
  = 'escalated,escalated,member_restored,member_removed,invitation_accepted,invitation_revoked,invitation_resent,member_invited,role_changed,settings_updated,'
    'rate_import_rejected,rate_import_activated,unarchived,archived,run_error,rerun,escalated,sent,approved,send_returned,approved,drafted'
  and v -> 'next' = 'null' and v ->> 'tz' = 'Europe/Amsterdam',
  format('the owner''s timeline: %s', (select string_agg(i ->> 'kind', ',' order by o) from jsonb_array_elements(v -> 'items') with ordinality x(i, o))))
  from aa_seen where k = 'feed_owner';
-- every kind is reachable (the fixture shows all of activity_kinds())
select pg_temp.check((select array_agg(distinct i ->> 'kind' order by i ->> 'kind') from jsonb_array_elements(v -> 'items') i)
                     = (select array_agg(k order by k) from unnest(public.activity_kinds()) k),
                     format('kinds reachable %s vs activity_kinds() %s', (select array_agg(distinct i ->> 'kind') from jsonb_array_elements(v -> 'items') i), public.activity_kinds()))
  from aa_seen where k = 'feed_owner';
-- details
create function pg_temp.item(v jsonb, p_kind text, p_n int default 0) returns jsonb language sql as $f$
  select i from jsonb_array_elements(v -> 'items') with ordinality x(i, o) where i ->> 'kind' = p_kind order by o offset p_n limit 1
$f$;
select pg_temp.check(
  pg_temp.item(v, 'approved') = jsonb_build_object('seq', (pg_temp.item(v, 'approved') ->> 'seq')::bigint, 'at', pg_temp.t(5), 'kind', 'approved',
    'actor', jsonb_build_object('type', 'user', 'id', '1e450000-0000-4000-8000-0000000000c1', 'email', 'al-owner@test.local'),
    'request', jsonb_build_object('id', '0c450000-0000-4000-8000-0000000000f1', 'subject', 'F1 reefer to Santos', 'archived', false), 'detail', '{}'::jsonb)
  and pg_temp.item(v, 'drafted') -> 'actor' = '{"type": "system", "id": null, "email": null}'
  and pg_temp.item(v, 'rerun') -> 'detail' = '{"from": "escalated"}'
  and pg_temp.item(v, 'escalated', 0) -> 'detail' = '{"reason": "missing_required_field"}'
  and pg_temp.item(v, 'escalated', 1) -> 'detail' = '{"reason": null}'
  and pg_temp.item(v, 'escalated', 2) -> 'detail' = '{"reason": "out_of_scope_cargo"}'
  and pg_temp.item(v, 'rate_import_activated') -> 'detail' = '{"import_id": "a1450000-0000-4000-8000-0000000000c1", "mapping_id": "al/fcl", "snapshots": 2}'
  and pg_temp.item(v, 'rate_import_rejected') -> 'detail' = '{"import_id": "a1450000-0000-4000-8000-0000000000c1", "mapping_id": "al/fcl", "reason": "Wrong quarter"}'
  and pg_temp.item(v, 'settings_updated') -> 'detail' = '{"version_from": 3, "version_to": 4, "changed": ["time_zone"]}'
  and pg_temp.item(v, 'role_changed') -> 'detail' = '{"member": {"id": "1e450000-0000-4000-8000-0000000000c2", "email": "al-reviewer@test.local"}, "from": "viewer", "to": "reviewer"}'
  and pg_temp.item(v, 'member_removed') -> 'detail' = '{"member": {"id": "1e450000-0000-4000-8000-0000000000c3", "email": "al-viewer@test.local"}}'
  and pg_temp.item(v, 'member_invited') -> 'detail' = '{"invitation_id": "5e450000-0000-4000-8000-0000000000f1", "role": "viewer", "email": "new.colleague@new.example"}'
  and pg_temp.item(v, 'invitation_resent') -> 'detail' ->> 'email' = 'new.colleague@new.example'
  and pg_temp.item(v, 'rate_import_activated') -> 'request' = 'null',
  format('owner details: %s', v -> 'items')) from aa_seen where k = 'feed_owner';
-- the invitee's address: owners only
select pg_temp.check(pg_temp.item(v, 'member_invited') -> 'detail' = '{"invitation_id": "5e450000-0000-4000-8000-0000000000f1", "role": "viewer", "email": null}'
                     and pg_temp.item(v, 'invitation_accepted') -> 'detail' ->> 'email' is null
                     and jsonb_array_length(v -> 'items') = 22,
                     format('reviewer details: %s', pg_temp.item(v, 'member_invited'))) from aa_seen where k = 'feed_reviewer';

-- ── 5. paging, filters, refusals ──
-- pages of 3 walk the day's 22 rows exactly once (the archived / unarchived tie at t(10) is split by seq)
do $$
declare v jsonb; at text; seq bigint; all_seq bigint[] := '{}'; n int := 0;
begin
  loop
    v := pg_temp.feed('1e450000-0000-4000-8000-0000000000c2', null, null, 3, at, seq);
    all_seq := all_seq || array(select (i ->> 'seq')::bigint from jsonb_array_elements(v -> 'items') with ordinality x(i, o) order by o);
    n := n + 1;
    exit when v -> 'next' = 'null' or n > 20;
    at := v -> 'next' ->> 'at';
    seq := (v -> 'next' ->> 'seq')::bigint;
  end loop;
  if all_seq <> array(select (i ->> 'seq')::bigint from aa_seen, jsonb_array_elements(aa_seen.v -> 'items') with ordinality x(i, o) where aa_seen.k = 'feed_reviewer' order by o)
     or n <> 8 then
    perform pg_temp.fail(format('paging by 3 walked %s pages: %s', n, all_seq));
  end if;
end $$;
select pg_temp.check((select string_agg(i ->> 'kind', ',') from jsonb_array_elements(pg_temp.feed('1e450000-0000-4000-8000-0000000000c3', '{approved}', null, 100) -> 'items') i) = 'approved,approved',
                     'the kind filter');
select pg_temp.check((select string_agg(i ->> 'kind', ',') from jsonb_array_elements(pg_temp.feed('1e450000-0000-4000-8000-0000000000c3', '{approved,sent}', null, 100) -> 'items') i) = 'sent,approved,approved',
                     'two kinds');
select pg_temp.check((select string_agg(i ->> 'kind', ',') from jsonb_array_elements(pg_temp.feed('1e450000-0000-4000-8000-0000000000c3', null, '1e450000-0000-4000-8000-0000000000c2', 100) -> 'items') i)
                     = 'rate_import_rejected,rate_import_activated,unarchived,archived,rerun,approved', 'the person filter');
select pg_temp.check((select bool_and(i -> 'actor' ->> 'type' = 'system') and count(*) = 8 from jsonb_array_elements(pg_temp.feed('1e450000-0000-4000-8000-0000000000c3', null, 'system', 100) -> 'items') i),
                     'the system filter');
-- the company's days: 29 November 23:30 local is 22:30 UTC; 30 November starts at 23:00 UTC
insert into public.audit_log (tenant_id, request_id, event, actor_type, detail, created_at) values
  ('0e450000-0000-4000-8000-0000000000c1', '0c450000-0000-4000-8000-0000000000f1', 'archived', 'system', null, '2026-11-29T22:30:00Z'),
  ('0e450000-0000-4000-8000-0000000000c1', '0c450000-0000-4000-8000-0000000000f1', 'unarchived', 'system', null, '2026-11-29T23:30:00Z');
select pg_temp.check(
  (select count(*) from jsonb_array_elements(pg_temp.as_user('1e450000-0000-4000-8000-0000000000c3',
     'select public.activity_feed(''{archived,unarchived}'', null, ''2026-11-29'', ''2026-11-29'', null, null, 100)') -> 'items') i where i ->> 'at' like '2026-11-29T22:30%') = 1
  and (select count(*) from jsonb_array_elements(pg_temp.as_user('1e450000-0000-4000-8000-0000000000c3',
     'select public.activity_feed(''{archived,unarchived}'', null, ''2026-11-30'', ''2026-11-30'', null, null, 100)') -> 'items') i) = 1,
  'the date filter does not follow the company''s days');
-- B sees its own row only
select pg_temp.check((select string_agg(i ->> 'kind', ',') from jsonb_array_elements(pg_temp.feed('1e450000-0000-4000-8000-0000000000d1', null, null, 100) -> 'items') i) = 'approved',
                     'another company''s feed');
select pg_temp.fail(m) from (values
  (pg_temp.refused_as(null, 'select public.activity_feed(null, null, null, null, null, null, 50)', 'QA401')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000e1', 'select public.activity_feed(null, null, null, null, null, null, 50)', 'QA403')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000c1', 'select public.activity_feed(null, null, null, null, null, null, 0)', '22023')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000c1', 'select public.activity_feed(null, null, null, null, null, null, 101)', '22023')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000c1', 'select public.activity_feed(null, null, null, null, null, null, null)', '22023')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000c1', 'select public.activity_feed(''{quote}'', null, null, null, null, null, 50)', '22023')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000c1', 'select public.activity_feed(''{}'', null, null, null, null, null, 50)', '22023')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000c1', 'select public.activity_feed(null, ''everyone'', null, null, null, null, 50)', '22023')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000c1', 'select public.activity_feed(null, null, null, null, now(), null, 50)', '22023')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000c1', 'select public.activity_feed(null, null, null, null, null, 5, 50)', '22023')),
  (pg_temp.refused_as('1e450000-0000-4000-8000-0000000000c1', 'select public.activity_feed(null, null, ''2026-11-30'', ''2026-11-29'', null, null, 50)', '22023'))
) t(m) where m is not null;
select pg_temp.check(not has_function_privilege('anon', 'public.activity_feed(text[], text, date, date, timestamptz, bigint, int)', 'EXECUTE')
                     and exists (select 1 from pg_proc p where p.oid = 'public.activity_feed(text[], text, date, date, timestamptz, bigint, int)'::regprocedure
                                  and p.prosecdef and p.provolatile = 's' and p.proconfig @> array['search_path=public']),
                     'activity_feed is anon-callable, or not SECURITY DEFINER / STABLE / pinned');
select pg_temp.check(exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'audit_log'),
                     'audit_log is not in the Realtime publication');
-- Realtime isolation: the dashboard's live updates are postgres_changes INSERTs on audit_log, which Realtime delivers to a
-- subscriber only when the subscriber's own RLS lets them select the row. So audit_log keeps RLS on with its one policy
-- scoped to the caller's company — proven by direct reads as a member of each company (and the structure behind them).
create function pg_temp.audit_rls() returns text language plpgsql as $f$
begin
  if (pg_temp.as_user('1e450000-0000-4000-8000-0000000000c3', 'select to_jsonb((select count(*) from public.audit_log where tenant_id <> ''0e450000-0000-4000-8000-0000000000c1''))'))::int <> 0 then
    return 'a member of company A reads another company''s audit rows (Realtime would deliver them)';
  end if;
  if (pg_temp.as_user('1e450000-0000-4000-8000-0000000000d1', 'select to_jsonb((select count(*) from public.audit_log where tenant_id = ''0e450000-0000-4000-8000-0000000000c1''))'))::int <> 0 then
    return 'company B''s owner reads company A''s audit rows';
  end if;
  if (pg_temp.as_user('1e450000-0000-4000-8000-0000000000c3', 'select to_jsonb((select count(*) from public.audit_log where tenant_id = ''0e450000-0000-4000-8000-0000000000c1''))'))::int = 0 then
    return 'a member reads none of their own company''s audit rows';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.audit_log'::regclass) then
    return 'audit_log has RLS off';
  end if;
  if (select array_agg(pg_get_expr(polqual, polrelid) order by polname) from pg_policy
       where polrelid = 'public.audit_log'::regclass and polcmd in ('r', '*') and polpermissive) is distinct from array['(tenant_id = auth_tenant_id())'] then
    return 'audit_log''s read policies are not exactly one: tenant_id = auth_tenant_id()';
  end if;
  return null;
end $f$;
-- (a structural change, then the check: used by the two mutation runs in §6)
create function pg_temp.audit_rls_after(p_ddl text) returns text language plpgsql as $f$
begin
  execute p_ddl;
  return pg_temp.audit_rls();
end $f$;
select pg_temp.fail(m) from (select pg_temp.audit_rls() as m) t where m is not null;

-- ── 6. every guard has teeth ──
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
-- A mutation run records its check's OUTCOME ('ret:' and what it returned, or 'err:' with the SQLSTATE, hint and message it
-- raised); everything it did is rolled back. It is caught only when the outcome is the one expected for THAT guard's
-- removal — an unrelated error (a setup that raised, a broken check) is reported as not caught, never counted.
create function pg_temp.outcome(p_check text) returns text language plpgsql as $f$
declare v text; r text; h text;
begin
  begin
    execute p_check into v;
    r := 'ret:' || coalesce(v, '<null>');
    raise exception 'undo' using errcode = 'QAUND';
  exception
    when sqlstate 'QAUND' then null;
    when others then
      get stacked diagnostics h = pg_exception_hint;
      r := 'err:' || sqlstate || ':' || coalesce(h, '') || ' ' || sqlerrm;
  end;
  return r;
end $f$;
-- the alerts
select pg_temp.mutate('public.dashboard_alerts()', 'if v_uid is null then', 'if false then');
insert into mut_runs select 'alerts session', 'ret:%raised QA403 %(expected QA401)', pg_temp.outcome($q$select pg_temp.refused_as(null, 'select public.dashboard_alerts()', 'QA401')$q$);
select pg_temp.restore('public.dashboard_alerts()');
select pg_temp.mutate('public.dashboard_alerts()', 'if v_tenant is null or v_role is null then', 'if false then');
insert into mut_runs select 'alerts role', 'ret:%was not refused (expected QA403)', pg_temp.outcome($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000e1', 'select public.dashboard_alerts()', 'QA403')$q$);
select pg_temp.restore('public.dashboard_alerts()');
select pg_temp.mutate('public.dashboard_alerts_at(uuid, timestamptz)', 'where s.tenant_id = p_tenant and s.status = ''active'' and s.valid_to <= v_today + v_days
           order by', 'where s.status = ''active'' and s.valid_to <= v_today + v_days
           order by');
select pg_temp.mutate('public.dashboard_alerts_at(uuid, timestamptz)', 'where s.tenant_id = p_tenant and s.status = ''active'' and s.valid_to <= v_today + v_days;', 'where s.status = ''active'' and s.valid_to <= v_today + v_days;');
insert into mut_runs select 'snapshots company', 'ret:snapshot alerts: %', pg_temp.outcome($q$select pg_temp.alerts_a(public.dashboard_alerts_at('0e450000-0000-4000-8000-0000000000c1', pg_temp.n()))$q$);
select pg_temp.restore('public.dashboard_alerts_at(uuid, timestamptz)');
select pg_temp.mutate('public.dashboard_alerts_at(uuid, timestamptz)', 'and s.status = ''active'' and s.valid_to <= v_today + v_days
           order by', 'and s.valid_to <= v_today + v_days
           order by');
select pg_temp.mutate('public.dashboard_alerts_at(uuid, timestamptz)', 'and s.status = ''active'' and s.valid_to <= v_today + v_days;', 'and s.valid_to <= v_today + v_days;');
insert into mut_runs select 'snapshots active', 'ret:snapshot alerts: %', pg_temp.outcome($q$select pg_temp.alerts_a(public.dashboard_alerts_at('0e450000-0000-4000-8000-0000000000c1', pg_temp.n()))$q$);
select pg_temp.restore('public.dashboard_alerts_at(uuid, timestamptz)');
select pg_temp.mutate('public.dashboard_alerts_at(uuid, timestamptz)', '(p_now at time zone v_tz)::date', '(p_now at time zone ''UTC'')::date');
insert into mut_runs select 'alerts time zone', 'ret:alerts: tz %', pg_temp.outcome($q$select pg_temp.alerts_a(public.dashboard_alerts_at('0e450000-0000-4000-8000-0000000000c1', pg_temp.n()))$q$);
select pg_temp.restore('public.dashboard_alerts_at(uuid, timestamptz)');
select pg_temp.mutate('public.dashboard_alerts_at(uuid, timestamptz)', 'and q.status = ''escalated'' and q.archived_at is null', 'and q.status = ''escalated''');
insert into mut_runs select 'escalations archived', 'ret:escalation alerts: %', pg_temp.outcome($q$select pg_temp.alerts_a(public.dashboard_alerts_at('0e450000-0000-4000-8000-0000000000c1', pg_temp.n()))$q$);
select pg_temp.restore('public.dashboard_alerts_at(uuid, timestamptz)');
select pg_temp.mutate('public.dashboard_alerts_at(uuid, timestamptz)', 'coalesce((select max(a.created_at)', 'coalesce((select min(a.created_at)');
insert into mut_runs select 'escalations latest', 'ret:escalation alerts: %', pg_temp.outcome($q$select pg_temp.alerts_a(public.dashboard_alerts_at('0e450000-0000-4000-8000-0000000000c1', pg_temp.n()))$q$);
select pg_temp.restore('public.dashboard_alerts_at(uuid, timestamptz)');
select pg_temp.mutate('public.dashboard_alerts_at(uuid, timestamptz)', 'where q.tenant_id = p_tenant and q.status', 'where q.status');
insert into mut_runs select 'escalations company', 'ret:escalation alerts: %', pg_temp.outcome($q$select pg_temp.alerts_a(public.dashboard_alerts_at('0e450000-0000-4000-8000-0000000000c1', pg_temp.n()))$q$);
select pg_temp.restore('public.dashboard_alerts_at(uuid, timestamptz)');
select pg_temp.mutate('public.dashboard_alerts_at(uuid, timestamptz)', 'make_interval(hours => v_hours)', 'make_interval(hours => 2)');
insert into mut_runs select 'escalations threshold', 'ret:escalation alerts: %', pg_temp.outcome($q$select pg_temp.alerts_a(public.dashboard_alerts_at('0e450000-0000-4000-8000-0000000000c1', pg_temp.n()))$q$);
select pg_temp.restore('public.dashboard_alerts_at(uuid, timestamptz)');
select pg_temp.mutate('public.company_settings_problems(jsonb)', 'and (p ->> ''alert_snapshot_days'')::int between 1 and 90', 'and true');
insert into mut_runs select 'snapshot days range', 'ret:accepted', pg_temp.outcome($q$select case when cardinality(public.company_settings_problems(jsonb_set(public.company_settings_doc(s), '{alert_snapshot_days}', '91'))) = 0 then 'accepted' end
  from public.company_settings s where s.tenant_id = '0e450000-0000-4000-8000-0000000000c1'$q$);
select pg_temp.restore('public.company_settings_problems(jsonb)');
-- the activity
select pg_temp.mutate('public.activity_feed(text[], text, date, date, timestamptz, bigint, integer)', 'if v_uid is null then', 'if false then');
insert into mut_runs select 'feed session', 'ret:%raised QA403 %(expected QA401)', pg_temp.outcome($q$select pg_temp.refused_as(null, 'select public.activity_feed(null, null, null, null, null, null, 50)', 'QA401')$q$);
select pg_temp.restore('public.activity_feed(text[], text, date, date, timestamptz, bigint, integer)');
select pg_temp.mutate('public.activity_feed(text[], text, date, date, timestamptz, bigint, integer)', 'if v_tenant is null or v_role is null then', 'if false then');
insert into mut_runs select 'feed role', 'ret:%was not refused (expected QA403)', pg_temp.outcome($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000e1', 'select public.activity_feed(null, null, null, null, null, null, 50)', 'QA403')$q$);
select pg_temp.restore('public.activity_feed(text[], text, date, date, timestamptz, bigint, integer)');
select pg_temp.mutate('public.activity_feed(text[], text, date, date, timestamptz, bigint, integer)', 'if p_limit is null or p_limit not between 1 and 100 then', 'if false then');
insert into mut_runs select 'feed limit', 'ret:%was not refused (expected 22023)', pg_temp.outcome($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000c1', 'select public.activity_feed(null, null, null, null, null, null, 101)', '22023')$q$);
select pg_temp.restore('public.activity_feed(text[], text, date, date, timestamptz, bigint, integer)');
select pg_temp.mutate('public.activity_feed(text[], text, date, date, timestamptz, bigint, integer)', 'not p_kinds <@ public.activity_kinds()', 'false');
insert into mut_runs select 'feed kinds', 'ret:%was not refused (expected 22023)', pg_temp.outcome($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000c1', 'select public.activity_feed(''{quote}'', null, null, null, null, null, 50)', '22023')$q$);
select pg_temp.restore('public.activity_feed(text[], text, date, date, timestamptz, bigint, integer)');
select pg_temp.mutate('public.activity_feed(text[], text, date, date, timestamptz, bigint, integer)', 'if (p_before_at is null) <> (p_before_seq is null) then', 'if false then');
insert into mut_runs select 'feed cursor', 'ret:%was not refused (expected 22023)', pg_temp.outcome($q$select pg_temp.refused_as('1e450000-0000-4000-8000-0000000000c1', 'select public.activity_feed(null, null, null, null, now(), null, 50)', '22023')$q$);
select pg_temp.restore('public.activity_feed(text[], text, date, date, timestamptz, bigint, integer)');
select pg_temp.mutate('public.activity_feed(text[], text, date, date, timestamptz, bigint, integer)', 'from public.audit_log a where a.tenant_id = $1 and', 'from public.audit_log a where');
insert into mut_runs select 'feed company', 'ret:another company''s activity leaks into the feed', pg_temp.outcome($q$select pg_temp.feed_shape(pg_temp.feed('1e450000-0000-4000-8000-0000000000c1', null, null, 100))$q$);
select pg_temp.restore('public.activity_feed(text[], text, date, date, timestamptz, bigint, integer)');
select pg_temp.mutate('public.activity_feed(text[], text, date, date, timestamptz, bigint, integer)', 'p_from::timestamp at time zone v_tz', 'p_from::timestamp at time zone ''UTC''');
select pg_temp.mutate('public.activity_feed(text[], text, date, date, timestamptz, bigint, integer)', '(p_to + 1)::timestamp at time zone v_tz', '(p_to + 1)::timestamp at time zone ''UTC''');
insert into mut_runs select 'feed time zone', 'ret:wrong day', pg_temp.outcome($q$select case when (select count(*) from jsonb_array_elements(pg_temp.as_user('1e450000-0000-4000-8000-0000000000c3',
     'select public.activity_feed(''{archived,unarchived}'', null, ''2026-11-30'', ''2026-11-30'', null, null, 100)') -> 'items')) <> 1 then 'wrong day' end$q$);
select pg_temp.restore('public.activity_feed(text[], text, date, date, timestamptz, bigint, integer)');
select pg_temp.mutate('public.activity_kind(text, text, text, text)', 'when p_event = ''profile_role_changed'' then ''role_changed''', 'when p_event = ''profile_role_changed'' then ''role_changed'' else p_event');
insert into mut_runs select 'usage rows are not activity', 'ret:%usage/system/%', pg_temp.outcome($q$select pg_temp.not_activity()$q$);
select pg_temp.restore('public.activity_kind(text, text, text, text)');
select pg_temp.mutate('public.activity_detail(uuid, text, jsonb, boolean)', 'when p_kind = ''rerun'' then', 'when p_kind = ''rate_import_activated'' then d when p_kind = ''rerun'' then');
insert into mut_runs select 'detail allowlist', 'ret:rate_import_activated detail carries %', pg_temp.outcome($q$select pg_temp.feed_shape(pg_temp.feed('1e450000-0000-4000-8000-0000000000c1', null, null, 100))$q$);
select pg_temp.restore('public.activity_detail(uuid, text, jsonb, boolean)');
select pg_temp.mutate('public.activity_detail(uuid, text, jsonb, boolean)', '''email'', case when p_owner and', '''email'', case when true and');
insert into mut_runs select 'invitee address owners only', 'ret:shown', pg_temp.outcome($q$select case when pg_temp.item(pg_temp.feed('1e450000-0000-4000-8000-0000000000c2', null, null, 100), 'member_invited') -> 'detail' ->> 'email' is not null then 'shown' end$q$);
select pg_temp.restore('public.activity_detail(uuid, text, jsonb, boolean)');
select pg_temp.mutate('public.activity_detail(uuid, text, jsonb, boolean)', 'and i.tenant_id = p_tenant) end', ') end');
insert into mut_runs select 'invitee address company', 'ret:leaked', pg_temp.outcome($q$select case when pg_temp.as_user('1e450000-0000-4000-8000-0000000000c1',
  'select public.activity_feed(''{member_invited}'', null, ''2026-11-28'', ''2026-11-28'', null, null, 10)')::text like '%b-secret%' then 'leaked' end$q$);
select pg_temp.restore('public.activity_detail(uuid, text, jsonb, boolean)');
select pg_temp.mutate('public.activity_detail(uuid, text, jsonb, boolean)', 'where k = any (c_keys)', 'where true');
insert into mut_runs select 'settings names', 'ret:the feed leaks %', pg_temp.outcome($q$select pg_temp.feed_shape(pg_temp.feed('1e450000-0000-4000-8000-0000000000c1', null, null, 100))$q$);
select pg_temp.restore('public.activity_detail(uuid, text, jsonb, boolean)');
-- audit_log's row security (Realtime isolation): the policy opened, or RLS switched off, must be seen by the direct reads
-- (each DDL runs inside caught's subtransaction and is rolled back with it)
insert into mut_runs select 'audit_log policy', 'ret:a member of company A reads another company''s audit rows%', pg_temp.outcome($q$select pg_temp.audit_rls_after('alter policy audit_log_by_tenant on public.audit_log using (true)')$q$);
insert into mut_runs select 'audit_log rls', 'ret:a member of company A reads another company''s audit rows%', pg_temp.outcome($q$select pg_temp.audit_rls_after('alter table public.audit_log disable row level security')$q$);
select pg_temp.check(pg_temp.audit_rls() is null, 'audit_log''s row security was not restored after its mutation runs');

do $$
begin
  insert into aa_failures select format('mutation "%s" not caught: expected %s, got %s', guard, expect, left(coalesce(outcome, '-'), 240))
    from mut_runs where outcome is null or outcome not like expect;
  if (select count(*) from mut_runs) <> 24 then
    insert into aa_failures values (format('expected 24 mutation runs, got %s', (select count(*) from mut_runs)));
  end if;
  if exists (select 1 from mut_orig) then
    insert into aa_failures values ('a mutated function was not restored');
  end if;
end $$;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from aa_failures;
  if v_fail is not null then
    raise exception E'DASH ALERTS ACTIVITY FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'PASS: alerts in the company''s days and hours, versioned settings; the activity timeline allowlisted, keyset-paged and filtered, for the caller''s company only; every guard is load-bearing' as result;
