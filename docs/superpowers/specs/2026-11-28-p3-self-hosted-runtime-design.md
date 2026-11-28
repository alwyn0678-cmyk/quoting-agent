# P3 Self-hosted runtime — design (2026-11-28)

**Why:** after P2 a forwarder can load their own rates, but the hosted runtime still prices with placeholder
tenant settings (EUR only, no margins, no live FX or fuel index), the worker holds Supabase's service key (it
can mint a "reviewer" — ASSUMPTIONS J1/J2), there is no spend cap, no retention policy and no installer.
**Owner decision (2026-11-27):** production first; direction delegated. Research:
`docs/research/p3-self-hosted-runtime.md` (defaults O1–O16, open items U1–U10). Forks decided here with reasons.

**Exit test (ROADMAP P3, adapted to one company per install):** on a clean machine,
`quoteagent init` → `quoteagent doctor` (all green) → a quote request is priced with the company's own
currency, margins, a fresh ECB FX snapshot and a fresh fuel index, by a worker that holds no API key and is
proven unable to mint users or write outside its RPCs; install-to-first-quote measured in CI.

## P3a — the business runtime (first)
1. **Company settings** (`company_settings`, one row per tenant; owner-editable in a dashboard Settings page):
   quote currency, reply languages, terms reference, show-carriers policy, margin rules (validated by the core
   `loadMarginRules`), FX source (`ecb` | manual override table), fuel index sources per tariff rule, quote
   validity days, LLM caps (per call / day / month) + `llm_enabled` kill switch, retention policy. The hosted
   pipeline builds its pricing context from these instead of `legacyTenantConfig`. Changing settings is a
   versioned, audited act (invariant 8).
2. **Roles**: `owner` (settings, purge, worker credentials, everything a reviewer can), `reviewer` (approve
   quotes, activate/reject rate imports), `viewer` (read). Enforced in RLS and in every RPC; the existing
   "any tenant member" reviewer checks tighten to the role.
3. **Live FX (O3, O4, O6)**: a fetcher for the ECB Data Portal (XML fallback) stores raw EUR-based daily
   rates in `fx_snapshots` (fixing date, source, fetched_at, content hash); crosses computed at use with one
   rounding; receipts carry the fixing date and "derived"; replies state "ECB reference rate of <date>";
   manual override table per company. Freshness rules unchanged (stale → `fx_invalid`).
4. **Live fuel index (O5, O6)**: a fetcher for the EU Weekly Oil Bulletin (with/without taxes per tariff
   rule), dated from the sheet (not the filename), guarded (stale > 10 days, jump > 15 %, header/unit drift →
   escalate) into `fuel_index_snapshots`; attribution line in replies.
5. **Spend cap (O7, O8)**: `llm_spend_ledger` with `reserve_llm_spend(worst_case)` → call → `settle(actual)`;
   per-call/day/month caps and the kill switch checked in the reserve RPC; over cap → a named escalation
   (`spend_cap_reached`, new reason) and a dashboard banner. Runbook: provider-side hard limit ≈ 1.2 × monthly.

## P3b — the install
6. **Least-privilege worker (O1, O2)**: Postgres login role `quoteagent_worker` with EXECUTE only on an
   allowlist of SECURITY DEFINER RPCs (claim/run/persist/send/finalize/poll-cursor/spend/FX/fuel writers) and
   no table privileges; the worker connects directly (pooler/TLS) — no Supabase API key in the worker. A SQL
   proof enumerates its privileges; `doctor` re-runs it. Password set/rotated/disabled only by owner commands.
7. **Plain worker container (O15)**: one long-running Node process with poll / run / send / fetch-FX /
   fetch-fuel loops over the existing idempotent lease RPCs; Trigger.dev Cloud stays an optional adapter. The
   service key is used only by owner commands at install time (creating the owner user), never at runtime.
8. **CLI `quoteagent`** (`apps/cli`): `init` (secrets that are generated, never defaulted; company settings;
   migrations; owner invite; worker role), `doctor` (O16 checks, each a named pass/fail), `dev` (Supabase CLI
   stack + Mailpit + web + worker), `migrate`, `worker rotate|disable`, `purge` (O11), `rates import` (P2).
9. **Compose (O13, O14)**: `deploy/compose.yml` — `web`, `worker`, `migrate` against an external Supabase
   (Cloud); profiles `supabase` (pinned official self-host file), `mail`, `observability` (P7).
10. **Retention (O9–O12)**: owner-run `quoteagent purge` (dry run by default; categories; audit row;
    idempotent) and `purge --subject` for erasure requests; raw mail and model I/O 90 days after close,
    non-quote mail 30 days, receipts 7 years with contact data pseudonymised at 90 days; optional automatic
    purge once the owner approves the policy. The redaction must keep every receipt valid.

## Order and reviews
P3a: settings + roles → FX → fuel → spend cap → hosted pricing context (review). P3b: worker role + worker
container → CLI init/doctor/dev → compose + CI install test → retention (review). Final whole-phase review,
live eval on hosted-shaped settings, docs (README install section, runbooks), AUDIT_LOG.

## Out of scope
Multi-company hosting (by design), SSO, Kubernetes/Helm (P8+), Gmail (P4), observability stack (P7).
