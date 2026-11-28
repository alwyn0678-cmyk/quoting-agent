# Roadmap — QuoteAgent → production freight-quoting platform

Design record: https://claude.ai/artifact/YQv3VhLe1mkGpsqujfHbtS · research notes: `docs/research/`.
Rule: **every phase ships an operational, tested, end-to-end pipeline** — no scaffolding that only
pays off later. Each phase ends with an owner review. Task-level plans live in
`docs/superpowers/plans/`.

## Target in one paragraph
Any freight forwarder clones or installs QuoteAgent, points it at their own rate data (Excel, CSV,
SQL, TMS), connects a mailbox or portal, and gets priced, itemised, source-cited quote drafts for
every mode — ocean FCL/LCL, air, express, road FTL/LTL/groupage/drayage, rail, barge and
door-to-door combinations — which a human approves until each lane has earned autonomy by
measured accuracy. Works with any LLM provider; runs with no keys in demo mode.

## Phases

| Phase | Ships (operational) | Exit test |
|---|---|---|
| **P0 Foundation** ✅ done | Expired rates escalate; DB privilege hole closed + lint; any-LLM layer (Anthropic native, AI SDK for the rest); keyless demo via recorded responses; RAG on the production path (retired in P1a — code-rendered drafts leave no prose to ground; AUDIT_LOG); CI runs unit + replay e2e + SQL proofs; human actions attributed; extraction persisted; signup closed | Fresh clone: `npm install && npm start -- evals/fixtures/01-complete-40hc-x2.json` prints a priced draft with no keys; live golden set 8/8 on the default model; CI green |
| **P1a Core model + ocean** ✅ done (owner sign-off 2026-11-27) | Money, Place, Route/Leg/ChargeLine, ShipmentRequest v2, mode-aware completeness gate, FCL + LCL modules, margin rules, FX snapshot, line receipts, mock world (6 fictional forwarders, seeded generator) | Old FCL fixtures pass through the new engine; LCL golden fixtures exact |
| **P1b Air, express, road** — air ✅ and EU road (groupage + FTL lanes) ✅ built and evaluated 2026-11-27; express, US LTL/drayage and FTL per-km later | Air volumetric + weight breaks + ULD, express zones, FTL lane/per-km, EU groupage (LDM), US LTL (density class), drayage accessorials, indexed fuel floaters, tolls | Golden fixtures per sub-mode; each formula tested against worked examples |
| **P1c Rail, barge, door-to-door** | Rail intermodal + Eurasian, Rhine barge with gauge-banded low water, through vs composed routes, multiple options per request, transit + CO₂ per leg | Shanghai → Duisburg returns ocean, rail and sea-air options; no double-charging of through-rate scope |
| **P2 Rate ingestion** — P2a (deterministic import, activation, hosted snapshots) ✅ 2026-11-28; P2b AI-proposed mapping next | Connector interface; Excel/CSV with versioned mapping templates; AI-proposed mapping in a bounded loop + human confirm UI; snapshot diffs; Sheets/SharePoint; SQL edge agent | Messy-sheet golden set maps to canonical rows above the agreed precision bar |
| **P3 Self-hosted runtime + install** — P3a-1 (company settings, owner/reviewer/viewer roles, hosted pricing from settings) ✅ 2026-11-28; live ECB FX, fuel index and spend cap next | One company per install: company settings (currency, languages, margins, spend budget), reviewer roles, a dedicated least-privilege worker DB role instead of the service key (review R2 #2), Vault secrets, owner-run data purge + PII retention policy (Codex review 2 #5); tenant isolation stays enforced in the DB; `quoteagent` CLI (`init`, `quote`, `dev`, `doctor`), Docker Compose profiles, pnpm/turbo workspace | Install-to-first-quote < 5 min in a clean container (CI-enforced); the worker role cannot mint users or write outside its RPCs |
| **P4 Channels + conversations** | Normalised inbound messages, per-tenant forwarding address, multi-tenant Graph + Gmail, attachments, threads, templated clarification loop, replies in the customer's language | Incomplete request → one in-thread question → completes on the reply |
| **P5 Documents + lifecycle** | Numbering, snapshot-on-issue, branded PDF, signed accept link, revisions/expiry/rejection, quote → booking outbox | Rate change after issue never alters an issued quote |
| **P6 Tenders** | Shipper workbook ingest, per-lane isolated extraction, pricing, gap/expiry flags, write-back into their template, exceptions-first grid | 120-lane fixture round-trips with layout preserved |
| **P7 Governance + operations** | Policy-as-code per tenant, OTel GenAI → Langfuse, cost caps + kill switch, pass^k release gate, calibrated confidence → graduated autonomy, reviewer-edit flywheel | Every side effect has a policy decision and an attributed audit row; safety fixtures pass^5 |
| **P8 Launch** | New name, README + GitHub page redesign, docs site, public REST API + MCP server, onboarding wizard with shadow mode | A new forwarder goes from signup to first shadow quote unaided |
| **P9 Enterprise** | CargoWise / Magaya adapters (partner-gated), Azure marketplace, self-host bundle | Driven by the first enterprise customer |

## Decisions recorded
- 2026-10-21: re-scoped from portfolio demo to production product (owner).
- 2026-10-21: keep this repo; improve it locally and on GitHub (owner).
- 2026-10-21: all modes, not just ocean (owner).
- 2026-10-21: default to the strongest available model; any provider via config (owner).
- 2026-10-21: no design partner yet — build a realistic, clearly fictional mock world from public
  structures (see `docs/research/mock-world-spec.md`).
- 2026-10-21: rename + README/GitHub redesign happen at P8 (owner).
- 2026-11-27: distribution is **self-hosted, one company per install** — anyone clones the repo and runs
  their own copy; P3 becomes a single-company runtime + installer (tenant isolation stays in the DB) (owner).
- 2026-11-27: Phase 1 completes in order 1a close-out → 1b → 1c, each with its own design (owner).
- 2026-11-27: P1a signed off after the close-out (owner).
- 2026-11-27: owner delegated direction ("do what you think is best… serious production development").
  **Build order changed:** a forwarder must be able to run QuoteAgent on their own business before more modes
  are added. Next: **P2 rate ingestion** (canonical tariff snapshots in Postgres for every mode, Excel/CSV
  import through versioned mappings, validation queue, human activation, hosted tariff source) → **P3
  self-hosted runtime** (CLI init/doctor/dev, Docker Compose, least-privilege worker DB role, company settings
  with a spend cap, retention/purge) → **P4 mail loop** (one templated clarification, resume on reply) → P7
  ops → remaining modes (express, US road, P1c rail/barge/door-to-door) → P8 launch polish.
