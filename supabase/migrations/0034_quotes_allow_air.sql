-- 0034 — the quotes table accepts AIR quotes (P1b air final review M2).
-- quoteRowV2 (packages/agents/src/pipeline/output.ts) writes the first option's tariff mode, so an air
-- quote is persisted with mode 'AIR'; 0021's quotes_version_shape allowed only FCL/LCL/BARGE/RAIL, and
-- persist_run_outcome would hit a check violation once air reached the hosted path. Widens the v2 mode
-- list to the core tariff modes (packages/core/src/tariff/model.ts TariffModeSchema; tariff.test.ts
-- asserts the two stay in step). Every other rule is unchanged. Idempotent (drop + recreate).
-- Proof: supabase/tests/p1b_air_quote_mode.sql.
alter table public.quotes drop constraint if exists quotes_version_shape;
alter table public.quotes add constraint quotes_version_shape check (
  (quote_version = 1
     and rate_card_version is not null and container_type is not null and container_qty is not null
     and all_in_total is not null and validity_through is not null)
  or
  (quote_version = 2
     and mode in ('FCL', 'LCL', 'BARGE', 'RAIL', 'AIR')
     and currency in ('EUR','USD','GBP','CNY','SGD','ZAR','BRL','HKD','INR','JPY')
     and total_minor between 0 and 1000000000000000
     and option_count >= 1
     and validity_through is not null)
);
