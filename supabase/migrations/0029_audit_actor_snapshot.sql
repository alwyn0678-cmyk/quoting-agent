-- 0029 — review R2 #6: who approved survives the approver's account deletion.
-- audit_log.actor_id references auth.users ON DELETE SET NULL (0019, kept as is: the link stays a real
-- foreign key), so deleting a reviewer's account erased WHO approved a send — actor_type ('user',
-- 0020) only kept THAT a human did. Every attributed audit row now also snapshots the actor's id and
-- email at write time (actor_uid, actor_email: plain columns, no foreign key). Audit rows become
-- immutable for every role, the owner included, except the two foreign-key actions: actor_id → NULL
-- (account deleted) and request_id → NULL (owner purge of a request, 0027).
-- Proof: supabase/tests/review_r2_actor_snapshot.sql.

alter table public.audit_log add column if not exists actor_uid uuid;
alter table public.audit_log add column if not exists actor_email text;

-- backfill what is still known (rows whose account was already deleted cannot be recovered)
update public.audit_log a
   set actor_uid = a.actor_id, actor_email = u.email
  from auth.users u
 where a.actor_id is not null and u.id = a.actor_id and a.actor_uid is null;

-- log_request_transition: verbatim from 0020, plus the snapshot
create or replace function public.log_request_transition()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_type  text := case when auth.uid() is null then 'system' else 'user' end;
  v_email text := (select u.email from auth.users u where u.id = auth.uid());
begin
  if new.status is distinct from old.status then
    insert into public.audit_log (tenant_id, request_id, event, actor_id, actor_type, actor_uid, actor_email, detail)
    values (new.tenant_id, new.id, 'transition', v_actor, v_type, v_actor, v_email,
            jsonb_build_object('from', old.status, 'to', new.status, 'reason', new.escalation_reason));
  end if;
  if old.archived_at is null and new.archived_at is not null then
    insert into public.audit_log (tenant_id, request_id, event, actor_id, actor_type, actor_uid, actor_email)
    values (new.tenant_id, new.id, 'archived', v_actor, v_type, v_actor, v_email);
  elsif old.archived_at is not null and new.archived_at is null then
    insert into public.audit_log (tenant_id, request_id, event, actor_id, actor_type, actor_uid, actor_email)
    values (new.tenant_id, new.id, 'unarchived', v_actor, v_type, v_actor, v_email);
  end if;
  return new;
end;
$$;
revoke all on function public.log_request_transition() from public, anon, authenticated, service_role;

-- audit rows are immutable; only the foreign keys' SET NULL actions may touch a row
create or replace function public.audit_log_append_only()
returns trigger
language plpgsql
as $$
declare v_rest public.audit_log;
begin
  v_rest := new;
  if new.actor_id is null then v_rest.actor_id := old.actor_id; end if;
  if new.request_id is null then v_rest.request_id := old.request_id; end if;
  if v_rest is distinct from old then
    raise exception 'audit_log rows are immutable (only the foreign keys may null actor_id / request_id)'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all on function public.audit_log_append_only() from public, anon, authenticated, service_role;

drop trigger if exists audit_log_immutable on public.audit_log;
create trigger audit_log_immutable
  before update on public.audit_log
  for each row execute function public.audit_log_append_only();
