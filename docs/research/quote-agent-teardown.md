# Quote-agent teardown: how the best quoting systems are built (research 2026-11-27)

Studied by reading source (no install/execute) at pinned commits: karrio (815★, LGPL-3.0 + EE dir, **archived
2026-11**), Fleetbase (5.0k★, AGPL-3.0) + fleetops (47★, AGPL-3.0), ERPNext (41.7k★, GPL-3.0), Odoo (56.1k★,
LGPL-3.0), claude-for-freight (13★, Apache-2.0, forwarder-maintained), langchain-ai/agent-inbox (1.1k★, MIT,
archived) + executive-ai-assistant (2.2k★, MIT, archived), inbox-zero (13.1k★, AGPL-3.0 + `ee/`), run-llama/auto_rfp
(226★, MIT, archived), open-agents-builder (181★, MIT, no push since 2025-12), invoice-builder (1.6k★, MIT),
AgileShift/cargo_management (132★, AGPL-3.0). First-party pages/APIs of cargo.one, Nexcade, Wove, Freightos/WebCargo,
Freightify, Quotiss, Debales, project44, 5U, Raft, Greenscreens. OSS freight *quoting* is nearly empty on GitHub: every
"freight quote" repo has ≤ 6★; the patterns live in commercial products, ERPs and inbox agents.

Labels: **[V]** read at source by me · **[F]** first-party page read by a research helper (6 spot-checked, all
matched) · **[C]** vendor claim, no method published · **[S]** secondary · **[U]** unverified. We copy no code;
patterns only. Licences above matter only if someone proposes vendoring (AGPL/GPL: don't).

## (a) Per-system teardown

### Open source

**karrio — multi-carrier rating SDK (connector model)** [V]
- Architecture: one package per carrier, split into `Mapper` (karrio models ⇄ carrier schema), `Proxy` (HTTP only),
  `Settings` (credentials/config) and `PluginMetadata` (id, status `production-ready|beta|development`, services,
  options, `connection_configs`, `is_hub`) [k-guide] [k-meta]. Carrier request/response types are *generated* from the
  carrier's schema and never hand-edited; `mapper.py` is generated and holds only delegation [k-guide].
- Two connector shapes: **direct** (one carrier, static services) vs **hub** (aggregator, dynamic service discovery)
  [k-guide]. Discovery via Python entry points (`karrio.plugins`) plus a `KARRIO_PLUGINS` directory; modules that fail
  to load are recorded, not fatal [k-plugins].
- Rating process: `Rating.fetch(req).from_(*gateways)` — per gateway: capability check → `create_rate_request` →
  `proxy.get_rates` → `parse_rate_response`, run concurrently; results flattened into `(rates, messages)` [k-rate].
  `fail_safe` turns any connector exception into a `Message` on that carrier, so one broken carrier never sinks the
  call [k-failsafe]; per-account service allowlists filter rates afterwards [k-filter].
- Tests per connector assert `request.serialize() == fixture` and `parse(recorded response) == expected` [k-test];
  every carrier call is persisted as a `TracingRecord` indexed by request, carrier account and workflow ids [k-trace].
- Archived 2026-11 "while our whole team is focused on … our internal product": AI tools now scan OSS for
  vulnerabilities at scale and an unmaintained public codebase is exposed; final release 2026.1.33, no more patches
  [k-readme]. Rate-sheet and markup internals were already covered in `pricing-engine-design.md`.

**Fleetbase FleetOps — service rates and quotes** [V]
- `ServiceRate` (per company/zone/service area) has one `rate_calculation_method`: fixed, per-meter, multi-zone
  distance (GeoJSON rules), per-drop, parcel (size/weight fee table) or `algorithm` (a stored formula string run by
  `Algo::exec`), plus COD and peak-hour fees as flat or percent [fb-rate] [fb-algo].
- `ServiceQuote` {request_id, service_rate, amount, currency, meta, `expired_at`} with `ServiceQuoteItem` lines
  {amount, currency, details, code}; integrated vendors (Lalamove) are normalised into the same quote type [fb-quote].
- Quotes default to a 48 h TTL (config `ttl_minutes`, purge job); a `preview` mode prices without storing (no id, can't
  be attached to an order) [fb-ttl]. `single=true` returns the cheapest (`sortBy('amount')->first()`) [fb-best].
- Money is computed in floats then `(int) round()` [fb-round] — the pitfall our scaled-integer core avoids.

**claude-for-freight — a forwarder's own RFQ inbox agent** [V]
- Skills (Markdown) + MCP connectors (TMS, rate platforms, mail) + managed agents [cff-readme]. `rfq-inbox-watcher`:
  subscribe → classify (conservative: false-positive RFQs are worse than misses) → extract → look up the **Authority
  Matrix** → AUTO send / HOLD as draft and notify with timeout, **default reject** / BLOCK escalate without an
  executable draft [cff-loop] [cff-class].
- Matrix rows: known shipper + standard lane ≤ €1K auto; €1–5K 15-min approval; > €5K, charter, OBC, DG, credit hold →
  block; new shipper always held; booking confirmations never auto; time-of-day gating changes routing (overnight:
  holds queue silently and default-reject) [cff-matrix]. Block "refuse[s] to act even if a human says yes via a fast
  channel"; the human must take over in their primary tool [cff-principle].
- Weaknesses it admits or shows: the matrix is a Markdown table the *model* reads at start-up [cff-impl]; the matrix
  "happily auto-sends a bad quote that happens to fall in the auto bracket" [cff-limits]; without a rate sheet the
  value estimate is the model's "market average for the lane" [cff-value].

**ERPNext — quotation lifecycle, pricing rules, RFQ** [V]
- Revisions: `revision_of` names a revision `<orig>-R<n>` under a row lock; a revision must keep company and party,
  must postdate the latest version, and is refused once any version is Lost [erp-rev] [erp-revval]. Only one version
  is `is_active`; submitting deactivates the others [erp-active].
- Status: Draft, Open, Replied, Partially Ordered, Ordered, Lost, Cancelled, Expired. `valid_till` defaults from CRM
  settings and can't precede the transaction date [erp-valid]. A daily scheduler expires submitted quotes past
  `valid_till` that have no submitted sales order [erp-expire] [erp-hooks].
- Lost needs ≥ 1 reason from a managed list, optional competitors and detail; it marks all open versions Lost and
  updates the opportunity [erp-lost]. Submit checks **Authorization Rules** (approver by grand total/discount)
  [erp-auth] [erp-authctl].
- Pricing rules: highest priority wins; equal-priority matches raise `MultiplePricingRuleConflict` ("resolve conflict by
  assigning priority") instead of picking one [erp-pr].
- Buying side: RFQ → per-supplier email with portal link → `quote_status` Pending/Received per supplier → Supplier
  Quotation (which also auto-expires) [erp-rfq] [erp-hooks]. The template for a "request rates from agents" loop.

**Odoo Sales — signed acceptance** [V]
- `validity_date` from quotation template/company default; `is_expired` = draft/sent and past validity [odoo-valid]
  [odoo-exp]. Portal accept requires `_has_to_be_signed()` (draft/sent, **not expired**, signature required, not yet
  signed); stores signature, `signed_by`, `signed_on`; decline takes a message [odoo-sign] [odoo-portal]
  [odoo-decline]. Access is per-document `access_token`; confirmation can lock the order [odoo-confirm].

**agent-inbox + executive-ai-assistant (LangGraph)** [V]
- HITL contract: the graph calls `interrupt(HumanInterrupt{action_request{action,args}, config{allow_accept,
  allow_edit, allow_respond, allow_ignore}, description})` and resumes with `HumanResponse{type: accept|edit|response|
  ignore, args}`; each interrupt declares which of the four the reviewer may do [ai-schema].
- EAIA graph: triage → (ignore | notify | draft) → tool-specific human node → send / rewrite / mark read [eaia-graph].
  Every reviewer reaction is saved as a triage example retrieved by similarity (top 5) as few-shot [eaia-save]
  [eaia-fewshot].
- On edit/response it launches a **reflection graph** that has an LLM rewrite the stored tone / content / background
  prompts from "A better response would have been: …" [eaia-edit] [eaia-reflect]. There is no review or eval gate,
  so email-derived text can permanently change a system prompt.

**inbox-zero — rules, draft tracking, reply memory** [V]
- Rules combine static (from/to/subject/body regex), group (learned sender/subject patterns with `source` AI | USER |
  LABEL_ADDED | LABEL_REMOVED and a `reason`) and AI conditions; every rule edit is a numbered `RuleHistory` row with
  `triggerType` (ai_update, manual_update, …) [iz-rule] [iz-hist] [iz-group].
- **The approval queue was retired**: `Rule.automate` and `ExecutedRule` statuses PENDING/REJECTED are deprecated, "All
  rules are now automated" [iz-auto] [iz-status]. Drafting stays safe because drafts land in the mailbox unsent.
- Outcome tracking: `DraftSendLog.similarityScore` (0–1, draft vs. what the user sent) and `DraftEmailStatus`
  (LIKELY_SENT, USER_EDITED, REPLIED_WITHOUT_DRAFT, CLEANED_UP_UNUSED) [iz-dsl] [iz-enum].
- Reply memory: atomic memories of kind FACT | PREFERENCE | PROCEDURE, scoped GLOBAL | SENDER | DOMAIN | TOPIC, each
  linked to the draft/send evidence it came from; raw evidence never enters prompts, only selected memories do
  [iz-mem] [iz-memdoc].

**Earlier pass, briefly.** auto_rfp: question extraction → RAG answer with page-level `Source`s, one `Answer` per
`Question`, no approval/version state; archived [rfp-schema]. open-agents-builder: CPQ by prompting an agent with
catalogue tools; `createOrderTool` overrides line prices from the catalogue *unless* the model sets `virtualProducts:
true`, which skips verification and keeps the model's price [oab-order] — the anti-pattern we rule out.
invoice-builder: offline quote/invoice PDFs, nothing quoting-specific [ib]. cargo_management: ERPNext parcel ops with
no quoting [cm]. HumanLayer has pivoted to coding agents [hl].

### Commercial (first-party material only)

**cargo.one** — air-first, now an air/ocean/trucking/local-charges RMS plus agents [F] [c1-rms]
- Quote flow: parse email/WhatsApp/portal → pull rates from its database, request ad-hoc rates → assemble "based on your
  pricing rules, customer profiles" → "Verifies margin, checks for anomalies, and logs decisions" → to team for review
  or straight to customer → logged centrally [c1-quote]. Margins by customer, customer group, lane and zone; Incoterm
  templates load local charges [c1-rms] [c1-multi].
- Missing *rates* go to a Rate Procurement agent: it triggers on a coverage gap, expired sheet or weak price, drafts
  rate requests in each recipient's preferred format, chases, escalates non-responses and captures late replies
  [c1-proc]. Rate updates are checked against business rules before going live, with version control [c1-rma].
- Booking agent matches the go-ahead to the original quote, re-checks the rate, books, marks the quote won and pushes
  to the TMS [c1-book]. Three modes on every agent: Co-pilot, Supervised, Autonomous [c1-quote], granted by lane and
  customer [c1-org]. [C] "Four in five of the AI-built quotes … go out without a person touching them"; "inbox to quote
  in under a minute" [c1-blog] [V].

**Nexcade** — AI agents for forwarders (Quinn quotes, Tess tenders/tariffs, Ben bookings, Atlas analytics) [V] [nx-prod]
- Flow: read message + attachments → extract → check against operating rules → gather rates from TMS, rate platforms,
  carrier APIs, portals, files and supplier replies (no own RMS) → apply margin policy → **hold at a review gate**
  (approve / change / take over) → write the approved quote to CargoWise as a One-Off Quote via eAdaptor, storing the
  CargoWise reference to link record and email thread [F] [nx-quote] [nx-cw].
- Four levels: Human in the loop → Assisted → Policy-based ("exceptions escalate") → Autopilot; every desk starts at
  Level 1 and each level is "earned on your live traffic, and you choose when to advance"; takeover is one click
  [nx-prod]. [C] +50% faster LCL turnaround etc., but with the measurement scope stated ("live deployments after Q1
  2026, above 50% of in-scope volume, against the prior period") [F] [nx-quote].

**Wove** — CargoWise-native email/quote/rate-ingestion automation [F]
- Shared M365/Gmail inbox or forwarding address → classify by type/urgency → route by branch/customer/lane → extract
  lane, equipment, Incoterm, cargo → price "from your latest contract rates" (FCL, LCL, air) → quote created in
  CargoWise → "Reply sent automatically or held for review", per rule [wv-email] [V] [wv-cw].
- Missing info: "Checks every request for required details and documents", holds the work, sends specific follow-ups
  "in your team's voice" with configurable reminder cadence [wv-email] [V]; outstanding-quote chasing stops when the
  customer replies (Oct 2026) [wv-rel].
- Rate ingestion is a separate product line (carrier PDFs/sheets re-issued every two weeks, 200+ lines) whose output can
  feed the customer's own RMS [wv-case]. Exports rejection reasons and per-agent response times [wv-rel]. Infra-level
  guardrails for its internal agents: read-only transactions, schema-checked structured queries, row/time caps
  [wv-eng]. [C] "99.9% extraction accuracy" [wv-ff].

**Freightos / WebCargo** — RMS, quoting, e-booking [F]
- Own static/contract/BSA rates uploaded via templates or formatted by Freightos staff, checked for "weight breaks,
  validity, surcharges, and lanes" before going live; backdated search over expired rates [fr-fwd]. Rates without dates
  go live as "until further notice (UFN)" [fr-upload] (help article, now 404).
- Per-customer markup profiles applied automatically; quotes in two currencies with an applied FX rate; "Valid until"
  date, status, PDF, accept/reject link (enabled per account) [fr-rq] [fr-help] (now 404). Public Rate Estimate API returns
  marketplace averages only, with an error enum and no validity fields [fr-api].
- Its own blog: agentic quoting gives "wildly erratic pricing results on identical trade lanes", caused by
  "unstandardized buy/sell data, fragmented margins, and missing context"; centralise rates first [fr-blog] [V].

**Freightify** — rate management + QuoteAI [F]
- Every carrier sheet "is assessed before it is processed" and routed to AI extraction, automation rules or human
  experts; cites 741-page PDFs, footnote prices and unexplained amendments; "We are not claiming this is a complete
  solution" [fy-sheets]. Layered margin rules by branch, customer, lane and agent, applied before a quote is sent
  [fy-blog]; RateOS bakes "margin … into the rate, not added at quoting" [fy-rateos]. Statuses: active, expired,
  follow-up required, won, lost; copy/edit/resend with activity log [fy-quote].

**Quotiss** — rates + quoting + CRM [F]
- Six steps: AI extracts or user enters → select rates → apply local charges (database keyed by port/airport/location)
  → build → send from the connected mailbox in the original thread → follow up [qt-quote] [qt-int]. LTL door-to-door
  is composed from legs, each with its own tariff, zones, minimums and surcharges [qt-ltl]. Revise or clone; accepted
  with won volumes or declined with reason; CRM stages to Won/Lost [qt-quote] [qt-crm].

**Debales** — US brokerage-first; the blog is aspirational SEO content, not product docs [F]
- Required-data list per cargo category; ask in-thread; "Never price a guess"; standing customer requirements stored.
  Escalation brief = summary, extracted data, missing items (and whether asked), triggering rule, optional price marked
  as a suggestion, eligible carriers [db-hazmat]. Risk tiers T1 read-only → T2 drafts → T3 sends → T4 commits money or
  capacity; "moves up a tier only after it has run at the lower tier with measured results" [db-tiers] [V].
- Quote expiry: explicit timestamp, fuel split from linehaul so validity can run longer, follow-up 12–24 h before
  expiry, late-acceptance rule decided in advance [db-expiry]. Anti-patterns: "learned" pricing rules and a
  "confidence-weighted rate floor" [db-quote] [db-brok].

**project44** — shipper-side agents; useful as an API data model [V/F]
- LTL `RateQuote`: `quoteEffectiveDateTime`, `quoteExpirationDateTime`, `contractId`, `laneType`, `charges[]{code, rate,
  amount, amountInPreferredCurrency}`, `currencyConversionAuditInfo{conversionRate, conversionTimestamp}`, per-accessorial
  outcome, `alternateRateQuotes`; failed carriers come back inside a 200 with normalised `errorCode` [p44-spec] [V].
  Async multimodal rating: `rate-requests` with `rateTypes` CONTRACT/SPOT and `quotes` + `marketQuotes` [p44-spec].
  Procurement agent starts "in recommendation-only mode and progressively expand[s] automation" [p44-proc].

**Thin first-party detail:** 5U AI (approval when stuck; shadow mode on historical cases, pre-release "Grader" evals,
approvals dropped as confidence grows — all [S]) [5u] [5u-s]; Raft (Recommend → Approve → Execute "gated on
traceability, not capability"; "every past human-approved decision becomes a benchmark") [raft]; Greenscreens (rate
confidence bands Low ≤62% … Very High 88–100% from lane data density/volatility, each with a prescribed action) [gs].

## (b) What they converge on

### The converged pipeline, step by step
| Step | What the strongest systems do | Sources |
|---|---|---|
| 1 Intake | Watch a shared M365/Gmail box or a per-tenant forwarding address; portal/API/widget secondary; classify by type and urgency, route by branch/customer/lane; conservative RFQ classification | wv-email, nx-cw, qt-quote, cff-class |
| 2 Extraction | Body **and attachments**; check against per-category required fields and "operating rules"; record confidence per field | nx-quote, wv-email, db-hazmat |
| 3 Rate lookup | Forwarder's own contract/sheet rates first; spot APIs/marketplaces as extra sources; one failing source never kills the quote; **missing rate → outbound rate request** to agents/carriers with tracking | c1-proc, nx-quote, k-failsafe, erp-rfq |
| 4 Pricing | Layered margin rules (customer group × lane × zone × branch); Incoterm templates pull local charges; legs composed with own tariffs; margin check/anomaly check before release | c1-rms, fy-blog, qt-ltl, c1-quote |
| 5 Clarification | Hold the work; ask specifically in-thread; reminder cadence; stop on reply; remember standing customer requirements; escalate with a brief | wv-email, wv-rel, db-hazmat |
| 6 Draft + approval | Review gate (approve / edit / take over); autonomy configured per rule, lane, customer; holds time out to "don't act" | nx-prod, c1-quote, cff-matrix, ai-schema |
| 7 Issue + booking | Template by mode in the customer's language, sent in the original thread; validity date; signed/one-click accept refused after expiry; booking matched to the issued quote with a rate re-check; write-back to TMS with cross-reference | qt-quote, odoo-sign, c1-book, nx-cw |
| 8 Learning | Status + won/lost + reason + competitor; draft-vs-sent similarity; reviewer corrections become memories or benchmarks; response-time analytics | erp-lost, iz-dsl, raft, wv-rel |

### Cross-cutting practices
- **Rate data first.** Every serious vendor says AI quoting is only as good as centralised, validated buy/sell data
  (Freightos, cargo.one, Freightify) [fr-blog] [c1-sum] [fy-sheets]. Nobody claims fully automatic sheet parsing:
  ingestion is triaged by difficulty, validated against business rules, versioned, with humans on hard sheets
  [fy-sheets] [c1-rma] [fr-fwd]. Anti-pattern: open-ended UFN validity when a sheet has no dates [fr-upload].
- **Connector model.** Thin transport (`Proxy`) + pure mapping (`Mapper`) + typed settings + declared metadata and
  capabilities; discovery by registry; partial failure as data (`messages`); per-connector recorded-fixture tests and
  a trace row per external call [k-guide] [k-failsafe] [k-test] [k-trace]. Direct vs hub connectors differ only in
  service discovery.
- **Pricing rules.** Explicit priority; ties are an error, not a coin flip (ERPNext) [erp-pr]; cheapest-wins appears
  only in Fleetbase's `single` mode [fb-best]. Margin dimensions converge on customer/group, lane, zone, branch, agent,
  commodity [c1-rms] [fy-blog]. Formula-string rates (Fleetbase `Algo::exec`) buy flexibility with unauditable logic.
- **Quote lifecycle.** Validity with a tenant default; scheduled expiry that skips converted quotes; revisions as
  numbered siblings with one active; lost reasons from a managed list plus competitor; acceptance refused after expiry,
  signer and timestamp recorded; effective + expiry timestamps and an FX audit on the quote object; a decided-in-advance
  late-acceptance rule [erp-rev] [erp-expire] [erp-lost] [odoo-sign] [p44-spec] [db-expiry]. Vendors themselves
  mostly "copy and resend" rather than version [fy-quote] [qt-quote].
- **Clarification.** Required-field matrix per request type; ask once, specifically, in-thread; hold; remind on a
  cadence; stop on reply [wv-email] [db-hazmat]. No vendor publishes whether its questions are templated or free
  model text [U].
- **Approval and graduated autonomy.** 3–4 named levels (cargo.one 3, Nexcade 4, Raft 3, Debales 4 tiers); start at
  the bottom; promote per lane/customer only after measured live results; one-click takeover; holds default to
  inaction; some classes (DG, charter, binding docs) never auto [c1-quote] [nx-prod] [raft] [db-tiers] [cff-matrix].
  Approval thresholds by amount exist in ERPs too [erp-authctl]. The autonomy KPI vendors quote is "sent without a
  person touching it" [c1-blog].
- **Evals and accuracy.** Public numbers are almost all [C] with no method; Nexcade is the exception in stating scope
  [nx-quote]. Shadow runs on history and pre-release graders appear only second-hand (5U) [5u-s]. The measurable
  signal OSS uses is the outcome: draft-vs-sent similarity and draft status [iz-dsl].
- **Learning loop.** Two schools. (1) Curated: atomic, scoped memories with evidence links; raw evidence kept out of
  prompts [iz-mem] [iz-memdoc]; human-approved decisions as regression benchmarks [raft]. (2) Self-modifying: LLM
  rewrites its own prompts from feedback [eaia-reflect]. School 1 fits our invariants; school 2 is an injection path.
- **Multi-tenancy.** Scope everything by account/org (inbox-zero `emailAccountId` on every row, org rules materialised
  per member) [iz-rule]; per-team rate visibility and client-specific rates (cargo.one, Freightos) [c1-sum] [fr-upload].
- **Observability.** Per-call trace records (karrio) [k-trace]; "decision trace encodes why", including the override
  and its reasoning (Raft) [raft]; "every action … tied to the agent that produced it" (project44) [p44-launch].

## (c) Gap map against QuoteAgent

### Already matching (keep)
- Own-rate deterministic pricing behind a port (`TariffSource`, `packages/agents/src/sources/tariff-source.ts`): the
  "rates first" lesson Freightos learned the hard way.
- Required-fields gate per sub-mode with named missing fields (P1a §9, `multimodal-pricing.md`) = Wove/Debales matrix.
- Ambiguity as an explicit result (P1a §3) = ERPNext conflict error; never cheapest-wins.
- Explicit pricing date + validity `min(line valid_to, as_of + tenant days)` (P1a §3) ≈ Freightos backdated search.
- Human approval before any send; send by a separate trusted outbox worker (AUTONOMY.md G1, D-27) = every vendor's
  review gate. Reviewer edit kept (`drafts.edited_body`, migration 0015).
- Planned L0 shadow / L1 approve / L2 auto per tenant × lane (`agent-design-principles.md`) = vendors' 3–4 levels.
- P5 plan (numbering, snapshot-on-issue, signed accept, revisions/expiry/rejection, booking outbox) covers ERPNext/Odoo.

### What we do better (protect)
- **Per-line receipts** (rate row, tariff hash, margin rule, FX receipt). No vendor publishes anything finer than
  "logs decisions" or a decision trace [c1-quote] [raft].
- **No model text reaches the customer** (phrasebook drafts, slot rendering, no-digit templates). Vendors draft "in
  your team's voice" with an LLM [wv-email]. Keep this even when adding tone personalisation.
- **Code-enforced policy**, where claude-for-freight's authority matrix is Markdown read by the model [cff-impl] and
  open-agents-builder lets the model switch validation off [oab-order].
- **Exact money** vs Fleetbase floats [fb-round]; buy/sell kept apart where Freightify bakes margin into the rate.
- **No self-modifying prompts** from reviewer feedback (EAIA) and no "learned" pricing rules (Debales).
- **Cost confidentiality** (sell-only projection, `quote_internals` service_role only): no vendor documents this.

### Missing (ranked by impact)
| # | Gap | Evidence | Phase | Recommendation |
|---|---|---|---|---|
| G1 | Outcome capture is a text column | iz-dsl, iz-enum, raft, erp-lost | P4 start, P7 | Event per review: `approved_unedited` / `edited{fields, lines, margin delta}` / `rejected{reason}` / `taken_over`, plus later won/lost + reason + competitor. Compute "approved unedited" per tenant × lane; it feeds the P7 autonomy promotion and the regression set (human-approved quotes as fixtures) |
| G2 | No-rate only escalates | c1-proc, nx-quote, erp-rfq | P4 (templated outbound) / P6 | `rate_request` workflow: templated request to the tenant's configured agents/carriers per lane, per-supplier status Pending/Received/Expired, chase + timeout, reply through quarantined extraction into a SPOT tariff with short validity that a human confirms before pricing |
| G3 | Autonomy is binary | nx-prod, c1-org, db-tiers, cff-matrix | P7 | Policy rows evaluated in code (via the AGT port): level per tenant × lane × customer class; value thresholds; new-customer hold; DG/charter/OOG/booking docs never auto; time-of-day; HOLD timeout ⇒ no send; promotion only on measured pass^k + approved-unedited rate; one-click demotion |
| G4 | Clarification has no hold/chase state | wv-email, wv-rel, db-hazmat | P4 | States `awaiting_customer` → reminder cadence (tenant setting) → stop on reply → expire to `abandoned`; standing customer requirements as reviewed facts (P3 identity); keep ≤ 2 template rounds |
| G5 | Ingestion lacks a pre-live validation queue | fy-sheets, c1-rma, fr-fwd, fr-upload | P2 | Sheet triage (simple / mapped template / AI-proposed / human); business-rule checks before activation (validity required — no UFN; weight breaks monotonic; surcharge codes known; lane coverage diff vs previous snapshot); `needs_attention` queue; activation is a human act |
| G6 | Connector contract undefined | k-guide, k-failsafe, k-test, k-trace | P2 | `Connector { metadata, capabilities, settingsSchema, fetch(): {tariffs, messages} }`; registry, not dynamic imports from tenant config; failures become `messages` that make the gate escalate only that option; recorded-fixture tests per connector; one trace row per external call |
| G7 | Escalations lack a brief | db-hazmat | P4 | Render a code-built brief: extracted fields, missing fields + whether asked, triggering gate/policy rule, near-miss rates, eligible carriers. No model-suggested price |
| G8 | Lifecycle details beyond P5 headline | erp-rev, erp-active, erp-expire, odoo-sign, db-expiry, c1-book, p44-spec | P5 | `Q-<n>-R<k>` revisions, one active, Lost cascades; daily expiry job skipping booked quotes; accept link refuses expired quotes and records signer/time; tenant late-acceptance rule (re-price on current snapshot vs honour); booking re-checks the issued snapshot vs the current one and flags drift; API exposes `effective_at`, `expires_at`, FX audit |
| G9 | Margin and local-charge dimensions | c1-rms, c1-multi, fy-blog, qt-quote | P3 (customer identity) + P1c | MarginRule match on customer group, branch, zone; Incoterm-keyed local-charge templates keyed by place; still sell-only adjustment lines with receipts |
| G10 | Attachments + thread linkage | nx-quote, nx-cw, qt-int | P4 | Quarantined attachment extraction (xlsx/pdf); reply in the original thread; store external refs (Graph conversation id, later TMS ref) on the quote |
| G11 | TMS as system of record | nx-cw, wv-cw, c1-api | P5 outbox port, P9 adapters | Design the P5 booking outbox as a `TmsWriter` port (idempotent, approval-gated, least privilege as Nexcade's TRN-first CargoWise user) so P9 adapters plug in |
| G12 | Public accuracy reporting | nx-quote, C claims everywhere | P7/P8 | Publish the provider × golden-set matrix *with scope* (fixtures, k, date, model) — a differentiator in a market of unmethodical claims |
| G13 | Maintainer-capacity risk of an OSS release | k-readme | P8 | SECURITY.md with a supported-versions policy, Dependabot + CodeQL, minimal dependency surface, an explicit "maintenance mode" plan before launch |

## (d) Open questions and unverified claims
- Clarification: is any vendor's follow-up templated or free LLM text? None says [U]. How do they stop customer replies
  (untrusted) from steering later steps? Not documented anywhere.
- Autonomy thresholds: no vendor publishes numbers (except DCS's €1K/€5K defaults); how "earned on live traffic" is
  measured is undisclosed (Nexcade, cargo.one) [U].
- cargo.one's "four in five … without a person touching them" — over which quote population and lanes? [C]. Its carrier
  counts contradict each other on one page (75/76 airlines; 10/25/30 liners) [C].
- [C] with no method: Wove 99.9% extraction, 15-min turnaround; Freightos 20×, 3× win-rate; Freightify < 30 s / < 15 s /
  < 1 min quotes, 92%, 30% win-ratio; Quotiss 3.3M quotes; Debales < 60 s, 80–90% coverage, 12–22% win-rate lift;
  5U 85–95% automation [S]; Raft 5×, 20M tasks.
- [U]: Freightos UFN default and Tariff Manager statuses (help articles now 404, read from search index); Freightify
  RateOS GA status and Outlook add-in; Raft email auto-quote assistant; Wove quote API (public API covers documents,
  shipments, tariffs only); Quotiss rate-import mechanics and API.
- Is TMS-as-record (Wove, Nexcade) a must for mid-size forwarders, or is our own quote store acceptable until P9?
  Needs a design-partner answer, not research.
- inbox-zero dropped its approval queue for *labelling/archiving* rules; whether a similar "drafts in mailbox, measure
  similarity" mode is acceptable for priced quotes is an owner decision (our invariant 6 says no until earned).
- Every freight rule above (fuel split, late acceptance, local-charge templates) is an ASSUMPTION for
  `docs/ASSUMPTIONS.md` before it becomes engine behaviour.

## Sources
[k-readme]: https://github.com/karrioapi/karrio/blob/15f724fe5f192b3ff83b669829f7d8bd07bba147/README.md#L1-L16
[k-guide]: https://github.com/karrioapi/karrio/blob/15f724fe5f192b3ff83b669829f7d8bd07bba147/CARRIER_INTEGRATION_GUIDE.md#L5-L47
[k-meta]: https://github.com/karrioapi/karrio/blob/15f724fe5f192b3ff83b669829f7d8bd07bba147/modules/sdk/karrio/core/metadata.py#L20-L66
[k-plugins]: https://github.com/karrioapi/karrio/blob/15f724fe5f192b3ff83b669829f7d8bd07bba147/modules/sdk/karrio/core/plugins.py#L91-L135
[k-rate]: https://github.com/karrioapi/karrio/blob/15f724fe5f192b3ff83b669829f7d8bd07bba147/modules/sdk/karrio/api/interface.py#L312-L381
[k-failsafe]: https://github.com/karrioapi/karrio/blob/15f724fe5f192b3ff83b669829f7d8bd07bba147/modules/sdk/karrio/api/interface.py#L56-L82
[k-filter]: https://github.com/karrioapi/karrio/blob/15f724fe5f192b3ff83b669829f7d8bd07bba147/modules/sdk/karrio/api/interface.py#L94-L113
[k-test]: https://github.com/karrioapi/karrio/blob/15f724fe5f192b3ff83b669829f7d8bd07bba147/modules/connectors/ups/tests/ups/test_rate.py#L14-L41
[k-trace]: https://github.com/karrioapi/karrio/blob/15f724fe5f192b3ff83b669829f7d8bd07bba147/modules/core/karrio/server/tracing/models.py#L10-L51
[fb-rate]: https://github.com/fleetbase/fleetops/blob/3cd31a21883ea86668ad58c0da9c04cc417a074e/server/src/Models/ServiceRate.php#L52-L238
[fb-algo]: https://github.com/fleetbase/fleetops/blob/3cd31a21883ea86668ad58c0da9c04cc417a074e/server/src/Models/ServiceRate.php#L792-L803
[fb-round]: https://github.com/fleetbase/fleetops/blob/3cd31a21883ea86668ad58c0da9c04cc417a074e/server/src/Models/ServiceRate.php#L1112-L1115
[fb-quote]: https://github.com/fleetbase/fleetops/blob/3cd31a21883ea86668ad58c0da9c04cc417a074e/server/src/Models/ServiceQuote.php#L61-L74
[fb-ttl]: https://github.com/fleetbase/fleetops/blob/3cd31a21883ea86668ad58c0da9c04cc417a074e/server/src/Http/Controllers/Api/v1/ServiceQuoteController.php#L387-L427
[fb-best]: https://github.com/fleetbase/fleetops/blob/3cd31a21883ea86668ad58c0da9c04cc417a074e/server/src/Http/Controllers/Api/v1/ServiceQuoteController.php#L553-L556
[cff-readme]: https://github.com/DCS-Premium-Freight-SRL/claude-for-freight/blob/8f5f5d960c93667cb4265caa95ae62afd41e5c70/README.md
[cff-loop]: https://github.com/DCS-Premium-Freight-SRL/claude-for-freight/blob/8f5f5d960c93667cb4265caa95ae62afd41e5c70/freight-forwarding/agents/rfq-inbox-watcher.md#L26-L45
[cff-class]: https://github.com/DCS-Premium-Freight-SRL/claude-for-freight/blob/8f5f5d960c93667cb4265caa95ae62afd41e5c70/freight-forwarding/agents/rfq-inbox-watcher.md#L47-L68
[cff-value]: https://github.com/DCS-Premium-Freight-SRL/claude-for-freight/blob/8f5f5d960c93667cb4265caa95ae62afd41e5c70/freight-forwarding/agents/rfq-inbox-watcher.md#L90-L92
[cff-principle]: https://github.com/DCS-Premium-Freight-SRL/claude-for-freight/blob/8f5f5d960c93667cb4265caa95ae62afd41e5c70/docs/authority-matrix.md#L11-L25
[cff-matrix]: https://github.com/DCS-Premium-Freight-SRL/claude-for-freight/blob/8f5f5d960c93667cb4265caa95ae62afd41e5c70/docs/authority-matrix.md#L27-L67
[cff-impl]: https://github.com/DCS-Premium-Freight-SRL/claude-for-freight/blob/8f5f5d960c93667cb4265caa95ae62afd41e5c70/docs/authority-matrix.md#L101-L120
[cff-limits]: https://github.com/DCS-Premium-Freight-SRL/claude-for-freight/blob/8f5f5d960c93667cb4265caa95ae62afd41e5c70/docs/authority-matrix.md#L140-L150
[erp-rev]: https://github.com/frappe/erpnext/blob/2d1fa33ec134b3d25e50f23d2226bed427eb268c/erpnext/selling/doctype/quotation/quotation.py#L140-L151
[erp-revval]: https://github.com/frappe/erpnext/blob/2d1fa33ec134b3d25e50f23d2226bed427eb268c/erpnext/selling/doctype/quotation/quotation.py#L212-L243
[erp-valid]: https://github.com/frappe/erpnext/blob/2d1fa33ec134b3d25e50f23d2226bed427eb268c/erpnext/selling/doctype/quotation/quotation.py#L199-L206
[erp-lost]: https://github.com/frappe/erpnext/blob/2d1fa33ec134b3d25e50f23d2226bed427eb268c/erpnext/selling/doctype/quotation/quotation.py#L368-L405
[erp-auth]: https://github.com/frappe/erpnext/blob/2d1fa33ec134b3d25e50f23d2226bed427eb268c/erpnext/selling/doctype/quotation/quotation.py#L419-L429
[erp-active]: https://github.com/frappe/erpnext/blob/2d1fa33ec134b3d25e50f23d2226bed427eb268c/erpnext/selling/doctype/quotation/quotation.py#L431-L439
[erp-expire]: https://github.com/frappe/erpnext/blob/2d1fa33ec134b3d25e50f23d2226bed427eb268c/erpnext/selling/doctype/quotation/quotation.py#L622-L650
[erp-hooks]: https://github.com/frappe/erpnext/blob/2d1fa33ec134b3d25e50f23d2226bed427eb268c/erpnext/hooks.py#L581-L582
[erp-authctl]: https://github.com/frappe/erpnext/blob/2d1fa33ec134b3d25e50f23d2226bed427eb268c/erpnext/setup/doctype/authorization_control/authorization_control.py#L24-L62
[erp-pr]: https://github.com/frappe/erpnext/blob/2d1fa33ec134b3d25e50f23d2226bed427eb268c/erpnext/accounts/doctype/pricing_rule/utils.py#L359-L378
[erp-rfq]: https://github.com/frappe/erpnext/blob/2d1fa33ec134b3d25e50f23d2226bed427eb268c/erpnext/buying/doctype/request_for_quotation/request_for_quotation.py#L187-L235
[odoo-valid]: https://github.com/odoo/odoo/blob/3922afef920551da1e149ad9976a06e666351c02/addons/sale/models/sale_order.py#L166-L173
[odoo-exp]: https://github.com/odoo/odoo/blob/3922afef920551da1e149ad9976a06e666351c02/addons/sale/models/sale_order.py#L1114-L1124
[odoo-sign]: https://github.com/odoo/odoo/blob/3922afef920551da1e149ad9976a06e666351c02/addons/sale/models/sale_order.py#L2388-L2408
[odoo-confirm]: https://github.com/odoo/odoo/blob/3922afef920551da1e149ad9976a06e666351c02/addons/sale/models/sale_order.py#L1623-L1658
[odoo-portal]: https://github.com/odoo/odoo/blob/3922afef920551da1e149ad9976a06e666351c02/addons/sale/controllers/portal.py#L348-L383
[odoo-decline]: https://github.com/odoo/odoo/blob/3922afef920551da1e149ad9976a06e666351c02/addons/sale/controllers/portal.py#L414-L425
[ai-schema]: https://github.com/langchain-ai/agent-inbox/blob/f1616f3e7998e7e4fd574545b9558554d88d9c49/README.md#L56-L119
[eaia-graph]: https://github.com/langchain-ai/executive-ai-assistant/blob/758db7174223da7864feea7c9f8d1aba12923037/eaia/main/graph.py#L30-L186
[eaia-save]: https://github.com/langchain-ai/executive-ai-assistant/blob/758db7174223da7864feea7c9f8d1aba12923037/eaia/main/human_inbox.py#L61-L70
[eaia-edit]: https://github.com/langchain-ai/executive-ai-assistant/blob/758db7174223da7864feea7c9f8d1aba12923037/eaia/main/human_inbox.py#L199-L230
[eaia-reflect]: https://github.com/langchain-ai/executive-ai-assistant/blob/758db7174223da7864feea7c9f8d1aba12923037/eaia/reflection_graphs.py#L8-L92
[eaia-fewshot]: https://github.com/langchain-ai/executive-ai-assistant/blob/758db7174223da7864feea7c9f8d1aba12923037/eaia/main/fewshot.py#L32-L40
[iz-rule]: https://github.com/elie222/inbox-zero/blob/7d552e74b1786e0b8c660cb342e8dd694b417771/apps/web/prisma/schema.prisma#L711-L770
[iz-auto]: https://github.com/elie222/inbox-zero/blob/7d552e74b1786e0b8c660cb342e8dd694b417771/apps/web/prisma/schema.prisma#L719
[iz-hist]: https://github.com/elie222/inbox-zero/blob/7d552e74b1786e0b8c660cb342e8dd694b417771/apps/web/prisma/schema.prisma#L807-L836
[iz-group]: https://github.com/elie222/inbox-zero/blob/7d552e74b1786e0b8c660cb342e8dd694b417771/apps/web/prisma/schema.prisma#L1091-L1108
[iz-mem]: https://github.com/elie222/inbox-zero/blob/7d552e74b1786e0b8c660cb342e8dd694b417771/apps/web/prisma/schema.prisma#L1406-L1436
[iz-dsl]: https://github.com/elie222/inbox-zero/blob/7d552e74b1786e0b8c660cb342e8dd694b417771/apps/web/prisma/schema.prisma#L1509-L1527
[iz-enum]: https://github.com/elie222/inbox-zero/blob/7d552e74b1786e0b8c660cb342e8dd694b417771/apps/web/prisma/schema.prisma#L2345-L2365
[iz-status]: https://github.com/elie222/inbox-zero/blob/7d552e74b1786e0b8c660cb342e8dd694b417771/apps/web/prisma/schema.prisma#L2417-L2424
[iz-memdoc]: https://github.com/elie222/inbox-zero/blob/7d552e74b1786e0b8c660cb342e8dd694b417771/.cursor/rules/features/reply-memory.mdc
[rfp-schema]: https://github.com/run-llama/auto_rfp/blob/a9431b3ba03b28eabc4b315e27522aaa57735b26/prisma/schema.prisma#L112-L146
[oab-order]: https://github.com/CatchTheTornado/open-agents-builder/blob/a26afcee12475ad31f2136db4088e5f200bb4644/src/tools/createOrderTool.ts#L66-L145
[ib]: https://github.com/piratuks/invoice-builder
[cm]: https://github.com/AgileShift/cargo_management/tree/ae447a4dd72376eb07fe90d532fe0cb5bb9657f6
[hl]: https://github.com/humanlayer/humanlayer
[c1-rms]: https://www.cargo.one/forwarders/solutions/rate-management-system
[c1-quote]: https://www.cargo.one/ai/forwarder-quoting-workflow
[c1-multi]: https://www.cargo.one/forwarders/solutions/multimodal-quoting
[c1-proc]: https://www.cargo.one/ai/forwarder-rate-procurement-agent
[c1-rma]: https://www.cargo.one/ai/forwarder-rate-management-agent
[c1-book]: https://www.cargo.one/ai/forwarder-booking-agent
[c1-org]: https://www.cargo.one/blog/building-ai-with-organizational-intelligence
[c1-blog]: https://www.cargo.one/blog/the-first-great-answer-wins
[c1-sum]: https://www.cargo.one/blog/summer-2025-complete-rate-management-enables-ai-powered-quoting
[c1-api]: https://www.cargo.one/forwarders/solutions/api-tms-integration
[nx-prod]: https://nexcade.ai/product/
[nx-quote]: https://nexcade.ai/solutions/freight-quote-automation/
[nx-cw]: https://nexcade.ai/integrations/cargowise/
[wv-email]: https://wove.com/email-automation
[wv-cw]: https://wove.com/cargowise-one-off-quote-automation
[wv-rel]: https://wove.com/releases
[wv-case]: https://wove.com/blog/case-study-wove-explorate-rate-ingestion
[wv-eng]: https://wove.com/blog/claude-agent-production-database
[wv-ff]: https://wove.com/solutions/freight-forwarders
[fr-fwd]: https://www.freightos.com/forwarders/
[fr-rq]: https://www.freightos.com/forwarders/rate-quote
[fr-upload]: https://intercom.help/webcargo/en/articles/6364354-how-to-upload-rates
[fr-help]: https://intercom.help/webcargo/en/articles/5210862-how-to-edit-request-updates-and-manage-your-quotations
[fr-api]: https://ship.freightos.com/api/shippingCalculator
[fr-blog]: https://www.freightos.com/freight-resources/beyond-the-ai-hype-the-operational-blueprint-for-freight-forwarding-intelligence/
[fy-sheets]: https://www.freightify.com/blog/the-right-answer-to-carrier-rate-sheet-processing
[fy-blog]: https://freightify.com/blog/freight-quoting-has-evolved-but-most-teams-are-still-solving-yesterdays-problem
[fy-rateos]: https://freightify.com/intelligent-rate-engine
[fy-quote]: https://www.freightify.com/products/core-platform/quotation
[qt-quote]: https://quotiss.com/product/quoting/
[qt-int]: https://quotiss.com/product/integrations/
[qt-ltl]: https://quotiss.com/solutions/ltl-freight
[qt-crm]: https://quotiss.com/product/crm/
[db-hazmat]: https://debales.ai/blog/hazmat-special-handling-quotes-auto-quote-vs-escalate
[db-tiers]: https://debales.ai/blog/ai-agent-inventory-risk-tiers-logistics-ops
[db-expiry]: https://debales.ai/blog/quote-expiry-windows-daily-diesel-moves
[db-quote]: https://debales.ai/blog/agentic-ai-freight-quoting-sub-60-second-quote-to-tender
[db-brok]: https://debales.ai/industry/freight-brokerage
[p44-spec]: https://developers.project44.com/_spec/api-reference/@v4/api-docs.json?download
[p44-proc]: https://www.project44.com/de/?p=76565
[p44-launch]: https://www.project44.com/press-releases/project44-launches-ai-agent-portfolio-at-decision44-built-on-a-decade-of-context-skills-and-orchestration/
[5u]: https://5u.ai/product
[5u-s]: https://www.techtimes.com/articles/321849/20260728/freight-forwarding-ai-workers-munich-startup-raises-32m-backed-dhl-maersk-execs.htm
[raft]: https://raft.ai/resources/decision-trace-keep-operators-expertise
[gs]: https://intelligencehelp.triumph.io/en/articles/8028558-confidence-level
