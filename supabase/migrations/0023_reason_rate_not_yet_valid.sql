-- 0023 — extend the escalation-reason taxonomy with 'rate_not_yet_valid' (P1a close-out A7).
-- The matcher (tariff/matcher.ts) now tells a rate that has not started yet (valid_from after the
-- as-of date) apart from an expired one, instead of reporting both as 'rate_expired'. Keeps the DB
-- CHECK in lock-step with packages/core/src/reasons.ts ESCALATION_REASONS (reasons.test.ts asserts
-- it), otherwise persist_run_outcome would reject the escalation. Append-only; idempotent (drop + recreate).
alter table public.quote_requests
  drop constraint if exists quote_requests_reason_enum;
alter table public.quote_requests
  add constraint quote_requests_reason_enum
    check (escalation_reason is null or escalation_reason in
      ('missing_required_field','out_of_scope_lane','out_of_scope_mode','out_of_scope_container',
       'out_of_scope_service','out_of_scope_cargo','conflicting_cargo','request_too_large',
       'rate_expired','rate_not_yet_valid','ambiguous_request','tariff_config_error',
       'pricing_capacity_exceeded','fx_invalid','fx_missing_rate','model_refused',
       'model_output_invalid','low_confidence','guard_violation'));
