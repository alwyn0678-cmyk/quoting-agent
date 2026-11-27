-- P1b air final review M2 (migration 0034): the quotes table accepts a v2 AIR quote.
-- quoteRowV2 (packages/agents/src/pipeline/output.ts) writes mode = the first option's tariff mode, so an
-- air quote is persisted with mode 'AIR'; 0021's quotes_version_shape allowed FCL/LCL/BARGE/RAIL only, and
-- persist_run_outcome would hit a check violation once air reached the hosted path.
-- Proves: persist_run_outcome stores a v2 AIR quote (row shape intact); a mode the core does not price
-- ('EXPRESS') is still refused by the CHECK. Rolls back; raises on any failure.
begin;

insert into public.tenants (id, name) values ('0a000000-0000-4000-8000-0000000000a1','Air Mode Tenant');
insert into public.quote_requests (id, tenant_id, source, status) values
  ('0c000000-0000-4000-8000-0000000000a1','0a000000-0000-4000-8000-0000000000a1','sample','received'),
  ('0c000000-0000-4000-8000-0000000000a2','0a000000-0000-4000-8000-0000000000a1','sample','received');

do $$
declare n int; ok boolean; v record;
begin
  select count(*) into n from public.claim_request('0a000000-0000-4000-8000-0000000000a1','0c000000-0000-4000-8000-0000000000a1','run_air');
  if n <> 1 then raise exception 'AIR MODE FAIL: claim'; end if;

  ok := public.persist_run_outcome('0c000000-0000-4000-8000-0000000000a1','0a000000-0000-4000-8000-0000000000a1','awaiting_review',null,false,
        jsonb_build_object('quote_version',2,'mode','AIR','currency','EUR','total_minor','184250','option_count',1,
                           'breakdown_snapshot','{"presented":[]}'::jsonb,'validity_through','2026-12-31'),
        '{"subject":"Re","body":"draft"}'::jsonb,
        '{"model":"m","input_tokens":1,"output_tokens":1,"est_cost_usd":0}'::jsonb,
        '{"mode":"AIR"}'::jsonb, '{"options_presented":1}'::jsonb, '{"candidates":[]}'::jsonb, 'run_air');
  if not ok then raise exception 'AIR MODE FAIL: owner v2 AIR persist returned false'; end if;
  select * into v from public.quotes where request_id = '0c000000-0000-4000-8000-0000000000a1';
  if v.quote_version <> 2 or v.mode <> 'AIR' or v.total_minor <> 184250 or v.currency <> 'EUR' or v.option_count <> 1 then
    raise exception 'AIR MODE FAIL: v2 AIR quote row shape %', row_to_json(v);
  end if;
  select status into v from public.quote_requests where id = '0c000000-0000-4000-8000-0000000000a1';
  if v.status <> 'awaiting_review' then raise exception 'AIR MODE FAIL: request status %', v.status; end if;

  -- a mode outside the core tariff modes is still refused
  begin
    insert into public.quotes (request_id, tenant_id, quote_version, mode, currency, total_minor, option_count, breakdown_snapshot, validity_through)
    values ('0c000000-0000-4000-8000-0000000000a2','0a000000-0000-4000-8000-0000000000a1',2,'EXPRESS','EUR',1,1,'{}'::jsonb,'2026-12-31');
    raise exception 'AIR MODE FAIL: unknown mode EXPRESS accepted';
  exception when check_violation then null;
  end;
  -- and the other v2 rules still hold for AIR (here: currency)
  begin
    insert into public.quotes (request_id, tenant_id, quote_version, mode, currency, total_minor, option_count, breakdown_snapshot, validity_through)
    values ('0c000000-0000-4000-8000-0000000000a2','0a000000-0000-4000-8000-0000000000a1',2,'AIR','XXX',1,1,'{}'::jsonb,'2026-12-31');
    raise exception 'AIR MODE FAIL: AIR quote with bad currency accepted';
  exception when check_violation then null;
  end;
end $$;

rollback;
select 'PASS: P1b air quote mode (v2 AIR persists; unknown mode refused)' as result;
