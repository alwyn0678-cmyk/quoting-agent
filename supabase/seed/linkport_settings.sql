-- Seed (P3a-1): Linkport's company settings at their defaults (migration 0040's column defaults, which mirror
-- legacyTenantConfig: EUR, every reply language with en first, no terms reference, no carrier named, 14 days,
-- no margin rules). On a hosted database 0040 already gave every existing tenant this row; on a fresh local
-- stack the tenant is seeded after the migrations (linkport_rate_card.sql), so it gets its row here.
-- Idempotent: an existing row (any version) is kept. Linkport is a Dutch forwarder: its days are Europe/Amsterdam's (0043;
-- a new company's default is UTC).
insert into public.company_settings (tenant_id, time_zone)
values ('11111111-1111-4111-8111-111111111111', 'Europe/Amsterdam')
on conflict (tenant_id) do nothing;

select 'seeded Linkport company settings: version ' || version::text as result
from public.company_settings where tenant_id = '11111111-1111-4111-8111-111111111111';
