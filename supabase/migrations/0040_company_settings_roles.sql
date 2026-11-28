-- 0040 — P3a step 1: company settings and roles (docs/superpowers/specs/2026-11-28-p3-self-hosted-runtime-design.md
-- P3a §1–2; research docs/research/p3-self-hosted-runtime.md O3–O11; ASSUMPTIONS.md section P).
--
--   tenant_role, profiles.role   owner | reviewer | viewer. Every existing profile becomes `reviewer` (the
--                    column default, so every path that creates a profile today — scripts/seed_demo_login.mjs,
--                    owner SQL, the evals — keeps today's behaviour). The first owner is set by owner-run SQL
--                    (docs/setup/p3a-deploy.md; `quoteagent init` in P3b). auth_role() is the caller's role
--                    (SECURITY DEFINER, like auth_tenant_id), for the policies and RPCs below. Every role change
--                    writes an audit row (profile_role_changed: actor or 'system', the profile, from → to).
--   company_settings  one row per tenant: what the hosted pipeline quotes with (packages/agents
--                    pipeline/settings.ts). Its column defaults mirror legacyTenantConfig exactly — EUR, every
--                    reply language with en first, no terms reference, no carrier named (and no carrier label: the
--                    owner's carrier_labels is the only source of a printed carrier name), 14 days' validity, no
--                    margin rules — so a tenant prices as before until its owner edits them; every tenant that
--                    exists now gets that row (the Linkport seed adds its own on a fresh local stack). FX source,
--                    fuel sources, LLM caps, the LLM switch and the retention policy are stored for P3a-2…P3b,
--                    which read them; nothing reads them yet. margin_rules is shape-checked here and fully
--                    validated by the core loadMarginRules when a quote is priced (a failure there is
--                    tariff_config_error). A trigger checks every write (company_settings_problems), makes every
--                    change a new version (version + 1, never edited in place) and stamps the actor from the
--                    session (updated_by / updated_by_email, plain snapshots like 0029 — null = no session:
--                    the migration seed or owner-run SQL). A settings row is never deleted (a trigger refuses it,
--                    the owner included).
--   company_settings_history  an append-only copy of every version with its actor snapshot, written by a
--                    trigger on every insert and update — whatever the path — and immutable for every role,
--                    the owner included (update, delete and truncate are refused).
--   update_company_settings(p_settings, p_expected_version)  the owner's act: a signed-in owner of the tenant
--                    (QA403 for any other role), the complete settings document (every key, no other), the
--                    version the owner edited (QA409 when another change landed first — optimistic
--                    concurrency), one audit_log row (actor snapshot, versions, changed keys). Saving an
--                    unchanged document writes nothing and returns the current version.
--   approve_request, activate_rate_import, reject_rate_import, requeue_request, archive_request,
--                    unarchive_request  now require the reviewer or owner role: a viewer gets the named refusal
--                    QA403. Each is restated verbatim from its latest definition (0031 / 0039 / 0036 / 0028 / 0011 /
--                    0011) plus that check.
-- Access: every tenant role reads its own settings (RLS); owners and reviewers read the history; the worker
-- (service_role) reads the settings and nothing else here; nobody writes either table except through the RPC.
-- Known limit: as for approvals (ASSUMPTIONS J1), the service key can write profiles, so it can mint an owner;
-- P3b's least-privilege worker closes it.
-- Proofs: supabase/tests/p3a_company_settings.sql, p3a_roles.sql; matrices: hardening_table_privileges.sql,
-- hardening_function_privileges.sql.

-- ── 1. roles ─────────────────────────────────────────────────────────────────────────────────────
do $$
begin
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                  where n.nspname = 'public' and t.typname = 'tenant_role') then
    create type public.tenant_role as enum ('owner', 'reviewer', 'viewer');
  end if;
end $$;

alter table public.profiles add column if not exists role public.tenant_role not null default 'reviewer';

create or replace function public.auth_role()
returns public.tenant_role
language sql
stable
security definer
set search_path = public
as $$
  select role from public.profiles where user_id = auth.uid()
$$;

-- Every role change is an audit row: who changed it (the session's user, else the system — owner SQL, a seed),
-- whose profile, from what to what. SECURITY DEFINER: the service key's path may write profiles but not audit_log.
create or replace function public.audit_profile_role_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.audit_log (tenant_id, request_id, event, actor_id, actor_type, actor_uid, actor_email, detail)
  values (new.tenant_id, null, 'profile_role_changed', auth.uid(), case when auth.uid() is null then 'system' else 'user' end, auth.uid(),
          (select u.email from auth.users u where u.id = auth.uid()),
          jsonb_build_object('user_id', new.user_id, 'from', old.role, 'to', new.role));
  return null;
end;
$$;
drop trigger if exists profiles_role_audited on public.profiles;
create trigger profiles_role_audited
  after update of role on public.profiles
  for each row when (old.role is distinct from new.role) execute function public.audit_profile_role_change();

-- ── 2. company settings ──────────────────────────────────────────────────────────────────────────
create table if not exists public.company_settings (
  tenant_id           uuid primary key references public.tenants(id),
  quote_currency      text not null default 'EUR',
  -- the reply languages the company answers in; the first is the default for any other language
  reply_languages     text[] not null default array['en', 'nl', 'de', 'es', 'pt', 'zh'],
  terms_ref           text,
  -- name the carrier in replies, per mode group (sea: FCL/LCL/barge, air, road: LTL/FTL)
  show_carriers       jsonb not null default '{"sea": false, "air": false, "road": false}',
  -- the owner's carrier names: [{ carrier (exactly as tariffs give it), label (what replies print) }]. The ONLY source
  -- of a printed carrier name: tariff text is untrusted (invariant 3), so an unlisted carrier is never named
  carrier_labels      jsonb not null default '[]',
  quote_validity_days int  not null default 14,
  margin_rules        jsonb not null default '[]',
  fx_source           text not null default 'ecb',
  -- fuel index series (as tariffs name them) → { source, taxes }
  fuel_sources        jsonb not null default '{}',
  llm_caps            jsonb not null default '{"per_call_usd": 0.5, "daily_usd": 20, "monthly_usd": 300}',
  llm_enabled         boolean not null default true,
  retention           jsonb not null default '{"raw_mail_days": 90, "non_quote_mail_days": 30, "pseudonymise_after_days": 90, "receipts_years": 7, "archive_of_record": false, "commercial_years": 7, "auto_purge": false}',
  version             int  not null default 1 check (version >= 1),
  updated_by          uuid,
  updated_by_email    text,
  updated_at          timestamptz not null default clock_timestamp()
);

create table if not exists public.company_settings_history (
  tenant_id        uuid not null references public.tenants(id),
  version          int  not null check (version >= 1),
  settings         jsonb not null check (jsonb_typeof(settings) = 'object'),
  changed_by       uuid,
  changed_by_email text,
  changed_at       timestamptz not null,
  primary key (tenant_id, version)
);

-- The settings document: the twelve settings, as update_company_settings takes them and the history keeps them.
create or replace function public.company_settings_doc(s public.company_settings)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select jsonb_build_object(
    'quote_currency', s.quote_currency, 'reply_languages', to_jsonb(s.reply_languages), 'terms_ref', s.terms_ref,
    'show_carriers', s.show_carriers, 'carrier_labels', s.carrier_labels, 'quote_validity_days', s.quote_validity_days, 'margin_rules', s.margin_rules,
    'fx_source', s.fx_source, 'fuel_sources', s.fuel_sources, 'llm_caps', s.llm_caps, 'llm_enabled', s.llm_enabled,
    'retention', s.retention)
$$;

-- Every problem of a settings document, named (empty = valid). The currencies are core's CURRENCIES and the
-- languages core's LANGUAGES (a test keeps them in step); margin rules are checked for shape only.
create or replace function public.company_settings_problems(p jsonb)
returns text[]
language plpgsql
immutable
set search_path = public
as $$
declare
  c_keys       constant text[] := array['carrier_labels', 'fuel_sources', 'fx_source', 'llm_caps', 'llm_enabled', 'margin_rules', 'quote_currency',
                                        'quote_validity_days', 'reply_languages', 'retention', 'show_carriers', 'terms_ref'];
  c_currencies constant text[] := array['EUR', 'USD', 'GBP', 'CNY', 'SGD', 'ZAR', 'BRL', 'HKD', 'INR', 'JPY'];
  c_languages  constant text[] := array['en', 'nl', 'de', 'es', 'pt', 'zh'];
  c_rule_keys  constant text[] := array['applies_to', 'currency', 'id', 'kind', 'match', 'min_margin', 'priority', 'value'];
  c_retention  constant text[] := array['archive_of_record', 'auto_purge', 'commercial_years', 'non_quote_mail_days',
                                        'pseudonymise_after_days', 'raw_mail_days', 'receipts_years'];
  v      text[] := '{}';
  v_ok   boolean;
  v_x    jsonb;
  v_e    jsonb;
  v_i    bigint;
  v_k    text;
  v_ref  text;
begin
  if p is null or jsonb_typeof(p) is distinct from 'object' then
    return array['the settings must be one JSON object'];
  end if;
  v := v || array(select format('unknown setting "%s"', left(k, 60)) from jsonb_object_keys(p) k where k <> all (c_keys) order by 1);
  v := v || array(select format('missing setting "%s"', k) from unnest(c_keys) k where not p ? k order by 1);

  -- quote_currency
  if not coalesce(jsonb_typeof(p -> 'quote_currency') = 'string' and (p ->> 'quote_currency') = any (c_currencies), false) then
    v := v || ('quote_currency must be one of ' || array_to_string(c_currencies, ', '));
  end if;

  -- reply_languages: 1–6 distinct, the first is the default
  v_x := p -> 'reply_languages';
  v_ok := false;
  if jsonb_typeof(v_x) = 'array' then
    v_ok := jsonb_array_length(v_x) between 1 and 6
            and (select bool_and(jsonb_typeof(e) = 'string' and (e #>> '{}') = any (c_languages)) from jsonb_array_elements(v_x) e)
            and (select count(distinct e) = count(*) from jsonb_array_elements(v_x) e);
  end if;
  if not coalesce(v_ok, false) then
    v := v || ('reply_languages must list 1–6 distinct languages of ' || array_to_string(c_languages, ', ') || ' (the first is the default)');
  end if;

  -- terms_ref: none, or one line of 1–80 characters counted in code points (the renderer prints it on one line, 80 at
  -- most), no control character (C0, DEL, C1 — U+0085 among them), no leading or trailing space. The same rule as the
  -- dashboard (settings.ts CONTROL_CHARS) and the worker (pipeline/settings.ts isTermsRef).
  v_x := p -> 'terms_ref';
  if v_x is not null and v_x <> 'null'::jsonb then
    if not coalesce(jsonb_typeof(v_x) = 'string' and length(v_x #>> '{}') between 1 and 80
                    and (v_x #>> '{}') = btrim(v_x #>> '{}', ' ') and (v_x #>> '{}') !~ '[\u0001-\u001f\u007f-\u009f]', false) then
      v := v || 'terms_ref must be empty or one line of 1–80 characters without leading or trailing spaces'::text;
    end if;
  end if;

  -- show_carriers: exactly sea, air, road, each true or false
  v_x := p -> 'show_carriers';
  v_ok := false;
  if jsonb_typeof(v_x) = 'object' then
    v_ok := (select array_agg(k order by k collate "C") from jsonb_object_keys(v_x) k) = array['air', 'road', 'sea']
            and jsonb_typeof(v_x -> 'sea') = 'boolean' and jsonb_typeof(v_x -> 'air') = 'boolean' and jsonb_typeof(v_x -> 'road') = 'boolean';
  end if;
  if not coalesce(v_ok, false) then
    v := v || 'show_carriers must be { sea, air, road }, each true or false'::text;
  end if;

  -- carrier_labels: the owner's names for carriers, ≤ 200. Each { carrier, label }: the carrier as tariffs give it (1–80
  -- characters, no control character; never printed), the label 1–40 characters of letters, digits, spaces and
  -- & . , ' ( ) - with no surrounding space — the same rule as the dashboard and the worker (isCarrierLabel)
  v_x := p -> 'carrier_labels';
  if jsonb_typeof(v_x) is distinct from 'array' then
    v := v || 'carrier_labels must be a list of { carrier, label }'::text;
  elsif jsonb_array_length(v_x) > 200 then
    v := v || 'carrier_labels may name at most 200 carriers'::text;
  else
    for v_e, v_i in select e, ord from jsonb_array_elements(v_x) with ordinality x(e, ord) loop
      v_ref := format('carrier_labels #%s', v_i)
               || case when jsonb_typeof(v_e -> 'carrier') = 'string' then format(' (%s)', left(v_e ->> 'carrier', 80)) else '' end;
      v_ok := false;
      if jsonb_typeof(v_e) = 'object' then
        v_ok := (select array_agg(k order by k collate "C") from jsonb_object_keys(v_e) k) = array['carrier', 'label'];
      end if;
      if not coalesce(v_ok, false) then
        v := v || format('carrier_labels #%s must be { carrier, label }', v_i);
        continue;
      end if;
      if not coalesce(jsonb_typeof(v_e -> 'carrier') = 'string' and length(v_e ->> 'carrier') between 1 and 80
                      and (v_e ->> 'carrier') !~ '[\u0001-\u001f\u007f-\u009f]', false) then
        v := v || format('carrier_labels #%s: the carrier must be 1–80 characters as tariffs give it, without control characters', v_i);
      end if;
      if not coalesce(jsonb_typeof(v_e -> 'label') = 'string' and (v_e ->> 'label') ~ '^[[:alnum:] &.,''()-]{1,40}$'
                      and (v_e ->> 'label') = btrim(v_e ->> 'label', ' '), false) then
        v := v || (v_ref || ': the label must be 1–40 letters, digits, spaces or & . , '' ( ) - (no surrounding space)');
      end if;
    end loop;
    v := v || array(select format('carrier_labels: carrier "%s" is listed %s times', left(e ->> 'carrier', 80), count(*))
                      from jsonb_array_elements(v_x) e where jsonb_typeof(e -> 'carrier') = 'string'
                     group by e ->> 'carrier' having count(*) > 1 order by 1);
  end if;

  -- quote_validity_days: a whole number of days, 1–90
  v_x := p -> 'quote_validity_days';
  v_ok := false;
  if jsonb_typeof(v_x) = 'number' and (v_x #>> '{}') ~ '^[0-9]{1,3}$' then
    v_ok := (v_x #>> '{}')::int between 1 and 90;
  end if;
  if not v_ok then
    v := v || 'quote_validity_days must be a whole number from 1 to 90'::text;
  end if;

  -- margin_rules: the wire shape (core loadMarginRules validates the rest when a quote is priced)
  v_x := p -> 'margin_rules';
  if jsonb_typeof(v_x) is distinct from 'array' then
    v := v || 'margin_rules must be a list of rules'::text;
  elsif jsonb_array_length(v_x) > 500 then
    v := v || 'margin_rules may hold at most 500 rules'::text;
  else
    for v_e, v_i in select e, ord from jsonb_array_elements(v_x) with ordinality x(e, ord) loop
      v_ref := format('margin rule #%s', v_i)
               || case when jsonb_typeof(v_e -> 'id') = 'string' then format(' (%s)', left(v_e ->> 'id', 80)) else '' end;
      if jsonb_typeof(v_e) is distinct from 'object' then
        v := v || (v_ref || ' must be an object');
        continue;
      end if;
      v := v || array(select format('%s: unknown field "%s"', v_ref, left(k, 60)) from jsonb_object_keys(v_e) k where k <> all (c_rule_keys) order by 1);
      if not coalesce(jsonb_typeof(v_e -> 'id') = 'string' and (v_e ->> 'id') ~ '^[A-Za-z0-9._:-]{1,80}$', false) then
        v := v || (v_ref || ': id must be 1–80 letters, digits or . _ : -');
      end if;
      if jsonb_typeof(v_e -> 'match') is distinct from 'object' then
        v := v || (v_ref || ': match must be an object');
      end if;
      if not coalesce(jsonb_typeof(v_e -> 'kind') = 'string' and (v_e ->> 'kind') in ('MARKUP_ON_BUY', 'GROSS_MARGIN', 'FLAT'), false) then
        v := v || (v_ref || ': kind must be MARKUP_ON_BUY, GROSS_MARGIN or FLAT');
      end if;
      if not coalesce(jsonb_typeof(v_e -> 'value') = 'string' and (v_e ->> 'value') ~ '^[0-9]{1,12}(\.[0-9]{1,8})?$', false) then
        v := v || (v_ref || ': value must be a non-negative decimal string');
      end if;
      if v_e ? 'currency' and jsonb_typeof(v_e -> 'currency') is distinct from 'string' then
        v := v || (v_ref || ': currency must be a currency code');
      end if;
      if v_e ? 'min_margin' and jsonb_typeof(v_e -> 'min_margin') is distinct from 'object' then
        v := v || (v_ref || ': min_margin must be { amount, currency }');
      end if;
      if not coalesce(v_e -> 'applies_to' = '"ALL"'::jsonb or jsonb_typeof(v_e -> 'applies_to') = 'array', false) then
        v := v || (v_ref || ': applies_to must be ALL or a list of charge categories');
      end if;
      if not coalesce(jsonb_typeof(v_e -> 'priority') = 'number' and (v_e ->> 'priority') ~ '^-?[0-9]{1,4}$', false) then
        v := v || (v_ref || ': priority must be a whole number');
      end if;
    end loop;
    v := v || array(select format('margin rule id "%s" is used %s times', left(e ->> 'id', 80), count(*))
                      from jsonb_array_elements(v_x) e where jsonb_typeof(e -> 'id') = 'string'
                     group by e ->> 'id' having count(*) > 1 order by 1);
  end if;

  -- fx_source: the ECB reference rates, or the company's manual table (P3a-2 reads it)
  if not coalesce(jsonb_typeof(p -> 'fx_source') = 'string' and (p ->> 'fx_source') in ('ecb', 'manual'), false) then
    v := v || 'fx_source must be ecb or manual'::text;
  end if;

  -- fuel_sources: fuel index series → { source, taxes } (P3a-3 reads it)
  v_x := p -> 'fuel_sources';
  if jsonb_typeof(v_x) is distinct from 'object' then
    v := v || 'fuel_sources must map each fuel index series to its source'::text;
  else
    if (select count(*) from jsonb_object_keys(v_x)) > 50 then
      v := v || 'fuel_sources may name at most 50 series'::text;
    end if;
    for v_k, v_e in select key, value from jsonb_each(v_x) order by key loop
      if v_k !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,59}$' then
        v := v || format('fuel_sources: series "%s" must be 1–60 letters, digits or . _ : - (starting with a letter or digit)', left(v_k, 60));
      end if;
      v_ok := false;
      if jsonb_typeof(v_e) = 'object' then
        v_ok := (select array_agg(k order by k collate "C") from jsonb_object_keys(v_e) k) = array['source', 'taxes']
                and (v_e ->> 'source') in ('eu_weekly_oil_bulletin', 'manual') and jsonb_typeof(v_e -> 'source') = 'string'
                and (v_e ->> 'taxes') in ('with', 'without') and jsonb_typeof(v_e -> 'taxes') = 'string';
      end if;
      if not coalesce(v_ok, false) then
        v := v || format('fuel_sources: series "%s" needs { source: eu_weekly_oil_bulletin | manual, taxes: with | without }', left(v_k, 60));
      end if;
    end loop;
  end if;

  -- llm_caps: USD per call ≤ per day ≤ per month, each > 0 (P3a-5's spend cap reads them)
  v_x := p -> 'llm_caps';
  v_ok := false;
  if jsonb_typeof(v_x) = 'object' and (select array_agg(k order by k collate "C") from jsonb_object_keys(v_x) k) = array['daily_usd', 'monthly_usd', 'per_call_usd']
     and jsonb_typeof(v_x -> 'per_call_usd') = 'number' and jsonb_typeof(v_x -> 'daily_usd') = 'number' and jsonb_typeof(v_x -> 'monthly_usd') = 'number' then
    v_ok := (v_x ->> 'per_call_usd')::numeric > 0 and (v_x ->> 'monthly_usd')::numeric <= 1000000
            and (v_x ->> 'per_call_usd')::numeric <= (v_x ->> 'daily_usd')::numeric
            and (v_x ->> 'daily_usd')::numeric <= (v_x ->> 'monthly_usd')::numeric;
  end if;
  if not coalesce(v_ok, false) then
    v := v || 'llm_caps must be { per_call_usd, daily_usd, monthly_usd }: amounts in USD above 0, per call ≤ per day ≤ per month ≤ 1,000,000'::text;
  end if;

  -- llm_enabled: the kill switch (P3a-5 checks it)
  if jsonb_typeof(p -> 'llm_enabled') is distinct from 'boolean' then
    v := v || 'llm_enabled must be true or false'::text;
  end if;

  -- retention: the policy P3b's purge applies (days 1–3650, years 1–30)
  v_x := p -> 'retention';
  v_ok := false;
  if jsonb_typeof(v_x) = 'object' and (select array_agg(k order by k collate "C") from jsonb_object_keys(v_x) k) = c_retention then
    v_ok := (select bool_and(jsonb_typeof(v_x -> k) = 'number' and (v_x ->> k) ~ '^[0-9]{1,4}$' and (v_x ->> k)::int between 1 and 3650)
               from unnest(array['raw_mail_days', 'non_quote_mail_days', 'pseudonymise_after_days']) k)
            and (select bool_and(jsonb_typeof(v_x -> k) = 'number' and (v_x ->> k) ~ '^[0-9]{1,2}$' and (v_x ->> k)::int between 1 and 30)
                   from unnest(array['receipts_years', 'commercial_years']) k)
            and jsonb_typeof(v_x -> 'archive_of_record') = 'boolean' and jsonb_typeof(v_x -> 'auto_purge') = 'boolean';
  end if;
  if not coalesce(v_ok, false) then
    v := v || ('retention must be { ' || array_to_string(c_retention, ', ') || ' }: days 1–3650, years 1–30, the two flags true or false');
  end if;
  return v;
end;
$$;

-- Every write: valid, a new version (never edited in place, never moved to another tenant), the actor stamped
-- from the session.
create or replace function public.guard_company_settings()
returns trigger
language plpgsql
set search_path = public
as $$
declare v_problems text[];
begin
  if tg_op = 'INSERT' and new.version <> 1 then
    raise exception 'company_settings: a company''s settings start at version 1 (got %)', new.version using errcode = 'check_violation';
  end if;
  if tg_op = 'UPDATE' then
    if new.tenant_id <> old.tenant_id then
      raise exception 'company_settings: a settings row belongs to its tenant for good' using errcode = 'check_violation';
    end if;
    if new.version <> old.version + 1 then
      raise exception 'company_settings: every change is a new version — version % may only become %, not %', old.version, old.version + 1, new.version
        using errcode = 'check_violation';
    end if;
  end if;
  v_problems := public.company_settings_problems(public.company_settings_doc(new));
  if cardinality(v_problems) > 0 then
    raise exception 'company_settings: invalid settings: %', array_to_string(v_problems[1:10], '; ')
      || case when cardinality(v_problems) > 10 then format(' (and %s more)', cardinality(v_problems) - 10) else '' end
      using errcode = 'check_violation';
  end if;
  new.updated_by := auth.uid();
  new.updated_by_email := (select u.email from auth.users u where u.id = auth.uid());
  new.updated_at := clock_timestamp();
  return new;
end;
$$;

create or replace function public.record_company_settings_version()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  insert into public.company_settings_history (tenant_id, version, settings, changed_by, changed_by_email, changed_at)
  values (new.tenant_id, new.version, public.company_settings_doc(new), new.updated_by, new.updated_by_email, new.updated_at);
  return null;
end;
$$;

-- A company's settings row is never deleted, the owner included: it is changed (a new version), never removed.
create or replace function public.company_settings_no_delete()
returns trigger
language plpgsql
as $$
begin
  raise exception 'company_settings: a company''s settings are never deleted — change them instead (a new version)'
    using errcode = 'check_violation';
end;
$$;

create or replace function public.company_settings_history_append_only()
returns trigger
language plpgsql
as $$
begin
  raise exception 'company_settings_history is append-only: every version is kept as it was written (% refused)', lower(tg_op)
    using errcode = 'check_violation';
end;
$$;

drop trigger if exists company_settings_guard on public.company_settings;
create trigger company_settings_guard
  before insert or update on public.company_settings
  for each row execute function public.guard_company_settings();
drop trigger if exists company_settings_versioned on public.company_settings;
create trigger company_settings_versioned
  after insert or update on public.company_settings
  for each row execute function public.record_company_settings_version();
drop trigger if exists company_settings_undeletable on public.company_settings;
create trigger company_settings_undeletable
  before delete on public.company_settings
  for each row execute function public.company_settings_no_delete();
drop trigger if exists company_settings_history_immutable on public.company_settings_history;
create trigger company_settings_history_immutable
  before update or delete on public.company_settings_history
  for each row execute function public.company_settings_history_append_only();
drop trigger if exists company_settings_history_no_truncate on public.company_settings_history;
create trigger company_settings_history_no_truncate
  before truncate on public.company_settings_history
  for each statement execute function public.company_settings_history_append_only();

-- access: every tenant role reads its settings; owners and reviewers read the history; no API role writes
revoke all on table public.company_settings, public.company_settings_history from public, anon, authenticated, service_role;
grant select on table public.company_settings to authenticated, service_role;
grant select on table public.company_settings_history to authenticated;

alter table public.company_settings         enable row level security;
alter table public.company_settings_history enable row level security;

drop policy if exists company_settings_read on public.company_settings;
create policy company_settings_read on public.company_settings for select using (tenant_id = public.auth_tenant_id());
drop policy if exists company_settings_history_read on public.company_settings_history;
create policy company_settings_history_read on public.company_settings_history for select
  using (tenant_id = public.auth_tenant_id() and public.auth_role() in ('owner', 'reviewer'));

-- every tenant that exists now starts from the defaults (= legacyTenantConfig); version 1, by no session
insert into public.company_settings (tenant_id) select t.id from public.tenants t on conflict (tenant_id) do nothing;

-- ── 3. update_company_settings: the owner's act ──────────────────────────────────────────────────
create or replace function public.update_company_settings(p_settings jsonb, p_expected_version int)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid      uuid := auth.uid();
  v_tenant   uuid := public.auth_tenant_id();
  v_role     public.tenant_role := public.auth_role();
  v_problems text[];
  v_old      public.company_settings;
  v_new      public.company_settings;
  v_olddoc   jsonb;
  v_newdoc   jsonb;
  v_changed  text[];
begin
  if v_uid is null then
    raise exception 'update_company_settings: only a signed-in owner can change the company settings' using errcode = 'check_violation';
  end if;
  if v_tenant is null then
    raise exception 'update_company_settings: caller has no tenant' using errcode = 'check_violation';
  end if;
  if v_role is distinct from 'owner' then
    raise exception 'update_company_settings: the % role cannot change the company settings — only the owner can', coalesce(v_role::text, 'unknown')
      using errcode = 'QA403';
  end if;
  if p_expected_version is null then
    raise exception 'update_company_settings: the version the owner edited is required' using errcode = 'check_violation';
  end if;
  v_problems := public.company_settings_problems(p_settings);
  if cardinality(v_problems) > 0 then
    raise exception 'update_company_settings: the settings are invalid: %', array_to_string(v_problems[1:10], '; ')
      || case when cardinality(v_problems) > 10 then format(' (and %s more)', cardinality(v_problems) - 10) else '' end
      using errcode = 'check_violation';
  end if;
  select * into v_old from public.company_settings s where s.tenant_id = v_tenant for update;
  if not found then
    raise exception 'update_company_settings: this company has no settings row yet — the operator creates it (docs/setup/p3a-deploy.md)'
      using errcode = 'check_violation';
  end if;
  if v_old.version <> p_expected_version then
    raise exception 'update_company_settings: the settings changed since you opened them (version % is current, you edited version %) — reload and edit again',
      v_old.version, p_expected_version using errcode = 'QA409';
  end if;
  v_olddoc := public.company_settings_doc(v_old);
  if v_olddoc = p_settings then
    -- nothing changed: no new version, no audit row
    return jsonb_build_object('version', v_old.version, 'changed', '[]'::jsonb, 'settings', v_olddoc);
  end if;

  update public.company_settings s
     set quote_currency      = p_settings ->> 'quote_currency',
         reply_languages     = array(select e from jsonb_array_elements_text(p_settings -> 'reply_languages') with ordinality x(e, ord) order by ord),
         terms_ref           = p_settings ->> 'terms_ref',
         show_carriers       = p_settings -> 'show_carriers',
         carrier_labels      = p_settings -> 'carrier_labels',
         quote_validity_days = (p_settings ->> 'quote_validity_days')::int,
         margin_rules        = p_settings -> 'margin_rules',
         fx_source           = p_settings ->> 'fx_source',
         fuel_sources        = p_settings -> 'fuel_sources',
         llm_caps            = p_settings -> 'llm_caps',
         llm_enabled         = (p_settings ->> 'llm_enabled')::boolean,
         retention           = p_settings -> 'retention',
         version             = v_old.version + 1
   where s.tenant_id = v_tenant
  returning * into v_new;
  v_newdoc := public.company_settings_doc(v_new);
  v_changed := array(select k from jsonb_object_keys(v_newdoc) k where v_newdoc -> k is distinct from v_olddoc -> k order by 1);

  insert into public.audit_log (tenant_id, request_id, event, actor_id, actor_type, actor_uid, actor_email, detail)
  values (v_tenant, null, 'company_settings_updated', v_uid, 'user', v_uid, v_new.updated_by_email,
          jsonb_build_object('version_from', v_old.version, 'version_to', v_new.version, 'changed', to_jsonb(v_changed)));
  return jsonb_build_object('version', v_new.version, 'changed', to_jsonb(v_changed), 'settings', v_newdoc);
end; $$;

-- ── 4. the reviewer's acts need the reviewer or owner role ───────────────────────────────────────
-- approve_request: verbatim from 0031, plus the role check.
create or replace function public.approve_request(p_request_id uuid, p_fingerprint text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := public.auth_tenant_id(); v_role public.tenant_role := public.auth_role(); v_id uuid; v_fp text; v_found boolean;
begin
  if auth.uid() is null then
    raise exception 'approve_request: only an authenticated reviewer can approve' using errcode = 'check_violation';
  end if;
  if v_tenant is null then
    raise exception 'approve_request: caller has no tenant' using errcode = 'check_violation';
  end if;
  -- 0040: approving a reply is a reviewer's or the owner's act; a viewer only reads
  if v_role is distinct from 'reviewer' and v_role is distinct from 'owner' then
    raise exception 'approve_request: the % role cannot approve a reply — approving needs the reviewer or owner role', coalesce(v_role::text, 'unknown')
      using errcode = 'QA403';
  end if;
  if p_fingerprint is null or length(p_fingerprint) = 0 then
    raise exception 'approve_request: an approval must carry the fingerprint of the view the reviewer saw'
      using errcode = 'check_violation';
  end if;

  perform 1 from public.quote_requests q where q.id = p_request_id and q.tenant_id = v_tenant for update;
  v_found := found;
  select public.approval_fingerprint(q) into v_fp
    from public.quote_requests q where q.id = p_request_id and q.tenant_id = v_tenant;
  if v_found and v_fp is distinct from p_fingerprint then
    raise exception 'approve_request: % changed since you viewed it — reload and review it again', p_request_id
      using errcode = 'QA409';
  end if;

  perform set_config('quoteagent.allow_sending', 'on', true);
  update public.quote_requests q
     set status = 'sending'
   where q.id = p_request_id and q.tenant_id = v_tenant and q.status = 'awaiting_review'
     and public.send_to(q) is not null
     and exists (select 1 from public.drafts d where d.request_id = q.id and d.tenant_id = v_tenant)
     and exists (
       select 1 from public.quotes k
        where k.request_id = q.id and k.tenant_id = v_tenant
          and (k.quote_version = 1
               or (jsonb_typeof(k.breakdown_snapshot -> 'options') = 'array'
                   and jsonb_array_length(k.breakdown_snapshot -> 'options') > 0)))
  returning q.id into v_id;
  perform set_config('quoteagent.allow_sending', 'off', true);
  if v_id is null then
    raise exception 'approve_request: % is not approvable by caller (wrong tenant, not awaiting_review, no draft, no readable quote, or no valid recipient)', p_request_id
      using errcode = 'check_violation';
  end if;
  return v_id;
end; $$;

-- activate_rate_import: verbatim from 0039, plus the role check.
create or replace function public.activate_rate_import(p_import_id uuid, p_acknowledged_warning_codes text[], p_reviewer_valid_to date default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid      uuid := auth.uid();
  v_tenant   uuid := public.auth_tenant_id();
  v_role     public.tenant_role := public.auth_role();
  v_now      timestamptz := clock_timestamp();
  v_email    text;
  v_mapping  text;
  v_imp      public.rate_imports;
  v_blocking text[];
  v_warn     text[];
  v_missing  text[];
  v_t        jsonb;
  v_tid      text;
  v_ver      text;
  v_from     date;
  v_to       date;
  v_line     text;
  v_ldate    text;
  v_fill     jsonb;
  v_chash    text;
  -- the checked tariffs, in import order, before anything is written
  v_tariffs  jsonb[] := '{}';
  v_froms    date[] := '{}';
  v_tos      date[] := '{}';
  v_fills    jsonb[] := '{}';   -- per tariff: the line ids the reviewer's date filled, or null (its end is the sheet's)
  v_chashes  text[] := '{}';    -- per tariff: its canonical_hash, or null when the reviewer's date filled it
  v_i        int;
  v_new      uuid;
  v_hash     text;
  v_sprov    jsonb;
  v_ids      text[] := '{}';
  v_fromby   jsonb := '{}';    -- tariff id → its new valid_from
  v_import_from date;          -- the earliest valid_from of the import's tariffs
  v_prov     jsonb := '{}';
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
  -- 0040: activating is a reviewer's or the owner's act; a viewer only reads
  if v_role is distinct from 'reviewer' and v_role is distinct from 'owner' then
    raise exception 'activate_rate_import: the % role cannot activate an import — activating needs the reviewer or owner role', coalesce(v_role::text, 'unknown')
      using errcode = 'QA403';
  end if;
  -- one activation of a mapping at a time (review L3): the lock is taken before the import's state is read
  -- and held until the transaction ends, so a second activation of the mapping waits and then sees the first
  select i.mapping_id into v_mapping from public.rate_imports i where i.id = p_import_id and i.tenant_id = v_tenant;
  if not found then
    raise exception 'activate_rate_import: % is not an import of the caller''s tenant', p_import_id using errcode = 'check_violation';
  end if;
  perform pg_advisory_xact_lock(public.rate_activation_lock_key(v_tenant, v_mapping));
  select * into v_imp from public.rate_imports i where i.id = p_import_id and i.tenant_id = v_tenant for update;
  -- idempotent: the first activation stands, and is returned as it was
  if v_imp.status in ('activated', 'superseded') then
    return v_imp.activation;
  end if;
  if v_imp.status not in ('ready', 'blocked') then
    raise exception 'activate_rate_import: % is %, not activatable', p_import_id, v_imp.status using errcode = 'check_violation';
  end if;

  -- blocking issues: the reviewer's end date resolves INGEST_UFN and nothing else
  v_blocking := array(select distinct i ->> 'code' from jsonb_array_elements(v_imp.issues) i
                       where i ->> 'severity' is distinct from 'warn' order by 1);
  if p_reviewer_valid_to is not null then
    if not ('INGEST_UFN' = any (v_blocking)) then
      raise exception 'activate_rate_import: a reviewer end date resolves INGEST_UFN only; % has no INGEST_UFN to resolve', p_import_id
        using errcode = 'check_violation';
    end if;
    v_blocking := array_remove(v_blocking, 'INGEST_UFN');
  end if;
  if cardinality(v_blocking) > 0 then
    raise exception 'activate_rate_import: % is blocked by %', p_import_id, array_to_string(v_blocking, ', ')
      || case when 'INGEST_UFN' = any (v_blocking) then ' (INGEST_UFN needs the reviewer''s end date)' else '' end
      using errcode = 'check_violation';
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
  -- the diff was computed against the mapping's active set named in its base (an import of 0038 has none:
  -- an empty set); this activation supersedes the set as it is now, so a changed one makes the diff stale
  if public.rate_mapping_active_set(v_tenant, v_imp.mapping_id) is distinct from coalesce(v_imp.diff_base -> 'snapshots', '[]'::jsonb) then
    raise exception 'activate_rate_import: the active snapshots of mapping % changed after import % was created, so its diff base is stale — re-run the import so its diff is current',
      v_imp.mapping_id, p_import_id using errcode = 'QA409';
  end if;
  -- … and it supersedes the active snapshot of each of its tariff ids, whatever the mapping: one activated
  -- again, through another mapping, after the import was created makes the diff stale too
  if exists (select 1 from public.tariff_snapshots s
              where s.tenant_id = v_tenant and s.status = 'active' and s.activated_at > v_imp.created_at
                and s.tariff_id in (select t ->> 'id' from jsonb_array_elements(v_imp.tariffs) t)) then
    raise exception 'activate_rate_import: a tariff of % was activated again after this import was created, through another mapping than % — re-run the import so its diff is current',
      p_import_id, v_imp.mapping_id using errcode = 'QA409';
  end if;

  -- ── every tariff is checked (and an open-ended one filled) before anything is written ──
  for v_t in select e.value from jsonb_array_elements(v_imp.tariffs) with ordinality e order by e.ordinality loop
    v_tid := v_t ->> 'id';
    v_ver := v_t ->> 'version';
    v_from := (v_t ->> 'valid_from')::date;
    v_fill := null;
    -- the receipt hash travels on the snapshot row, not in the tariff (loadTariff refuses unknown keys)
    v_chash := case when jsonb_typeof(v_t -> 'canonical_hash') = 'string' then v_t ->> 'canonical_hash' end;
    v_t := v_t - 'canonical_hash';
    if v_t ->> 'valid_to' is null then
      -- INGEST_UFN: the reviewer's date ends the tariff and every line of it that has no end
      if p_reviewer_valid_to is null then
        raise exception 'activate_rate_import: tariff % states no end date (INGEST_UFN) — the reviewer must give one', v_tid using errcode = 'check_violation';
      end if;
      if p_reviewer_valid_to < v_from then
        raise exception 'activate_rate_import: the reviewer end date % is before tariff %''s valid_from % — the tariff would end before it starts',
          p_reviewer_valid_to, v_tid, v_from using errcode = 'check_violation';
      end if;
      if p_reviewer_valid_to > v_from + 400 then
        raise exception 'activate_rate_import: the reviewer end date % is more than 400 days after tariff %''s valid_from %', p_reviewer_valid_to, v_tid, v_from
          using errcode = 'check_violation';
      end if;
      select l ->> 'id', l ->> 'valid_to' into v_line, v_ldate
        from jsonb_array_elements(v_t -> 'lines') l
       where (l ->> 'valid_to')::date > p_reviewer_valid_to
       limit 1;
      if found then
        raise exception 'activate_rate_import: line % of tariff % ends (%) after the reviewer end date % — the line would outlast its tariff',
          v_line, v_tid, v_ldate, p_reviewer_valid_to using errcode = 'check_violation';
      end if;
      select l ->> 'id', coalesce(l ->> 'valid_from', v_t ->> 'valid_from') into v_line, v_ldate
        from jsonb_array_elements(v_t -> 'lines') l
       where l ->> 'valid_to' is null and coalesce(l ->> 'valid_from', v_t ->> 'valid_from')::date > p_reviewer_valid_to
       limit 1;
      if found then
        raise exception 'activate_rate_import: line % of tariff % starts (%) after the reviewer end date % — the line would end before it starts',
          v_line, v_tid, v_ldate, p_reviewer_valid_to using errcode = 'check_violation';
      end if;
      v_fill := (select coalesce(jsonb_agg(l ->> 'id' order by e.ord), '[]'::jsonb)
                   from jsonb_array_elements(v_t -> 'lines') with ordinality e(l, ord) where l ->> 'valid_to' is null);
      v_t := jsonb_set(v_t, '{valid_to}', to_jsonb(p_reviewer_valid_to::text));
      v_t := jsonb_set(v_t, '{lines}', (select jsonb_agg(case when l ->> 'valid_to' is null
                                                              then l || jsonb_build_object('valid_to', p_reviewer_valid_to::text) else l end order by e.ord)
                                          from jsonb_array_elements(v_t -> 'lines') with ordinality e(l, ord)));
      -- the filled tariff is not the one the producer hashed (it had no end): no canonical_hash (ASSUMPTIONS N19)
      v_chash := null;
    elsif v_chash is null then
      raise exception 'activate_rate_import: tariff % of % carries no canonical_hash (loadTariff''s content hash, which quote receipts name) — re-run the import',
        v_tid, p_import_id using errcode = 'check_violation';
    end if;
    v_to := (v_t ->> 'valid_to')::date;
    if v_to < v_from then
      raise exception 'activate_rate_import: tariff % would end (%) before it starts (%)', v_tid, v_to, v_from using errcode = 'check_violation';
    end if;
    if exists (select 1 from public.tariff_snapshots s where s.tenant_id = v_tenant and s.tariff_id = v_tid and s.version = v_ver) then
      raise exception 'activate_rate_import: tariff % version % was already activated — a new snapshot needs a new version', v_tid, v_ver
        using errcode = 'check_violation';
    end if;
    v_tariffs := v_tariffs || v_t;
    v_froms := v_froms || v_from;
    v_tos := v_tos || v_to;
    v_fills := v_fills || v_fill;
    v_chashes := v_chashes || v_chash;
    v_ids := v_ids || v_tid;
    v_fromby := v_fromby || jsonb_build_object(v_tid, v_from);
  end loop;
  v_import_from := (select min(f) from unnest(v_froms) f);
  if p_reviewer_valid_to is not null and not exists (select 1 from unnest(v_fills) f where f is not null) then
    raise exception 'activate_rate_import: no tariff of % is open-ended, so a reviewer end date would fill nothing — re-run the import', p_import_id
      using errcode = 'check_violation';
  end if;
  -- the provenance's line entries, by tariff id (one pass: an import holds up to 50 × 5000 lines)
  if jsonb_typeof(v_imp.provenance -> 'lines') = 'array' then
    v_prov := (select coalesce(jsonb_object_agg(g.tid, g.lines), '{}'::jsonb)
                 from (select p ->> 'tariff_id' as tid, jsonb_agg(p order by e.ord) as lines
                         from jsonb_array_elements(v_imp.provenance -> 'lines') with ordinality e(p, ord) group by 1) g);
  end if;

  -- ── the writes ──
  v_email := (select u.email from auth.users u where u.id = v_uid);
  perform set_config('quoteagent.allow_rate_activation', 'on', true);
  -- supersede, in one step, every active snapshot of the tenant that has one of the import's tariff ids
  -- (from that tariff's new valid_from) or came from an import of the same mapping id, any version — the
  -- supplier's previous sheet: a tariff dropped from the new sheet or renamed is retired, from the new
  -- import's earliest valid_from, rather than left live
  with sup as (
    update public.tariff_snapshots s
       set status = 'superseded', superseded_at = v_now, superseded_by_import = v_imp.id,
           superseded_from = coalesce((v_fromby ->> s.tariff_id)::date, v_import_from)
     where s.tenant_id = v_tenant and s.status = 'active'
       and (s.tariff_id = any (v_ids)
            or s.import_id in (select i.id from public.rate_imports i where i.tenant_id = v_tenant and i.mapping_id = v_imp.mapping_id))
    returning s.id, s.tariff_id, s.version, s.import_id, s.superseded_from)
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', sup.id, 'tariff_id', sup.tariff_id, 'version', sup.version, 'import_id', sup.import_id, 'superseded_from', sup.superseded_from,
           'cause', case when sup.tariff_id = any (v_ids) then 'same tariff id' else 'not in the new sheet of mapping ' || v_imp.mapping_id end)
         order by sup.tariff_id), '[]'::jsonb)
    into v_sup from sup;
  for v_i in 1 .. cardinality(v_tariffs) loop
    v_t := v_tariffs[v_i];
    v_tid := v_t ->> 'id';
    v_ver := v_t ->> 'version';
    v_from := v_froms[v_i];
    v_to := v_tos[v_i];
    v_new := gen_random_uuid();
    v_sprov := case when jsonb_typeof(v_imp.provenance -> 'lines') = 'array'
                    then jsonb_set(v_imp.provenance, '{lines}', coalesce(v_prov -> v_tid, '[]'::jsonb))
                    else v_imp.provenance end;
    if v_fills[v_i] is not null then
      v_sprov := v_sprov || jsonb_build_object('reviewer', jsonb_build_object(
        'valid_to', p_reviewer_valid_to, 'by', v_uid, 'by_email', v_email, 'at', v_now, 'lines', v_fills[v_i]));
    end if;
    insert into public.tariff_snapshots (id, tenant_id, import_id, tariff_id, version, modes, tariff, valid_from, valid_to,
                                         status, activated_by, activated_by_email, activated_at, provenance, reviewer_valid_to, canonical_hash)
    values (v_new, v_tenant, v_imp.id, v_tid, v_ver,
            array(select distinct l ->> 'mode' from jsonb_array_elements(v_t -> 'lines') l order by 1),
            v_t, v_from, v_to, 'active', v_uid, v_email, v_now, v_sprov,
            case when v_fills[v_i] is not null then p_reviewer_valid_to end, v_chashes[v_i])
    returning content_hash into v_hash;
    v_snaps := v_snaps || jsonb_build_object('id', v_new, 'tariff_id', v_tid, 'version', v_ver, 'content_hash', v_hash,
                                             'canonical_hash', v_chashes[v_i], 'valid_from', v_from, 'valid_to', v_to,
                                             'reviewer_valid_to', case when v_fills[v_i] is not null then p_reviewer_valid_to end);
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

-- reject_rate_import: verbatim from 0036, plus the role check.
create or replace function public.reject_rate_import(p_import_id uuid, p_reason text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid    uuid := auth.uid();
  v_tenant uuid := public.auth_tenant_id();
  v_role   public.tenant_role := public.auth_role();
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
  -- 0040: rejecting is a reviewer's or the owner's act; a viewer only reads
  if v_role is distinct from 'reviewer' and v_role is distinct from 'owner' then
    raise exception 'reject_rate_import: the % role cannot reject an import — rejecting needs the reviewer or owner role', coalesce(v_role::text, 'unknown')
      using errcode = 'QA403';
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

-- requeue_request: verbatim from 0028, plus the role check (re-running calls the model again).
create or replace function public.requeue_request(p_request_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := public.auth_tenant_id(); v_role public.tenant_role := public.auth_role(); v_id uuid;
begin
  if v_tenant is null then
    raise exception 'requeue_request: caller has no tenant' using errcode = 'check_violation';
  end if;
  -- 0040: re-running is a reviewer's or the owner's act; a viewer only reads
  if v_role is distinct from 'reviewer' and v_role is distinct from 'owner' then
    raise exception 'requeue_request: the % role cannot re-run a request — re-running needs the reviewer or owner role', coalesce(v_role::text, 'unknown')
      using errcode = 'QA403';
  end if;
  update public.quote_requests q
     set status = 'received', escalation_reason = null, injection_flag = false, archived_at = null,
         send_claimed_at = null, outcome_detail = null, claim_owner = null, claimed_at = null,
         requeue_generation = requeue_generation + 1
   where q.id = p_request_id and q.tenant_id = v_tenant and q.status in ('escalated','error')
     and not exists (select 1 from public.audit_log a
                      where a.request_id = q.id and a.event = 'transition'
                        and a.detail->>'to' = 'sending' and a.actor_type = 'user')
     and not exists (select 1 from public.drafts d where d.request_id = q.id and d.sent_at is not null)
  returning q.id into v_id;
  if not found then
    raise exception 'requeue_request: % not re-runnable (wrong tenant, not escalated/error, or it was approved — approval evidence is kept)', p_request_id
      using errcode = 'check_violation';
  end if;
  delete from public.quotes where request_id = p_request_id and tenant_id = v_tenant;
  delete from public.drafts where request_id = p_request_id and tenant_id = v_tenant;
  delete from public.quote_internals where request_id = p_request_id and tenant_id = v_tenant;
  return v_id;
end; $$;

-- archive_request: verbatim from 0011, plus the role check.
create or replace function public.archive_request(p_request_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := public.auth_tenant_id(); v_role public.tenant_role := public.auth_role(); v_id uuid;
begin
  if v_tenant is null then
    raise exception 'archive_request: caller has no tenant' using errcode = 'check_violation';
  end if;
  -- 0040: archiving is a reviewer's or the owner's act; a viewer only reads
  if v_role is distinct from 'reviewer' and v_role is distinct from 'owner' then
    raise exception 'archive_request: the % role cannot archive a request — archiving needs the reviewer or owner role', coalesce(v_role::text, 'unknown')
      using errcode = 'QA403';
  end if;
  update public.quote_requests
     set archived_at = now()
   where id = p_request_id and tenant_id = v_tenant
     and archived_at is null and status in ('sent','escalated','error')
  returning id into v_id;
  if not found then
    raise exception 'archive_request: % not archivable (wrong tenant, already archived, or not terminal)', p_request_id
      using errcode = 'check_violation';
  end if;
  return v_id;
end; $$;

-- unarchive_request: verbatim from 0011, plus the role check.
create or replace function public.unarchive_request(p_request_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := public.auth_tenant_id(); v_role public.tenant_role := public.auth_role(); v_id uuid;
begin
  if v_tenant is null then
    raise exception 'unarchive_request: caller has no tenant' using errcode = 'check_violation';
  end if;
  -- 0040: restoring is a reviewer's or the owner's act; a viewer only reads
  if v_role is distinct from 'reviewer' and v_role is distinct from 'owner' then
    raise exception 'unarchive_request: the % role cannot restore a request — restoring needs the reviewer or owner role', coalesce(v_role::text, 'unknown')
      using errcode = 'QA403';
  end if;
  update public.quote_requests
     set archived_at = null
   where id = p_request_id and tenant_id = v_tenant and archived_at is not null
  returning id into v_id;
  if not found then
    raise exception 'unarchive_request: % not un-archivable (wrong tenant or not archived)', p_request_id
      using errcode = 'check_violation';
  end if;
  return v_id;
end; $$;

-- ── grants (lint: hardening_function_privileges.sql) ──────────────────────────────────────────────
revoke all on function public.auth_role() from public, anon, service_role;
grant execute on function public.auth_role() to authenticated;
revoke all on function public.company_settings_doc(public.company_settings) from public, anon, authenticated, service_role;
revoke all on function public.company_settings_problems(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.guard_company_settings() from public, anon, authenticated, service_role;
revoke all on function public.record_company_settings_version() from public, anon, authenticated, service_role;
revoke all on function public.company_settings_history_append_only() from public, anon, authenticated, service_role;
revoke all on function public.company_settings_no_delete() from public, anon, authenticated, service_role;
revoke all on function public.audit_profile_role_change() from public, anon, authenticated, service_role;
revoke all on function public.update_company_settings(jsonb, int) from public, anon, service_role;
grant execute on function public.update_company_settings(jsonb, int) to authenticated;
revoke all on function public.approve_request(uuid, text) from public, anon, service_role;
grant execute on function public.approve_request(uuid, text) to authenticated;
revoke all on function public.activate_rate_import(uuid, text[], date) from public, anon, service_role;
grant execute on function public.activate_rate_import(uuid, text[], date) to authenticated;
revoke all on function public.reject_rate_import(uuid, text) from public, anon, service_role;
grant execute on function public.reject_rate_import(uuid, text) to authenticated;
revoke all on function public.requeue_request(uuid) from public, anon, service_role;
grant execute on function public.requeue_request(uuid) to authenticated;
revoke all on function public.archive_request(uuid) from public, anon, service_role;
grant execute on function public.archive_request(uuid) to authenticated;
revoke all on function public.unarchive_request(uuid) from public, anon, service_role;
grant execute on function public.unarchive_request(uuid) to authenticated;
