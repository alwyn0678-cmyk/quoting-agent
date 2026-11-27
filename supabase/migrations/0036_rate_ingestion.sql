-- 0036 — P2a B1 rate ingestion: versioned mapping templates, rate imports, tariff snapshots and the human
-- activation (docs/superpowers/specs/2026-11-27-p2a-rate-ingestion-design.md §5; research D6–D7).
--
--   rate_mappings    one saved mapping template per (tenant, mapping id, version); its spec never changes
--                    (a changed mapping is a new version, invariant 8). The first reviewer who activates
--                    an import made with it confirms it (confirmed_by/at, set once).
--   rate_imports     one uploaded file run through one mapping: the interpreter's issues, reconciliation,
--                    candidate canonical tariffs (TariffWire[]) and diff, stored by create_rate_import
--                    (service_role: the CLI / worker path). The database decides the status: 'blocked' if
--                    any issue is not severity 'warn' (fail closed), else 'ready'. diff_hash is the
--                    database's own sha256 of the stored diff, so it binds exactly what the reviewer sees.
--   tariff_snapshots one activated tariff version, written ONLY by activate_rate_import: the canonical
--                    tariff jsonb (content_hash = the database's sha256 of it), its modes and validity,
--                    the reviewer. 'active' until a newer version of the same tariff id is activated, then
--                    'superseded' from the new valid_from (kept forever: quote receipts name tariff id +
--                    version). At most one active snapshot per tariff id.
--
-- The jsonb the database reads (everything else in them is opaque here; packages/rates defines it):
--   issues          [{ "code": "INGEST_…" (UPPER_SNAKE), "severity": "block" | "warn", … }]
--   reconciliation  { … } (an object)            diff { … } (an object)
--   tariffs         [TariffWire] — per tariff: id, version, tenant_id (= the import's tenant), valid_from,
--                   valid_to (absent only under INGEST_UFN), lines[].mode (a core tariff mode). ≤ 50.
--
-- Activation (activate_rate_import) is a human act: auth.uid() and the caller's tenant are required; it
-- refuses a blocked import (a reviewer end date resolves INGEST_UFN only, within 400 days of valid_from),
-- unacknowledged warning codes, an import whose tariff gained a newer active snapshot after the import was
-- created (QA409: its diff is stale — re-run it), and a tariff version already activated. It is idempotent
-- (a second call returns the stored result and writes nothing), records the reviewer on the import, the
-- snapshots and one audit_log row (actor snapshot, import id, diff_hash, acknowledged codes, snapshot hashes),
-- and opens the one-shot setting quoteagent.allow_rate_activation (the send-gate pattern, 0024) around its
-- writes: no role, the owner included, inserts or supersedes a snapshot outside it.
-- Freeze triggers: imports, snapshots and mappings are immutable for every non-owner role whatever grants
-- exist later, except the activated → superseded / active → superseded transitions inside that window.
-- The owner keeps UPDATE/DELETE for an explicit purge or reconciliation (P3), as 0027.
-- Reads: the browser reads its tenant's rows (RLS); the worker reads the snapshots in effect through
-- get_tariff_snapshots (service_role). Known limit: as for approvals (ASSUMPTIONS J1), the service key can
-- mint a "reviewer" through the GoTrue admin API.
-- Proofs: supabase/tests/p2a_rate_*.sql; matrices: hardening_table_privileges.sql, hardening_function_privileges.sql.

-- ── 1. tables ────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.rate_mappings (
  tenant_id          uuid not null references public.tenants(id),
  mapping_id         text not null check (mapping_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$'),
  version            int  not null check (version >= 1),
  spec               jsonb not null check (jsonb_typeof(spec) = 'object'),
  fingerprint        text not null check (length(fingerprint) between 1 and 1000),
  -- who confirmed it: plain snapshots (no foreign key), like audit_log.actor_uid/actor_email (0029)
  confirmed_by       uuid,
  confirmed_by_email text,
  confirmed_at       timestamptz,
  created_at         timestamptz not null default clock_timestamp(),
  primary key (tenant_id, mapping_id, version),
  check ((confirmed_by is null) = (confirmed_at is null))
);

create table if not exists public.rate_imports (
  id                         uuid primary key default gen_random_uuid(),
  tenant_id                  uuid not null references public.tenants(id),
  file_sha256                text not null check (file_sha256 ~ '^[0-9a-f]{64}$'),
  file_name                  text not null check (length(file_name) between 1 and 255),
  mapping_id                 text not null,
  mapping_version            int  not null,
  status                     text not null check (status in ('draft', 'blocked', 'ready', 'activated', 'superseded', 'rejected')),
  issues                     jsonb not null check (jsonb_typeof(issues) = 'array'),
  reconciliation             jsonb not null check (jsonb_typeof(reconciliation) = 'object'),
  tariffs                    jsonb not null check (jsonb_typeof(tariffs) = 'array'),
  diff                       jsonb not null check (jsonb_typeof(diff) = 'object'),
  diff_hash                  text generated always as (encode(sha256(jsonb_send(diff)), 'hex')) stored,
  -- the uploader as the CLI / worker states it (not an authenticated identity: activation is the human act)
  created_by                 text not null check (length(created_by) between 1 and 200),
  created_at                 timestamptz not null default clock_timestamp(),
  -- the reviewer's act (activate_rate_import / reject_rate_import); identities are plain snapshots
  acknowledged_warning_codes text[],
  reviewer_valid_to          date,
  activated_by               uuid,
  activated_by_email         text,
  activated_at               timestamptz,
  activation                 jsonb,
  rejected_by                uuid,
  rejected_by_email          text,
  rejected_at                timestamptz,
  rejection_reason           text,
  superseded_at              timestamptz,
  unique (tenant_id, id),
  foreign key (tenant_id, mapping_id, mapping_version) references public.rate_mappings (tenant_id, mapping_id, version),
  check ((status in ('activated', 'superseded')) = (activated_at is not null and activated_by is not null and activation is not null)),
  check ((status = 'rejected') = (rejected_at is not null and rejected_by is not null and rejection_reason is not null)),
  check ((status = 'superseded') = (superseded_at is not null))
);
create index if not exists rate_imports_by_tenant on public.rate_imports (tenant_id, created_at desc);

create table if not exists public.tariff_snapshots (
  id                   uuid primary key default gen_random_uuid(),
  tenant_id            uuid not null references public.tenants(id),
  import_id            uuid not null,
  tariff_id            text not null check (tariff_id ~ '^[A-Za-z0-9._:-]{1,80}$'),
  version              text not null check (length(version) between 1 and 60),
  -- the core tariff modes (packages/core/src/tariff/model.ts TariffModeSchema; a test keeps them in step)
  modes                text[] not null constraint tariff_snapshots_modes
                         check (cardinality(modes) >= 1 and modes <@ array['FCL', 'LCL', 'BARGE', 'RAIL', 'AIR', 'LTL', 'FTL']::text[]),
  tariff               jsonb not null check (jsonb_typeof(tariff) = 'object'),
  content_hash         text generated always as (encode(sha256(jsonb_send(tariff)), 'hex')) stored,
  valid_from           date not null,
  valid_to             date not null,
  status               text not null check (status in ('active', 'superseded')),
  activated_by         uuid not null,
  activated_by_email   text,
  activated_at         timestamptz not null,
  superseded_at        timestamptz,
  superseded_from      date,
  superseded_by_import uuid,
  foreign key (tenant_id, import_id) references public.rate_imports (tenant_id, id),
  foreign key (tenant_id, superseded_by_import) references public.rate_imports (tenant_id, id),
  unique (tenant_id, tariff_id, version),
  check (valid_from <= valid_to),
  check ((status = 'superseded') = (superseded_at is not null and superseded_from is not null and superseded_by_import is not null)),
  check (status = 'superseded' or (superseded_at is null and superseded_from is null and superseded_by_import is null))
);
-- one active snapshot per tariff id: the backstop for two activations racing on one tariff
create unique index if not exists tariff_snapshots_one_active on public.tariff_snapshots (tenant_id, tariff_id) where status = 'active';
create index if not exists tariff_snapshots_by_import on public.tariff_snapshots (import_id);

-- ── 2. access: the browser reads its own tenant's rows; writes only through the RPCs below ─────────
revoke all on table public.rate_mappings, public.rate_imports, public.tariff_snapshots from public, anon, authenticated, service_role;
grant select on table public.rate_mappings, public.rate_imports, public.tariff_snapshots to authenticated, service_role;

alter table public.rate_mappings    enable row level security;
alter table public.rate_imports     enable row level security;
alter table public.tariff_snapshots enable row level security;

drop policy if exists rate_mappings_read on public.rate_mappings;
create policy rate_mappings_read on public.rate_mappings for select using (tenant_id = public.auth_tenant_id());
drop policy if exists rate_imports_read on public.rate_imports;
create policy rate_imports_read on public.rate_imports for select using (tenant_id = public.auth_tenant_id());
drop policy if exists tariff_snapshots_read on public.tariff_snapshots;
create policy tariff_snapshots_read on public.tariff_snapshots for select using (tenant_id = public.auth_tenant_id());

-- ── 3. freeze triggers ────────────────────────────────────────────────────────────────────────────
-- Generated columns read NULL in a BEFORE UPDATE trigger, so each comparison copies them from OLD.
create or replace function public.guard_rate_mapping()
returns trigger
language plpgsql
set search_path = public
as $$
declare v_owner boolean := current_user = (select pg_get_userbyid(c.relowner) from pg_class c where c.oid = tg_relid);
begin
  if tg_op = 'UPDATE' then
    if (new.tenant_id, new.mapping_id, new.version, new.spec, new.fingerprint, new.created_at)
       is distinct from (old.tenant_id, old.mapping_id, old.version, old.spec, old.fingerprint, old.created_at) then
      raise exception 'rate_mappings: a stored mapping version is immutable (a changed mapping is a new version)'
        using errcode = 'check_violation';
    end if;
    if old.confirmed_by is not null
       and (new.confirmed_by, new.confirmed_by_email, new.confirmed_at) is distinct from (old.confirmed_by, old.confirmed_by_email, old.confirmed_at) then
      raise exception 'rate_mappings: a mapping''s confirmation is final' using errcode = 'check_violation';
    end if;
  end if;
  if not v_owner then
    raise exception 'rate_mappings: written only by create_rate_import and activate_rate_import (% refused)', lower(tg_op)
      using errcode = 'check_violation';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create or replace function public.guard_rate_import()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_owner boolean := current_user = (select pg_get_userbyid(c.relowner) from pg_class c where c.oid = tg_relid);
  v_rest  public.rate_imports;
begin
  if tg_op = 'INSERT' then
    if new.status not in ('draft', 'blocked', 'ready') or new.acknowledged_warning_codes is not null or new.reviewer_valid_to is not null then
      raise exception 'rate_imports: an import is born draft, blocked or ready (got %) — only a reviewer activates or rejects it', new.status
        using errcode = 'check_violation';
    end if;
    if new.status = 'ready' and jsonb_typeof(new.issues) = 'array'
       and exists (select 1 from jsonb_array_elements(new.issues) i where i ->> 'severity' is distinct from 'warn') then
      raise exception 'rate_imports: an import with a blocking issue is blocked, not ready' using errcode = 'check_violation';
    end if;
    if not v_owner then
      raise exception 'rate_imports: an import is stored only by create_rate_import' using errcode = 'check_violation';
    end if;
    return new;
  end if;
  if v_owner then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;
  -- a non-owner: only the activated → superseded transition, inside activate_rate_import's window
  if tg_op = 'UPDATE' and old.status = 'activated' and new.status = 'superseded'
     and current_setting('quoteagent.allow_rate_activation', true) = 'on' then
    v_rest := new;
    v_rest.diff_hash := old.diff_hash;
    v_rest.status := old.status;
    v_rest.superseded_at := old.superseded_at;
    if v_rest is not distinct from old then
      return new;
    end if;
  end if;
  raise exception 'rate_imports: an import is evidence of what a reviewer saw — immutable except through activate_rate_import / reject_rate_import (% refused)', lower(tg_op)
    using errcode = 'check_violation';
end;
$$;

create or replace function public.guard_tariff_snapshot()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_owner  boolean := current_user = (select pg_get_userbyid(c.relowner) from pg_class c where c.oid = tg_relid);
  v_window boolean := current_setting('quoteagent.allow_rate_activation', true) = 'on';
  v_rest   public.tariff_snapshots;
begin
  if tg_op = 'INSERT' then
    if not v_window or not v_owner then
      raise exception 'tariff_snapshots: a snapshot is written only by activate_rate_import() (a reviewer''s activation)'
        using errcode = 'check_violation';
    end if;
    if new.status is distinct from 'active' then
      raise exception 'tariff_snapshots: a snapshot is born active' using errcode = 'check_violation';
    end if;
    return new;
  end if;
  -- the single active → superseded transition (status and the three supersede fields, nothing else)
  if tg_op = 'UPDATE' and old.status = 'active' and new.status = 'superseded' then
    v_rest := new;
    v_rest.content_hash := old.content_hash;
    v_rest.status := old.status;
    v_rest.superseded_at := old.superseded_at;
    v_rest.superseded_from := old.superseded_from;
    v_rest.superseded_by_import := old.superseded_by_import;
    if v_rest is not distinct from old then
      if v_window then
        return new;
      end if;
      raise exception 'tariff_snapshots: a snapshot is superseded only by activate_rate_import()' using errcode = 'check_violation';
    end if;
  end if;
  if v_owner then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;
  raise exception 'tariff_snapshots: an activated snapshot is immutable evidence (quote receipts name it); only activate_rate_import supersedes it (% refused)', lower(tg_op)
    using errcode = 'check_violation';
end;
$$;

drop trigger if exists rate_mappings_guard on public.rate_mappings;
create trigger rate_mappings_guard before insert or update or delete on public.rate_mappings
  for each row execute function public.guard_rate_mapping();
drop trigger if exists rate_imports_guard on public.rate_imports;
create trigger rate_imports_guard before insert or update or delete on public.rate_imports
  for each row execute function public.guard_rate_import();
drop trigger if exists tariff_snapshots_guard on public.tariff_snapshots;
create trigger tariff_snapshots_guard before insert or update or delete on public.tariff_snapshots
  for each row execute function public.guard_tariff_snapshot();

-- ── 4. create_rate_import: the CLI / worker stores one import (service_role) ────────────────────────
-- Idempotent: an identical call (same file, mapping and content) returns the existing import.
create or replace function public.create_rate_import(
  p_tenant_id uuid, p_file_sha256 text, p_file_name text,
  p_mapping_id text, p_mapping_version int, p_mapping_spec jsonb, p_mapping_fingerprint text,
  p_issues jsonb, p_reconciliation jsonb, p_tariffs jsonb, p_diff jsonb, p_created_by text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_issue jsonb; v_t jsonb; v_ids text[] := '{}'; v_blocked boolean := false;
  v_map public.rate_mappings; v_id uuid; v_d date;
begin
  if p_tenant_id is null or not exists (select 1 from public.tenants t where t.id = p_tenant_id) then
    raise exception 'create_rate_import: unknown tenant %', p_tenant_id using errcode = 'check_violation';
  end if;
  if jsonb_typeof(p_issues) is distinct from 'array' then
    raise exception 'create_rate_import: issues must be a JSON array' using errcode = 'check_violation';
  end if;
  for v_issue in select value from jsonb_array_elements(p_issues) loop
    if jsonb_typeof(v_issue) is distinct from 'object'
       or coalesce(v_issue ->> 'code', '') !~ '^[A-Z][A-Z0-9_]{1,63}$'
       or coalesce(v_issue ->> 'severity', '') not in ('block', 'warn') then
      raise exception 'create_rate_import: malformed issue % (expected {"code": UPPER_SNAKE, "severity": "block" | "warn"})', left(v_issue::text, 200)
        using errcode = 'check_violation';
    end if;
    if v_issue ->> 'severity' = 'block' then
      v_blocked := true;
    end if;
  end loop;
  if jsonb_typeof(p_reconciliation) is distinct from 'object' or jsonb_typeof(p_diff) is distinct from 'object' then
    raise exception 'create_rate_import: reconciliation and diff must be JSON objects' using errcode = 'check_violation';
  end if;
  if jsonb_typeof(p_tariffs) is distinct from 'array' or jsonb_array_length(p_tariffs) > 50 then
    raise exception 'create_rate_import: tariffs must be a JSON array of at most 50 tariffs' using errcode = 'check_violation';
  end if;
  if not v_blocked and jsonb_array_length(p_tariffs) = 0 then
    raise exception 'create_rate_import: an import without a blocking issue must carry its tariffs' using errcode = 'check_violation';
  end if;
  for v_t in select value from jsonb_array_elements(p_tariffs) loop
    if jsonb_typeof(v_t) is distinct from 'object' or coalesce(v_t ->> 'id', '') !~ '^[A-Za-z0-9._:-]{1,80}$'
       or coalesce(length(v_t ->> 'version'), 0) not between 1 and 60 then
      raise exception 'create_rate_import: every tariff needs an id and a version' using errcode = 'check_violation';
    end if;
    if v_t ->> 'tenant_id' is distinct from p_tenant_id::text then
      raise exception 'create_rate_import: tariff % belongs to another tenant (%)', v_t ->> 'id', v_t ->> 'tenant_id' using errcode = 'check_violation';
    end if;
    if (v_t ->> 'id') = any (v_ids) then
      raise exception 'create_rate_import: two tariffs share the id %', v_t ->> 'id' using errcode = 'check_violation';
    end if;
    v_ids := v_ids || (v_t ->> 'id');
    if coalesce(v_t ->> 'valid_from', '') !~ '^\d{4}-\d{2}-\d{2}$'
       or (v_t ? 'valid_to' and coalesce(v_t ->> 'valid_to', '') !~ '^\d{4}-\d{2}-\d{2}$') then
      raise exception 'create_rate_import: tariff % needs valid_from (and valid_to, unless INGEST_UFN) as YYYY-MM-DD', v_t ->> 'id'
        using errcode = 'check_violation';
    end if;
    begin
      v_d := (v_t ->> 'valid_from')::date;
      v_d := (v_t ->> 'valid_to')::date;
    exception when others then
      raise exception 'create_rate_import: tariff % has a validity date that is not a calendar date', v_t ->> 'id' using errcode = 'check_violation';
    end;
    if jsonb_typeof(v_t -> 'lines') is distinct from 'array' or jsonb_array_length(v_t -> 'lines') = 0
       or exists (select 1 from jsonb_array_elements(v_t -> 'lines') l
                   where jsonb_typeof(l) is distinct from 'object'
                      or not (array[coalesce(l ->> 'mode', '')] <@ array['FCL', 'LCL', 'BARGE', 'RAIL', 'AIR', 'LTL', 'FTL']::text[])) then
      raise exception 'create_rate_import: tariff % needs lines, each with a core tariff mode', v_t ->> 'id' using errcode = 'check_violation';
    end if;
  end loop;

  -- the mapping: stored once per version; the same version with another spec is refused (invariant 8)
  if jsonb_typeof(p_mapping_spec) is distinct from 'object' then
    raise exception 'create_rate_import: the mapping spec must be a JSON object' using errcode = 'check_violation';
  end if;
  insert into public.rate_mappings (tenant_id, mapping_id, version, spec, fingerprint)
  values (p_tenant_id, p_mapping_id, p_mapping_version, p_mapping_spec, p_mapping_fingerprint)
  on conflict (tenant_id, mapping_id, version) do nothing;
  select * into v_map from public.rate_mappings m
   where m.tenant_id = p_tenant_id and m.mapping_id = p_mapping_id and m.version = p_mapping_version;
  if v_map.spec is distinct from p_mapping_spec or v_map.fingerprint is distinct from p_mapping_fingerprint then
    raise exception 'create_rate_import: mapping % version % is already stored with a different spec — a changed mapping needs a new version', p_mapping_id, p_mapping_version
      using errcode = 'check_violation';
  end if;

  select i.id into v_id from public.rate_imports i
   where i.tenant_id = p_tenant_id and i.file_sha256 = p_file_sha256 and i.file_name = p_file_name
     and i.mapping_id = p_mapping_id and i.mapping_version = p_mapping_version
     and i.issues = p_issues and i.reconciliation = p_reconciliation and i.tariffs = p_tariffs and i.diff = p_diff
   order by i.created_at
   limit 1;
  if v_id is not null then
    return v_id;
  end if;

  insert into public.rate_imports (tenant_id, file_sha256, file_name, mapping_id, mapping_version, status,
                                   issues, reconciliation, tariffs, diff, created_by)
  values (p_tenant_id, p_file_sha256, p_file_name, p_mapping_id, p_mapping_version,
          case when v_blocked then 'blocked' else 'ready' end,
          p_issues, p_reconciliation, p_tariffs, p_diff, p_created_by)
  returning id into v_id;
  return v_id;
end; $$;

-- ── 5. activate_rate_import: the reviewer's act ───────────────────────────────────────────────────
create or replace function public.activate_rate_import(p_import_id uuid, p_acknowledged_warning_codes text[], p_reviewer_valid_to date default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid      uuid := auth.uid();
  v_tenant   uuid := public.auth_tenant_id();
  v_now      timestamptz := clock_timestamp();
  v_email    text;
  v_imp      public.rate_imports;
  v_blocking text[];
  v_warn     text[];
  v_missing  text[];
  v_t        jsonb;
  v_tid      text;
  v_ver      text;
  v_from     date;
  v_to       date;
  v_new      uuid;
  v_hash     text;
  v_prev     record;
  v_snaps    jsonb := '[]';
  v_sup      jsonb := '[]';
  v_result   jsonb;
begin
  if v_uid is null then
    raise exception 'activate_rate_import: only an authenticated reviewer can activate an import' using errcode = 'check_violation';
  end if;
  if v_tenant is null then
    raise exception 'activate_rate_import: caller has no tenant' using errcode = 'check_violation';
  end if;
  select * into v_imp from public.rate_imports i where i.id = p_import_id and i.tenant_id = v_tenant for update;
  if not found then
    raise exception 'activate_rate_import: % is not an import of the caller''s tenant', p_import_id using errcode = 'check_violation';
  end if;
  -- idempotent: the first activation stands, and is returned as it was
  if v_imp.status in ('activated', 'superseded') then
    return v_imp.activation;
  end if;
  if v_imp.status not in ('ready', 'blocked') then
    raise exception 'activate_rate_import: % is %, not activatable', p_import_id, v_imp.status using errcode = 'check_violation';
  end if;

  v_blocking := array(select distinct i ->> 'code' from jsonb_array_elements(v_imp.issues) i
                       where i ->> 'severity' is distinct from 'warn' order by 1);
  if p_reviewer_valid_to is not null then
    if not ('INGEST_UFN' = any (v_blocking)) then
      raise exception 'activate_rate_import: a reviewer end date resolves INGEST_UFN only; % states its validity', p_import_id
        using errcode = 'check_violation';
    end if;
    v_blocking := array_remove(v_blocking, 'INGEST_UFN');
  end if;
  if cardinality(v_blocking) > 0 then
    raise exception 'activate_rate_import: % is blocked by %', p_import_id, array_to_string(v_blocking, ', ') using errcode = 'check_violation';
  end if;
  v_warn := array(select distinct i ->> 'code' from jsonb_array_elements(v_imp.issues) i where i ->> 'severity' = 'warn' order by 1);
  v_missing := array(select unnest(v_warn) except select unnest(coalesce(p_acknowledged_warning_codes, '{}')) order by 1);
  if cardinality(v_missing) > 0 then
    raise exception 'activate_rate_import: % has warnings the reviewer has not acknowledged: %', p_import_id, array_to_string(v_missing, ', ')
      using errcode = 'check_violation';
  end if;
  if jsonb_array_length(v_imp.tariffs) = 0 then
    raise exception 'activate_rate_import: % carries no tariffs', p_import_id using errcode = 'check_violation';
  end if;
  -- the diff was computed against the active snapshots of the import's time; a newer one makes it stale
  if exists (select 1 from public.tariff_snapshots s
              where s.tenant_id = v_tenant and s.status = 'active' and s.activated_at > v_imp.created_at
                and s.tariff_id in (select t ->> 'id' from jsonb_array_elements(v_imp.tariffs) t)) then
    raise exception 'activate_rate_import: a tariff of % was activated again after this import was created — re-run the import so its diff is current', p_import_id
      using errcode = 'QA409';
  end if;

  v_email := (select u.email from auth.users u where u.id = v_uid);
  perform set_config('quoteagent.allow_rate_activation', 'on', true);
  for v_t in select e.value from jsonb_array_elements(v_imp.tariffs) with ordinality e order by e.ordinality loop
    v_tid := v_t ->> 'id';
    v_ver := v_t ->> 'version';
    if p_reviewer_valid_to is not null then
      v_t := jsonb_set(v_t, '{valid_to}', to_jsonb(p_reviewer_valid_to::text), true);
    end if;
    v_from := (v_t ->> 'valid_from')::date;
    v_to := (v_t ->> 'valid_to')::date;
    if v_to is null then
      raise exception 'activate_rate_import: tariff % states no end date (INGEST_UFN) — the reviewer must give one', v_tid using errcode = 'check_violation';
    end if;
    if v_to < v_from then
      raise exception 'activate_rate_import: tariff % would end (%) before it starts (%)', v_tid, v_to, v_from using errcode = 'check_violation';
    end if;
    if p_reviewer_valid_to is not null and p_reviewer_valid_to > v_from + 400 then
      raise exception 'activate_rate_import: the reviewer end date % is more than 400 days after tariff %''s valid_from %', p_reviewer_valid_to, v_tid, v_from
        using errcode = 'check_violation';
    end if;
    if exists (select 1 from public.tariff_snapshots s where s.tenant_id = v_tenant and s.tariff_id = v_tid and s.version = v_ver) then
      raise exception 'activate_rate_import: tariff % version % was already activated — a new snapshot needs a new version', v_tid, v_ver
        using errcode = 'check_violation';
    end if;
    v_new := gen_random_uuid();
    for v_prev in
      update public.tariff_snapshots s
         set status = 'superseded', superseded_at = v_now, superseded_from = v_from, superseded_by_import = v_imp.id
       where s.tenant_id = v_tenant and s.tariff_id = v_tid and s.status = 'active'
      returning s.id, s.version, s.import_id
    loop
      v_sup := v_sup || jsonb_build_object('id', v_prev.id, 'tariff_id', v_tid, 'version', v_prev.version,
                                           'import_id', v_prev.import_id, 'superseded_from', v_from);
    end loop;
    insert into public.tariff_snapshots (id, tenant_id, import_id, tariff_id, version, modes, tariff, valid_from, valid_to,
                                         status, activated_by, activated_by_email, activated_at)
    values (v_new, v_tenant, v_imp.id, v_tid, v_ver,
            array(select distinct l ->> 'mode' from jsonb_array_elements(v_t -> 'lines') l order by 1),
            v_t, v_from, v_to, 'active', v_uid, v_email, v_now)
    returning content_hash into v_hash;
    v_snaps := v_snaps || jsonb_build_object('id', v_new, 'tariff_id', v_tid, 'version', v_ver, 'content_hash', v_hash,
                                             'valid_from', v_from, 'valid_to', v_to);
  end loop;

  -- an earlier import none of whose snapshots is active any more is superseded
  update public.rate_imports i
     set status = 'superseded', superseded_at = v_now
   where i.tenant_id = v_tenant and i.status = 'activated' and i.id <> v_imp.id
     and not exists (select 1 from public.tariff_snapshots s where s.import_id = i.id and s.status = 'active');

  v_result := jsonb_build_object(
    'import_id', v_imp.id, 'status', 'activated',
    'activated_by', v_uid, 'activated_by_email', v_email, 'activated_at', v_now,
    'file_sha256', v_imp.file_sha256, 'mapping_id', v_imp.mapping_id, 'mapping_version', v_imp.mapping_version,
    'diff_hash', v_imp.diff_hash, 'acknowledged_warning_codes', to_jsonb(v_warn), 'reviewer_valid_to', p_reviewer_valid_to,
    'snapshots', v_snaps, 'superseded', v_sup);
  update public.rate_imports
     set status = 'activated', activated_by = v_uid, activated_by_email = v_email, activated_at = v_now,
         acknowledged_warning_codes = v_warn, reviewer_valid_to = p_reviewer_valid_to, activation = v_result
   where id = v_imp.id;
  -- the first reviewer to activate an import made with this mapping version confirms it
  update public.rate_mappings m
     set confirmed_by = v_uid, confirmed_by_email = v_email, confirmed_at = v_now
   where m.tenant_id = v_tenant and m.mapping_id = v_imp.mapping_id and m.version = v_imp.mapping_version and m.confirmed_by is null;
  perform set_config('quoteagent.allow_rate_activation', 'off', true);

  insert into public.audit_log (tenant_id, request_id, event, actor_id, actor_type, actor_uid, actor_email, detail)
  values (v_tenant, null, 'rate_import_activated', v_uid, 'user', v_uid, v_email, v_result);
  return v_result;
end; $$;

-- ── 6. reject_rate_import: the reviewer refuses an import that was never activated ───────────────
create or replace function public.reject_rate_import(p_import_id uuid, p_reason text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid    uuid := auth.uid();
  v_tenant uuid := public.auth_tenant_id();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_imp    public.rate_imports;
  v_email  text;
begin
  if v_uid is null then
    raise exception 'reject_rate_import: only an authenticated reviewer can reject an import' using errcode = 'check_violation';
  end if;
  if v_tenant is null then
    raise exception 'reject_rate_import: caller has no tenant' using errcode = 'check_violation';
  end if;
  if length(v_reason) = 0 or length(v_reason) > 1000 then
    raise exception 'reject_rate_import: a rejection needs a reason (1–1000 characters)' using errcode = 'check_violation';
  end if;
  select * into v_imp from public.rate_imports i where i.id = p_import_id and i.tenant_id = v_tenant for update;
  if not found then
    raise exception 'reject_rate_import: % is not an import of the caller''s tenant', p_import_id using errcode = 'check_violation';
  end if;
  if v_imp.status = 'rejected' then
    return v_imp.id;
  end if;
  if v_imp.status not in ('draft', 'blocked', 'ready') then
    raise exception 'reject_rate_import: % is % — an activated import is superseded by a newer one, never rejected', p_import_id, v_imp.status
      using errcode = 'check_violation';
  end if;
  v_email := (select u.email from auth.users u where u.id = v_uid);
  update public.rate_imports
     set status = 'rejected', rejected_by = v_uid, rejected_by_email = v_email, rejected_at = clock_timestamp(), rejection_reason = v_reason
   where id = v_imp.id;
  insert into public.audit_log (tenant_id, request_id, event, actor_id, actor_type, actor_uid, actor_email, detail)
  values (v_tenant, null, 'rate_import_rejected', v_uid, 'user', v_uid, v_email,
          jsonb_build_object('import_id', v_imp.id, 'reason', v_reason, 'file_sha256', v_imp.file_sha256,
                             'mapping_id', v_imp.mapping_id, 'mapping_version', v_imp.mapping_version, 'diff_hash', v_imp.diff_hash));
  return v_imp.id;
end; $$;

-- ── 7. get_tariff_snapshots: the snapshots in effect on a date, for the worker ───────────────────
-- Per tariff id of the tenant and mode: the latest-activated snapshot in effect on p_as_of
-- (valid_from ≤ p_as_of < superseded_from); when none is, the active one (whose own validity then
-- decides: not yet valid / expired). At most 51 rows: the reader refuses more than 50 (bounded read).
create or replace function public.get_tariff_snapshots(p_tenant_id uuid, p_mode text, p_as_of date)
returns table (snapshot_id uuid, tariff_id text, version text, content_hash text, tariff jsonb)
language plpgsql stable security invoker set search_path = public as $$
#variable_conflict use_column
begin
  if p_tenant_id is null or p_mode is null or p_as_of is null then
    raise exception 'get_tariff_snapshots: tenant, mode and as-of date are required' using errcode = 'check_violation';
  end if;
  return query
  select e.id, e.tariff_id, e.version, e.content_hash, e.tariff
    from (select distinct on (s.tariff_id) s.id, s.tariff_id, s.version, s.content_hash, s.tariff
            from public.tariff_snapshots s
           where s.tenant_id = p_tenant_id and p_mode = any (s.modes)
             and (s.status = 'active' or s.superseded_from > p_as_of)
           order by s.tariff_id,
                    (s.valid_from <= p_as_of and (s.superseded_from is null or p_as_of < s.superseded_from)) desc,
                    s.activated_at desc) e
   order by e.tariff_id
   limit 51;
end; $$;

-- ── grants (lint: hardening_function_privileges.sql) ──────────────────────────────────────────────
revoke all on function public.guard_rate_mapping() from public, anon, authenticated, service_role;
revoke all on function public.guard_rate_import() from public, anon, authenticated, service_role;
revoke all on function public.guard_tariff_snapshot() from public, anon, authenticated, service_role;
revoke all on function public.create_rate_import(uuid, text, text, text, int, jsonb, text, jsonb, jsonb, jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function public.create_rate_import(uuid, text, text, text, int, jsonb, text, jsonb, jsonb, jsonb, jsonb, text) to service_role;
revoke all on function public.activate_rate_import(uuid, text[], date) from public, anon, service_role;
grant execute on function public.activate_rate_import(uuid, text[], date) to authenticated;
revoke all on function public.reject_rate_import(uuid, text) from public, anon, service_role;
grant execute on function public.reject_rate_import(uuid, text) to authenticated;
revoke all on function public.get_tariff_snapshots(uuid, text, date) from public, anon, authenticated;
grant execute on function public.get_tariff_snapshots(uuid, text, date) to service_role;
