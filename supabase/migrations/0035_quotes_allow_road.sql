-- 0035 — the quotes table accepts road quotes (P1b road R4).
-- The core tariff modes gained LTL (groupage) and FTL (full truck) (packages/core/src/tariff/model.ts
-- TariffModeSchema; tariff.test.ts asserts the latest quotes_version_shape lists exactly those modes).
-- quoteRowV2 (packages/agents/src/pipeline/output.ts) writes the first option's tariff mode, so a road quote
-- is persisted with mode 'LTL' or 'FTL'. Every other rule is unchanged from 0034. Idempotent (drop + recreate).
-- Proof: supabase/tests/p1b_road_quote_mode.sql.
alter table public.quotes drop constraint if exists quotes_version_shape;
alter table public.quotes add constraint quotes_version_shape check (
  (quote_version = 1
     and rate_card_version is not null and container_type is not null and container_qty is not null
     and all_in_total is not null and validity_through is not null)
  or
  (quote_version = 2
     and mode in ('FCL', 'LCL', 'BARGE', 'RAIL', 'AIR', 'LTL', 'FTL')
     and currency in ('EUR','USD','GBP','CNY','SGD','ZAR','BRL','HKD','INR','JPY')
     and total_minor between 0 and 1000000000000000
     and option_count >= 1
     and validity_through is not null)
);
