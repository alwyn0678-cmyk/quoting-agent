-- Table-privilege lint (P1a close-out C2, migration 0024): every relation in `public` (excluding
-- extension members) must match an explicit privilege matrix for anon / authenticated / service_role,
-- like hardening_function_privileges.sql does for EXECUTE. Supabase's default privileges grant
-- INSERT/UPDATE/DELETE on every NEW public table to the browser role unless revoked, so a table
-- missing from the matrix fails this test — every new table needs an explicit decision here.
-- Also proves: row-level security is enabled on every public table (FORCE only where declared);
-- public sequences match their own matrix; a table created by postgres (the migration role) gives
-- authenticated no write privileges by default and a new sequence gives the browser roles nothing;
-- and service_role cannot rewrite evidence (no DELETE on quote_internals; no UPDATE/DELETE/TRUNCATE
-- on audit_log). Failures are collected and raised together. Rolls back.
begin;

create temp table expected_tbl (tbl text primary key, anon text, authn text, svc text) on commit drop;
-- Privilege letters (aclitem codes, in this order): r=SELECT a=INSERT w=UPDATE d=DELETE D=TRUNCATE.
-- REFERENCES / TRIGGER / MAINTAIN are DDL-level privileges unreachable through the data API; not linted.
insert into expected_tbl values
  -- browser reads its own tenant's rows (RLS); every write goes through a SECURITY DEFINER RPC.
  ('tenants',          '', 'r', 'rawdD'),
  ('profiles',         '', 'r', 'rawdD'),
  ('rate_cards',       '', 'r', 'rawdD'),
  ('rate_card_lines',  '', 'r', 'rawdD'),
  ('quote_requests',   '', 'r', 'raw'),     -- status/recipient/delete guarded by triggers (0015, 0024, 0027)
  ('quotes',           '', 'r', 'raw'),     -- frozen once sending/sent by trigger (0025); no delete (0027)
  ('drafts',           '', 'r', 'raw'),     -- frozen once sending/sent by trigger (0024, 0033); no delete (0027)
  -- evidence: written only by SECURITY DEFINER paths (0024, 0027); the browser reads its usage rows.
  ('audit_log',        '', 'r', 'r'),
  -- worker-only tables (0015 §1); quote_internals is cost-confidential and append-only (0021/0022/0024).
  ('poll_state',       '', '',  'rawdD'),
  ('knowledge_chunks', '', '',  'rawdD'),
  ('quote_internals',  '', '',  'ra'),      -- no insert for a sending/sent request, by trigger (0033); the browser
                                            -- reads provenance only, through request_provenance (0041), never the table
  -- rate ingestion (0036): every write goes through create_rate_import (service_role) / activate_rate_import /
  -- reject_rate_import (reviewer), and the freeze triggers refuse non-owner writes whatever grants exist later.
  -- 0038's provenance columns and 0039's diff_base / canonical_hash are read and frozen with the rest of the row.
  -- 0042: the browser no longer reads these tables (their jsonb holds buy amounts) — only through the amount-free
  -- read RPCs rate_import_list / rate_import_report / rate_snapshot_list (dash_rate_reads.sql); the worker and
  -- the CLI (service_role) keep their reads.
  ('rate_mappings',    '', '', 'r'),
  ('rate_imports',     '', '', 'r'),
  ('tariff_snapshots', '', '', 'r'),
  -- 0042: each import's stored list summary (counts, validity span — no amount), written by a trigger when the import is
  -- inserted and read only by rate_import_list (SECURITY DEFINER): no API role reads or writes it.
  ('rate_import_summaries', '', '', ''),
  -- 0044: each request's search and grouping row (its sender's address and key, folded text, lane, mode), written by the
  -- trigger request_search_sync (as its owner) and read only by customer_list / customer_detail / dashboard_search
  -- (SECURITY DEFINER): no API role reads or writes it.
  ('request_search',        '', '', ''),
  -- company settings (0040): every tenant role reads its settings and the worker reads them to price; only
  -- update_company_settings (an owner) writes them. The history is read by owners and reviewers (RLS) and
  -- written only by the settings trigger; its own trigger refuses update/delete/truncate for every role.
  ('company_settings',         '', 'r', 'r'),
  ('company_settings_history', '', 'r', ''),
  -- 0045: invitations — at most one open per (company, address) — written by begin_invitation_as / resend_invitation_as /
  -- invitation_sent_as / revoke_invitation and the auth.users trigger (as their owner) and read only by team_overview
  -- (SECURITY DEFINER): no API role reads or writes it; the service role neither (invite-member goes through the _as RPCs).
  ('member_invitations',       '', '', '');

create temp table priv_failures (msg text) on commit drop;
grant insert, select on priv_failures to service_role;

create function pg_temp.privs(p_role text, p_rel oid) returns text language sql stable as $$
  select concat(
    case when has_any_column_privilege(p_role, p_rel, 'SELECT') then 'r' end,
    case when has_any_column_privilege(p_role, p_rel, 'INSERT') then 'a' end,
    case when has_any_column_privilege(p_role, p_rel, 'UPDATE') then 'w' end,
    case when has_table_privilege(p_role, p_rel, 'DELETE')      then 'd' end,
    case when has_table_privilege(p_role, p_rel, 'TRUNCATE')    then 'D' end)
$$;

-- ── 1. the matrix ──
do $$
declare r record; e record;
begin
  for r in
    select c.oid, c.relname, pg_get_userbyid(c.relowner) as owner
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
       and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
  loop
    -- a relation created by another role would inherit that role's default privileges
    if r.owner <> 'postgres' then
      insert into priv_failures values (format('%s: owned by %s (expected postgres)', r.relname, r.owner));
    end if;
    select * into e from expected_tbl where tbl = r.relname;
    if not found then
      insert into priv_failures values (format('%s: not in the table-privilege matrix', r.relname));
      continue;
    end if;
    if pg_temp.privs('anon', r.oid) <> e.anon
       or pg_temp.privs('authenticated', r.oid) <> e.authn
       or pg_temp.privs('service_role', r.oid) <> e.svc then
      insert into priv_failures values (format('%s: anon=%L authenticated=%L service_role=%L (expected %L/%L/%L)',
        r.relname, pg_temp.privs('anon', r.oid), pg_temp.privs('authenticated', r.oid),
        pg_temp.privs('service_role', r.oid), e.anon, e.authn, e.svc));
    end if;
  end loop;
end $$;

-- ── 1b. row-level security is ENABLED on every public table; FORCE only where declared ──
-- (review R2 #7) A table with RLS disabled is fully readable by any role with SELECT, whatever its
-- policies say. The repo forces RLS on no table (owner-run code paths bypass it by design), so the
-- forced list is empty; a table that starts forcing it must be declared here.
do $$
declare r record; v_forced text[] := '{}';
begin
  for r in
    select c.relname, c.relrowsecurity, c.relforcerowsecurity
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p')
       and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
  loop
    if not r.relrowsecurity then
      insert into priv_failures values (format('%s: row-level security is DISABLED', r.relname));
    end if;
    if r.relforcerowsecurity is distinct from (r.relname = any (v_forced)) then
      insert into priv_failures values (format('%s: FORCE ROW LEVEL SECURITY = %s (expected %s)',
        r.relname, r.relforcerowsecurity, r.relname = any (v_forced)));
    end if;
  end loop;
end $$;

-- ── 1c. sequences: an explicit matrix too (r=SELECT w=UPDATE U=USAGE); the browser roles get none ──
create temp table expected_seq (seq text primary key, anon text, authn text, svc text) on commit drop;
insert into expected_seq values
  -- 0040 adds none: company_settings_history is keyed by (tenant_id, version), not a sequence
  ('audit_log_seq_seq', '', '', 'rwU');   -- audit_log.seq identity (0024); written by definer paths only

create function pg_temp.seq_privs(p_role text, p_seq oid) returns text language sql stable as $$
  select concat(
    case when has_sequence_privilege(p_role, p_seq, 'SELECT') then 'r' end,
    case when has_sequence_privilege(p_role, p_seq, 'UPDATE') then 'w' end,
    case when has_sequence_privilege(p_role, p_seq, 'USAGE')  then 'U' end)
$$;

do $$
declare r record; e record;
begin
  for r in
    select c.oid, c.relname
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'S'
       and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
  loop
    select * into e from expected_seq where seq = r.relname;
    if not found then
      insert into priv_failures values (format('sequence %s: not in the sequence-privilege matrix', r.relname));
      continue;
    end if;
    if pg_temp.seq_privs('anon', r.oid) <> e.anon or pg_temp.seq_privs('authenticated', r.oid) <> e.authn
       or pg_temp.seq_privs('service_role', r.oid) <> e.svc then
      insert into priv_failures values (format('sequence %s: anon=%L authenticated=%L service_role=%L (expected %L/%L/%L)',
        r.relname, pg_temp.seq_privs('anon', r.oid), pg_temp.seq_privs('authenticated', r.oid),
        pg_temp.seq_privs('service_role', r.oid), e.anon, e.authn, e.svc));
    end if;
  end loop;
end $$;

-- ── 2. defaults: a NEW table created by postgres gives the browser roles no write privileges ──
create table public.zz_default_grant_probe (id int);
do $$
declare v_authn text := pg_temp.privs('authenticated', 'public.zz_default_grant_probe'::regclass);
        v_anon  text := pg_temp.privs('anon', 'public.zz_default_grant_probe'::regclass);
begin
  if v_authn ~ '[awdD]' then
    insert into priv_failures values (format('default privileges: a new postgres-owned table gives authenticated %L (expected no INSERT/UPDATE/DELETE/TRUNCATE)', v_authn));
  end if;
  if v_anon <> '' then
    insert into priv_failures values (format('default privileges: a new postgres-owned table gives anon %L (expected nothing)', v_anon));
  end if;
end $$;
drop table public.zz_default_grant_probe;

-- ... and a NEW sequence gives them nothing
create sequence public.zz_default_seq_probe;
do $$
begin
  if pg_temp.seq_privs('authenticated', 'public.zz_default_seq_probe'::regclass) <> ''
     or pg_temp.seq_privs('anon', 'public.zz_default_seq_probe'::regclass) <> '' then
    insert into priv_failures values (format('default privileges: a new postgres-owned sequence gives anon %L / authenticated %L (expected nothing)',
      pg_temp.seq_privs('anon', 'public.zz_default_seq_probe'::regclass), pg_temp.seq_privs('authenticated', 'public.zz_default_seq_probe'::regclass)));
  end if;
end $$;
drop sequence public.zz_default_seq_probe;

-- ── 3. evidence cannot be rewritten by the worker role ──
insert into public.tenants (id, name) values ('0e240000-0000-4000-8000-0000000000c1','Evidence Tenant');
insert into public.quote_requests (id, tenant_id, source, status) values
  ('0e240000-0000-4000-8000-0000000000c1','0e240000-0000-4000-8000-0000000000c1','sample','received');
insert into public.quote_internals (request_id, tenant_id, pricing_result) values
  ('0e240000-0000-4000-8000-0000000000c1','0e240000-0000-4000-8000-0000000000c1','{"candidates":[]}'::jsonb);
insert into public.audit_log (tenant_id, request_id, event) values
  ('0e240000-0000-4000-8000-0000000000c1','0e240000-0000-4000-8000-0000000000c1','quote');

set local role service_role;
do $$
begin
  begin
    delete from public.quote_internals where request_id = '0e240000-0000-4000-8000-0000000000c1';
    insert into priv_failures values ('service_role DELETEd a quote_internals pricing receipt');
  exception when insufficient_privilege then null;
  end;
  begin
    update public.audit_log set event = 'rewritten' where tenant_id = '0e240000-0000-4000-8000-0000000000c1';
    insert into priv_failures values ('service_role UPDATEd an audit_log row');
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.audit_log where tenant_id = '0e240000-0000-4000-8000-0000000000c1';
    insert into priv_failures values ('service_role DELETEd an audit_log row');
  exception when insufficient_privilege then null;
  end;
  begin
    truncate public.audit_log;
    insert into priv_failures values ('service_role TRUNCATEd audit_log');
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

do $$
declare v_fail text;
begin
  select string_agg('  ' || msg, E'\n') into v_fail from priv_failures;
  if v_fail is not null then
    raise exception E'TABLE-PRIVILEGES FAIL:\n%', v_fail;
  end if;
end $$;

rollback;

select 'PASS: table privileges match the matrix; new tables are not browser-writable; evidence is append-only for service_role' as result;
