-- P1b road R4 (migration 0035): the quotes table accepts v2 LTL and FTL quotes.
-- quoteRowV2 (packages/agents/src/pipeline/output.ts) writes mode = the first option's tariff mode, so a
-- road quote is persisted with mode 'LTL' or 'FTL'; 0034's quotes_version_shape stopped at AIR.
-- Proves: persist_run_outcome stores a v2 LTL quote (row shape intact); a v2 FTL quote row is accepted; a
-- mode the core does not price ('EXPRESS') and a bad currency are still refused. Rolls back; raises on any failure.
begin;

insert into public.tenants (id, name) values ('0a000000-0000-4000-8000-0000000000b1','Road Mode Tenant');
insert into public.quote_requests (id, tenant_id, source, status) values
  ('0c000000-0000-4000-8000-0000000000b1','0a000000-0000-4000-8000-0000000000b1','sample','received'),
  ('0c000000-0000-4000-8000-0000000000b2','0a000000-0000-4000-8000-0000000000b1','sample','received'),
  ('0c000000-0000-4000-8000-0000000000b3','0a000000-0000-4000-8000-0000000000b1','sample','received');

do $$
declare n int; ok boolean; v record;
begin
  select count(*) into n from public.claim_request('0a000000-0000-4000-8000-0000000000b1','0c000000-0000-4000-8000-0000000000b1','run_road');
  if n <> 1 then raise exception 'ROAD MODE FAIL: claim'; end if;

  ok := public.persist_run_outcome('0c000000-0000-4000-8000-0000000000b1','0a000000-0000-4000-8000-0000000000b1','awaiting_review',null,false,
        jsonb_build_object('quote_version',2,'mode','LTL','currency','EUR','total_minor','184250','option_count',1,
                           'breakdown_snapshot','{"presented":[]}'::jsonb,'validity_through','2026-12-31'),
        '{"subject":"Re","body":"draft"}'::jsonb,
        '{"model":"m","input_tokens":1,"output_tokens":1,"est_cost_usd":0}'::jsonb,
        '{"mode":"LTL"}'::jsonb, '{"options_presented":1}'::jsonb, '{"candidates":[]}'::jsonb, 'run_road');
  if not ok then raise exception 'ROAD MODE FAIL: owner v2 LTL persist returned false'; end if;
  select * into v from public.quotes where request_id = '0c000000-0000-4000-8000-0000000000b1';
  if v.quote_version <> 2 or v.mode <> 'LTL' or v.total_minor <> 184250 or v.currency <> 'EUR' or v.option_count <> 1 then
    raise exception 'ROAD MODE FAIL: v2 LTL quote row shape %', row_to_json(v);
  end if;
  select status into v from public.quote_requests where id = '0c000000-0000-4000-8000-0000000000b1';
  if v.status <> 'awaiting_review' then raise exception 'ROAD MODE FAIL: request status %', v.status; end if;

  -- an FTL quote row is accepted
  insert into public.quotes (request_id, tenant_id, quote_version, mode, currency, total_minor, option_count, breakdown_snapshot, validity_through)
  values ('0c000000-0000-4000-8000-0000000000b3','0a000000-0000-4000-8000-0000000000b1',2,'FTL','EUR',85000,1,'{}'::jsonb,'2026-12-31');
  select * into v from public.quotes where request_id = '0c000000-0000-4000-8000-0000000000b3';
  if v.mode <> 'FTL' or v.total_minor <> 85000 then raise exception 'ROAD MODE FAIL: v2 FTL quote row %', row_to_json(v); end if;

  -- a mode outside the core tariff modes is still refused
  begin
    insert into public.quotes (request_id, tenant_id, quote_version, mode, currency, total_minor, option_count, breakdown_snapshot, validity_through)
    values ('0c000000-0000-4000-8000-0000000000b2','0a000000-0000-4000-8000-0000000000b1',2,'EXPRESS','EUR',1,1,'{}'::jsonb,'2026-12-31');
    raise exception 'ROAD MODE FAIL: unknown mode EXPRESS accepted';
  exception when check_violation then null;
  end;
  -- and the other v2 rules still hold for road (here: currency)
  begin
    insert into public.quotes (request_id, tenant_id, quote_version, mode, currency, total_minor, option_count, breakdown_snapshot, validity_through)
    values ('0c000000-0000-4000-8000-0000000000b2','0a000000-0000-4000-8000-0000000000b1',2,'FTL','XXX',1,1,'{}'::jsonb,'2026-12-31');
    raise exception 'ROAD MODE FAIL: FTL quote with bad currency accepted';
  exception when check_violation then null;
  end;
end $$;

rollback;
select 'PASS: P1b road quote mode (v2 LTL persists; FTL allowed; unknown mode refused)' as result;
