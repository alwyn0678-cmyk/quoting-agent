-- 0030 — review R2 #7: sequences are not browser-usable; the grant lint covers RLS and sequences.
-- Supabase's default privileges grant SELECT/UPDATE/USAGE on every new public sequence to anon and
-- authenticated, so audit_log_seq_seq (the audit_log.seq identity, 0024) was usable by the browser
-- roles: they could burn or read the audit ordering counter. Nothing in the browser path needs a
-- sequence. Revoke them, and stop new sequences created by postgres inheriting the grant.
-- (supabase_admin's defaults are platform-managed and still grant them — as for tables/functions,
-- hardening_table_privileges.sql therefore matrix-checks every public sequence.)
-- service_role keeps its sequence privileges (declared in the matrix).
-- Proof: supabase/tests/hardening_table_privileges.sql (§1b RLS enabled/forced, §1c sequences).
revoke all on all sequences in schema public from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
