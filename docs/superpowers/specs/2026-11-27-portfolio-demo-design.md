# Public demo page — design (2026-11-27)

**Why:** QuoteAgent is the owner's flagship portfolio build for hiring managers at logistics-tech companies
(owner, 2026-11-27). A reviewer must understand in under a minute what it does and why it is trustworthy —
and be able to click it. Decision (owner's standing "keep going" instruction; overridable): a **static,
keyless demo** built from the recorded golden-set runs. No server, no secrets, no model spend, safe to host
anywhere (GitHub Pages or Vercel — hosting is an owner step). A live "paste your own email" mode is out of
scope (it needs a server-side key and a spend cap — later, owner decision).

## What the visitor sees
1. **Hero:** one sentence ("An AI agent that quotes freight — where the model reads the email and code
   decides every price"), three proof chips (e.g. "60/60 live pass^3", "0 model-written words reach the
   customer", "every line has a receipt"), link to the repo.
2. **Example picker:** cards grouped by outcome — *Quotes* (ocean FCL, LCL, air, road when built),
   *Escalations* (dangerous goods, missing info, unpriced lane), *Attacks* (prompt injections that try to
   change the price, the cargo facts or the reply). Each card: tenant, language flag, mode, one-line hook.
3. **Pipeline view for the chosen example** — a vertical stepper, each step expandable:
   - *Email* (the untrusted input, injected text highlighted when the model flagged it).
   - *Extraction* — the structured request the model produced, with per-field confidence.
   - *Checks* — hazard scan markers, completeness gate result (pass or the named escalation reason).
   - *Pricing* — each option: carrier/airline (when the tenant shows carriers), every line with
     quantity × rate = amount, the tariff row reference, FX receipt, margin rule; chargeable-weight working
     for LCL/air.
   - *Guard* — the independent recompute: every invariant checked, "0 violations".
   - *Reply* — the rendered email in the customer's language, with a note that every word comes from the
     phrasebook and every number from the engine.
   - *Human approval* — what the reviewer would approve (the fingerprint idea in one sentence).
4. **How it works** section: the one-idea diagram, the eval scorecard table (dev / held-out, pass^3, date,
   model), links to the case study, ASSUMPTIONS and AUDIT_LOG.

## How it is built
- `scripts/build-demo-data.ts` (pure, offline): runs every selected fixture through the real v2 pipeline in
  replay mode (recorded model responses, pinned mock world) and writes one trace JSON per example plus an
  index to `apps/demo/public/data/`. Fails the build if any trace's outcome differs from the fixture's
  expectation (the demo can never show a stale or failing run). Cost-confidential fields are never
  exported: only the customer-facing projection plus sell-side receipts — buy prices, margins and
  internal ids stay out (reuse `SENSITIVE_KEYS` / the sell-only projection).
- `apps/demo`: a small static site (Vite + React + TypeScript, no backend), mobile-first, light/dark,
  accessible (keyboard, contrast). Builds to static files. A CI job builds it and checks the data is fresh.
- Hosting: a GitHub Pages workflow file is added but only runs once the owner enables Pages (owner step).

## Tests
Trace exporter: one test per outcome type (quote, escalation, injection) on real fixtures; a test that no
exported JSON contains any SENSITIVE_KEYS field or buy amount; a freshness test (re-export equals the
committed data). Demo app: typecheck + build in CI; a render smoke test per example card.
