-- Function-privilege lint: every function in `public` (excluding extension members) must match an
-- explicit EXECUTE matrix. Supabase's default privileges grant EXECUTE on every NEW public function
-- directly to anon + authenticated, and `revoke ... from public` does NOT remove those direct
-- grants — so a SECURITY DEFINER worker RPC would be callable with the browser's public anon key.
-- A function missing from the matrix fails this test, forcing an explicit decision for each new one.
do $$
declare
  r record;
  expected record;
  v_fail text := '';
begin
  create temp table expected_exec (fn text primary key, anon boolean, authn boolean, svc boolean) on commit drop;
  insert into expected_exec values
    -- RLS helper: evaluated inside policies for every role.
    ('auth_tenant_id',           true,  true,  true),
    -- RLS helper (0040): the caller's role, evaluated inside the history policy and the role-gated RPCs.
    ('auth_role',                false, true,  false),
    -- trigger function: never called directly.
    ('enforce_sent_via_approve', false, false, false),
    ('log_request_transition',   false, false, false),
    ('clear_extraction_on_requeue', false, false, false),
    ('freeze_approved_draft',    false, false, false),
    ('freeze_approved_quote',    false, false, false),
    ('freeze_approved_internals', false, false, false),
    ('guard_request_delete',     false, false, false),
    ('audit_log_append_only',    false, false, false),
    ('guard_rate_mapping',       false, false, false),
    ('guard_rate_import',        false, false, false),
    ('guard_tariff_snapshot',    false, false, false),
    ('guard_company_settings',   false, false, false),
    ('record_company_settings_version', false, false, false),
    ('company_settings_history_append_only', false, false, false),
    ('company_settings_no_delete', false, false, false),
    ('audit_profile_role_change', false, false, false),
    -- human reviewer actions: authenticated users only (a worker must never approve or requeue); approve,
    -- activate and reject also need the reviewer or owner role (0040, checked inside each RPC).
    ('approve_request',          false, true,  false),
    -- dashboard computed columns (0031): the parsed recipient and the approval fingerprint of a view.
    ('send_to',                  false, true,  false),
    ('approval_fingerprint',     false, true,  false),
    ('archive_request',          false, true,  false),
    ('unarchive_request',        false, true,  false),
    ('requeue_request',          false, true,  false),
    -- rate ingestion (0036): activating or rejecting an import is a reviewer's act (auth.uid() required).
    ('activate_rate_import',     false, true,  false),
    ('reject_rate_import',       false, true,  false),
    -- company settings (0040): changing them is an owner's act (the RPC checks the role; auth.uid() required).
    ('update_company_settings',  false, true,  false),
    -- the computed columns over rate_imports (0037): since 0042 internal to the rate read RPCs — no API role.
    ('import_blocking_count',    false, false, false),
    ('import_warning_count',     false, false, false),
    ('import_tariff_heads',      false, false, false),
    -- browser reads (0042): the rate pages' imports, report (diff with server-side Δ%, coverage, supersession) and
    -- snapshots — SECURITY DEFINER, tenant-scoped and role-checked inside; never an amount (dash_rate_reads.sql).
    ('rate_import_list',         false, true,  false),
    ('rate_import_report',       false, true,  false),
    ('rate_snapshot_list',       false, true,  false),
    ('rate_imports_pending',     false, true,  false),
    -- (0042) internal to those reads: which text, cells and changes may be shown — no API role.
    ('rate_safe_text',           false, false, false),
    ('rate_cell_ref',            false, false, false),
    ('rate_count',               false, false, false),
    ('rate_diff_change',         false, false, false),
    ('rate_diff_row',            false, false, false),
    ('rate_snapshot_json',       false, false, false),
    -- (0042) the activation record's hash-free copy (return value and audit row), the list summary's row and its trigger.
    ('rate_activation_public',   false, false, false),
    ('rate_import_summary_row',  false, false, false),
    ('rate_import_summarise',    false, false, false),
    -- browser read: tenant usage totals (SECURITY INVOKER; service_role would see every tenant).
    ('usage_summary',            false, true,  false),
    -- browser read (0041): a request's receipt provenance and run counts from quote_internals — SECURITY DEFINER,
    -- tenant-scoped and role-checked inside; provenance only, never an amount (dash_request_provenance.sql).
    ('request_provenance',       false, true,  false),
    -- (0041) internal to request_provenance: which source references may be shown — no API role.
    ('provenance_source_ref',    false, false, false),
    -- browser read (0043): the Overview's aggregates (counts, medians, AI spend) for the caller's own tenant — SECURITY
    -- DEFINER, role-checked inside; no address, body or quote amount (dash_overview_kpis.sql).
    ('overview_kpis',            false, true,  false),
    -- (0043) its body: takes any tenant, so no API role — only the guarded wrapper runs it (as its owner).
    ('overview_kpis_at',         false, false, false),
    -- (0043) the company time zone: the one rule, and 0040's check for the other twelve settings — internal, no API role.
    ('company_time_zone_ok',     false, false, false),
    ('company_settings_problems_0040', false, false, false),
    -- browser reads (0044): the customers list, a customer's page and the ⌘K search, for the caller's own company — SECURITY
    -- DEFINER, role-checked inside; allowlisted keys, no buy amount, margin or cost (dash_customers_search.sql).
    ('customer_list',            false, true,  false),
    ('customer_detail',          false, true,  false),
    ('dashboard_search',         false, true,  false),
    -- (0044) the rules behind request_search and the reads (pure: they read nothing), the row they derive and the
    -- trigger that keeps request_search (it runs as its owner, so the worker needs no grant) — no API role.
    ('search_fold',              false, false, false),
    ('sender_spelling',          false, false, false),
    ('customer_address',         false, false, false),
    ('customer_key',             false, false, false),
    ('customer_mailbox',         false, false, false),
    ('lane_end',                 false, false, false),
    ('request_lane',             false, false, false),
    ('request_mode',             false, false, false),
    ('request_route_text',       false, false, false),
    ('request_company',          false, false, false),
    ('request_search_text',      false, false, false),
    ('request_search_row',       false, false, false),
    ('request_search_sync',      false, false, false),
    ('request_search_put',       false, false, false),
    -- (0044) internal to the three reads: no API role.
    ('customer_name',            false, false, false),
    ('customer_summary',         false, false, false),
    ('draft_language',           false, false, false),
    ('search_like',              false, false, false),
    ('search_snippet',           false, false, false),
    ('search_hit',               false, false, false),
    -- (0045) the team, invitations, alerts and activity — the owner's acts and every member's reads, for the caller's own
    -- company: SECURITY DEFINER, role-checked inside (dash_members_invitations.sql, dash_alerts_activity.sql).
    ('revoke_invitation',        false, true,  false),
    ('set_member_role',          false, true,  false),
    ('remove_member',            false, true,  false),
    ('restore_member',           false, true,  false),
    ('team_overview',            false, true,  false),
    ('dashboard_alerts',         false, true,  false),
    ('activity_feed',            false, true,  false),
    -- (0045) internal: the rules and helpers inside those RPCs, the alerts' body (it takes any company), the triggers that
    -- bind an invited account and audit a removal (they run as their owner), and 0043's settings check kept by name.
    ('invitation_email',         false, false, false),
    ('invitation_result',        false, false, false),
    ('team_owner',               false, false, false),
    ('invitation_sender',        false, false, false),
    ('invitation_send_allowed',  false, false, false),
    ('team_member',              false, false, false),
    ('other_owners',             false, false, false),
    ('accept_invited_user',      false, false, false),
    ('audit_profile_access_change', false, false, false),
    ('dashboard_alerts_at',      false, false, false),
    ('activity_kinds',           false, false, false),
    ('activity_kind',            false, false, false),
    ('activity_member',          false, false, false),
    ('activity_detail',          false, false, false),
    ('company_settings_problems_0043', false, false, false),
    ('team_owner_of',            false, false, false),
    ('invitation_account',       false, false, false),
    ('invitation_kill_link',     false, false, false),
    ('invitation_address_free',  false, false, false),
    ('display_text',             false, false, false),
    -- (0045) creating, renewing and recording an invitation: ONLY the invite-member Edge Function (service_role), with the
    -- uid Auth confirmed for the owner's token — never a browser role, so no invitation exists without its email.
    ('begin_invitation_as',      false, false, true),
    ('resend_invitation_as',     false, false, true),
    ('invitation_sent_as',       false, false, true),
    ('invitation_abort_as',      false, false, true),
    -- trusted worker RPCs (service_role only).
    ('persist_run_outcome',      false, false, true),
    ('advance_poll_cursor',      false, false, true),
    ('claim_for_send',           false, false, true),
    ('finalize_send',            false, false, true),
    ('match_knowledge',          false, false, true),
    ('claim_request',            false, false, true),
    ('mark_run_error',           false, false, true),
    ('get_rate_card',            false, false, true),
    -- rate ingestion (0036): the CLI/worker stores an import; the worker reads the effective snapshots.
    -- create_rate_import has three overloads (0036's and 0038's, kept working, and 0039's with the diff
    -- base); the loop below checks every overload against this row, and the signature check after it pins them.
    ('create_rate_import',       false, false, true),
    ('get_tariff_snapshots',     false, false, true),
    -- rate ingestion (0039): the CLI reads the mapping's active set to diff a new sheet against it.
    ('get_mapping_active_snapshots', false, false, true),
    -- rate ingestion (0039): internal to create_rate_import / activate_rate_import (SECURITY DEFINER): no API role.
    ('rate_mapping_active_set',  false, false, false),
    ('rate_activation_lock_key', false, false, false),
    -- company settings (0040): internal to its trigger and update_company_settings (SECURITY DEFINER): no API role.
    ('company_settings_doc',     false, false, false),
    ('company_settings_problems', false, false, false);

  for r in
    select p.oid, p.proname
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  loop
    select * into expected from expected_exec where fn = r.proname;
    if not found then
      v_fail := v_fail || format(E'\n  %s: not in the privilege matrix', r.proname);
      continue;
    end if;
    if has_function_privilege('anon', r.oid, 'EXECUTE') is distinct from expected.anon
       or has_function_privilege('authenticated', r.oid, 'EXECUTE') is distinct from expected.authn
       or has_function_privilege('service_role', r.oid, 'EXECUTE') is distinct from expected.svc then
      v_fail := v_fail || format(E'\n  %s: anon=%s authenticated=%s service_role=%s (expected %s/%s/%s)',
        r.proname,
        has_function_privilege('anon', r.oid, 'EXECUTE'),
        has_function_privilege('authenticated', r.oid, 'EXECUTE'),
        has_function_privilege('service_role', r.oid, 'EXECUTE'),
        expected.anon, expected.authn, expected.svc);
    end if;
  end loop;

  -- Overloads: create_rate_import is exactly 0036's 12-argument signature, 0038's with p_provenance and
  -- 0039's with p_diff_base.
  if to_regprocedure('public.create_rate_import(uuid, text, text, text, int, jsonb, text, jsonb, jsonb, jsonb, jsonb, text)') is null
     or to_regprocedure('public.create_rate_import(uuid, text, text, text, int, jsonb, text, jsonb, jsonb, jsonb, jsonb, text, jsonb)') is null
     or to_regprocedure('public.create_rate_import(uuid, text, text, text, int, jsonb, text, jsonb, jsonb, jsonb, jsonb, text, jsonb, jsonb)') is null
     or (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.proname = 'create_rate_import') <> 3 then
    v_fail := v_fail || E'\n  create_rate_import: expected exactly the 0036 (12-argument), 0038 (13-argument, provenance) and 0039 (14-argument, diff base) signatures';
  end if;

  -- Every application function must be owned by postgres (the migration role whose default
  -- privileges 0017/0018 harden) — a function created by another role would inherit that role's
  -- defaults, which may grant anon/authenticated.
  for r in
    select p.proname, pg_get_userbyid(p.proowner) as owner
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
       and pg_get_userbyid(p.proowner) <> 'postgres'
  loop
    v_fail := v_fail || format(E'\n  %s: owned by %s (expected postgres)', r.proname, r.owner);
  end loop;

  -- postgres's default privileges in public must grant EXECUTE to no API role.
  if exists (
    select 1 from pg_default_acl d join pg_namespace n on n.oid = d.defaclnamespace,
           aclexplode(d.defaclacl) a
     where d.defaclrole = 'postgres'::regrole and n.nspname = 'public' and d.defaclobjtype = 'f'
       and a.privilege_type = 'EXECUTE'
       and a.grantee in (0, 'anon'::regrole, 'authenticated'::regrole, 'service_role'::regrole)
  ) then
    v_fail := v_fail || E'\n  default privileges: postgres still grants EXECUTE on new public functions to an API role';
  end if;

  if v_fail <> '' then
    raise exception 'FUNCTION-PRIVILEGES FAIL:%', v_fail;
  end if;
end $$;
select 'PASS: function privileges match the matrix' as result;
