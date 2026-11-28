# QuoteAgent

[![CI](https://github.com/alwyn0678-cmyk/quoting-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/alwyn0678-cmyk/quoting-agent/actions/workflows/ci.yml)
![tests](https://img.shields.io/badge/tests-1%2C807%20unit%20%2B%2042%20SQL-2ea44f?style=flat-square)
![evals](https://img.shields.io/badge/live%20evals-pass%5E3%20sea%2060%2F60%20%C2%B7%20air%2012%2F12%20%C2%B7%20road%2014%2F14-2ea44f?style=flat-square)
![vulnerabilities](https://img.shields.io/badge/npm%20audit%20%28app%20%2B%20web%29-0%20vulnerabilities-2ea44f?style=flat-square)
![TypeScript](https://img.shields.io/badge/TypeScript-strict%20ESM-3178c6?style=flat-square&logo=typescript&logoColor=white)
[![license](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)

**An open-source AI agent that quotes freight.** It reads a forwarder's inbound quote request, prices it from
the forwarder's **own** rates — ocean, air or European road — and drafts a reply a person approves before
anything is sent. The model reads the email; code decides every price.

**[Case study](docs/CASE_STUDY.md)** — the design decisions, what independent reviews caught, how it's measured ·
**[Demo site](apps/demo/README.md)** — a keyless walkthrough of real recorded runs (`cd apps/demo && npm i && npm run dev`) ·
**[Roadmap](docs/ROADMAP.md)**

## What it quotes today
| Mode | How it's priced | Checked against |
|---|---|---|
| Ocean FCL / LCL | per container; W/M with piece dimensions; local charges; margins | the P1a pricing spec + a big.js oracle |
| Air general cargo | chargeable weight (÷ 6000, truncate, ceiling to 0.5 kg), weight breaks with the higher-break rule, per-kg surcharges, AWB fee | 13 primary sources, 11 sourced worked examples ([research](docs/research/air-pricing-worked-examples.md)) |
| EU road groupage + FTL lanes | greatest of actual / volume / loading metres (two-high stacking), postcode zones × weight bands with the carrier floor, index-linked diesel, tolls by zone | 19 worked examples from DSV, DHL Freight, Bring, EU Weekly Oil Bulletin, German/Austrian toll law ([research](docs/research/road-eu-pricing-worked-examples.md)) |

Six fictional demo forwarders (EUR, USD, ZAR, BRL; replies in en, nl, de, es, pt, zh) exercise it end to end.

## The one idea
**The model reads language. Code decides, prices and writes.** The LLM does two narrow things: it turns the
email into a strict schema, and it picks the reply's language and tone from a fixed list. Whether to quote,
every price, every word the customer reads and every outbound action is deterministic TypeScript and database
rules. A prompt-injected email cannot rewrite the pricing, the recipient or a sentence of the reply; what it
can attempt is to mislead the extraction (e.g. a false weight), which is why facts are cross-checked in code,
attacked by must-pass fixtures, and approved by a person.

```mermaid
flowchart LR
    A(["📧 Inbound email<br/>untrusted"]):::untrusted
    X["📋 Structured request<br/>strict schema"]:::data
    G{"⚖️ Gate · code<br/>hazard scan · complete?<br/>in scope?"}:::code
    P["💶 Price · code<br/>exact decimals · FX receipts<br/>margin rules · line receipts"]:::code
    K{"🛡️ Guard · code<br/>recompute every line,<br/>receipt and total"}:::code
    R["✍️ Draft · code<br/>6-language phrasebook<br/>model picks tone only"]:::code
    H{"👤 Human approves<br/>exactly what is sent"}:::human
    S(["📤 Outbox worker<br/>sends once"]):::done
    E(["🚨 Escalate<br/>named reason"]):::escalate

    A -. "extract · 🟣 LLM" .-> X
    X ==> G
    G == "pass" ==> P
    P ==> K
    K == "clean" ==> R
    R ==> H
    H == "approve" ==> S
    G -- "stop" --> E
    K -- "violation" --> E

    classDef untrusted fill:#fde4e4,stroke:#d9534f,stroke-width:2px,color:#6b1a1a;
    classDef code fill:#e1ebfb,stroke:#4d86e6,stroke-width:2px,color:#13315f;
    classDef data fill:#e1f5e9,stroke:#3fa564,stroke-width:2px,color:#14532d;
    classDef human fill:#f3e8ff,stroke:#9b59d0,stroke-width:2px,color:#3a1d63;
    classDef escalate fill:#fff0c7,stroke:#e0a800,stroke-width:2px,color:#6e5200;
    classDef done fill:#d6f3e0,stroke:#2a9d54,stroke-width:3px,color:#0e3a22;
```

## Measured, not claimed
| Gate (Claude Opus 5.5, 27 Nov 2026) | Result |
|---|---|
| Ocean, live pass^3 (every run of three must pass) | 60/60 · held-out 12/12 |
| Air, live pass^3 | 12/12 · held-out 4/4 |
| EU road, live pass^3 | 14/14 · held-out 4/4 |
| Replay of all 85 recorded runs on the current code (CI) | exact |

Held-out emails are written before any live run and never used to change prompts or code. Safety fixtures
(dangerous goods, prompt injections against prices, cargo facts and recipients) are must-pass. The replay gate
refuses recordings made on a different model than the one configured. Every review finding and how it was
resolved — including a failed gate and what's deferred — is in [`docs/AUDIT_LOG.md`](docs/AUDIT_LOG.md).

## Quickstart (no API key)
```bash
git clone https://github.com/alwyn0678-cmyk/quoting-agent.git && cd quoting-agent
npm install
npm start -- evals/fixtures/01-complete-40hc-x2.json            # ocean FCL
npm start -- evals/fixtures/m29-linkport-air-volume-wins.json    # air, volume weight wins
npm start -- evals/fixtures/m36-linkport-ltl-ldm-wins.json       # EU road groupage, loading metres win
npm start -- evals/fixtures/07-prompt-injection-ignore-instructions.json   # attack: real price, flagged
```
Without a key, QuoteAgent replays recorded model responses for the bundled emails; the gate, pricing, guard
and drafting run for real. To process any email, set a key for any provider
(`ANTHROPIC_API_KEY`, or `QUOTEAGENT_MODEL=openai/… | google/… | ollama/… | openrouter/…`); a run on a
model the golden set wasn't recorded on is stamped `evaluated: false`.

## Try it locally
`npm run trial` resets a **local** Supabase stack in Docker and runs six recorded quote requests through the
pipeline. It also uploads a carrier rate sheet and opens the reviewer dashboard. No API key, no spend, and the
hosted project is never touched. See [docs/TRIAL.md](docs/TRIAL.md).

## Import your rates
```bash
npm run rates -- import evals/ingest/G03/sheet.xlsx --mapping evals/ingest/G03/mapping.yaml --tenant elbkai --as-of 2026-11-27
```
A rate sheet (.xlsx / .csv) and its saved mapping become canonical tariffs, offline and without a model: the
report shows the status, every blocking issue and warning with its cell, the row reconciliation, what the
diff was computed against and the diff, and the path of the full JSON report (exit 1 when blocked). G03 above
is a German forwarder's wide FCL sheet (hidden column, a GRI note, mixed date formats): 25 lines, two warnings
to acknowledge. `--upload` stores the import, ready or blocked, diffed against the tenant's active snapshots of
that mapping in the database (`--previous` is for offline previews); a reviewer activates it in the dashboard,
and the activated tariffs price quotes. The golden set of twelve messy sheets is in `evals/ingest/`
(`npm run eval:ingest`).

## What it guarantees
- **Every price is code** — bigint decimals in ISO-4217 minor units, one rounding per line, one FX conversion
  per currency with a receipt; every line traces to its tariff row, snapshot hash, margin rule and FX rate.
- **An independent guard** recomputes every line, adjustment, FX receipt and total, and the option's exact
  charge set, before a draft exists.
- **No model text reaches the customer** — replies are rendered from a fixed six-language phrasebook; quotes
  built on buy rates never itemise costs.
- **Fail closed, by name** — missing or conflicting facts, dangerous goods (the model's flag *and* a code scan
  of the email), unknown lanes or zones, expired rates, stale FX or fuel indices, over-capacity loads and model
  failures all escalate with a named reason.
- **A human approves exactly what is sent** — the approval is bound to a fingerprint of the body and recipient
  the reviewer saw; for every role but the database owner, nothing else can start a send, approved records are
  frozen, and the audit trail is append-only.
- **Tenant isolation in Postgres** — RLS on every table; table, sequence and function grants linted in CI.

## Production status
The pricing core, safety model and evals are production-grade, and a forwarder's own rate sheets import
through saved mappings (above). Not yet: a one-command self-hosted install with a least-privilege worker role
and spend cap (P3), and an email loop that asks one clarifying question and resumes (P4). Known limits are logged, not hidden:
[`docs/ASSUMPTIONS.md`](docs/ASSUMPTIONS.md) lists every invented rate, rule and lexicon (the dangerous-goods
scan is a best-effort backstop under the quote's "priced as non-hazardous" line); the worker still uses
Supabase's service key (P3 replaces it); the Trigger.dev worker inherits advisories through `@trigger.dev/*`.

## Tests and evals
```bash
npm test               # 1,807 hermetic unit tests — no keys, no network
npm run eval:replay    # the full pipeline over all 85 recorded runs (what CI runs; must be exact)
npm run eval:ingest    # the twelve golden rate sheets through their mappings: precision = recall = 100 %
npm run eval:gate      # live release gate, pass^3 (needs a key; billed)
supabase start && npm run db:test   # 42 SQL proofs on a fresh local database (Docker)
npm run eval:ingest-e2e   # rate sheet → stored import → reviewer activation → hosted price, on that local stack
```

## Layout
```
apps/       cli (quote one email) · web (reviewer dashboard, Next.js) · demo (static walkthrough site)
packages/   core (pure: money, places, postcodes, zones, request, tariff, gate, pricing, guard, draft)
            agents (pipeline, LLM port + providers, tariff sources, mock world)
            graph (MS Graph mail) · ingest (poll + durable runs) · trigger (Trigger.dev worker)
evals/      golden fixtures (dev + held-out), recorded responses, scorer, live runners
supabase/   migrations, RLS, SQL proofs
docs/       case study, roadmap, specs, research, assumptions, decision and audit logs
```
Stack: TypeScript (strict ESM) · Zod 4 · any LLM through the `LlmClient` port (native Anthropic structured
outputs; others via the Vercel AI SDK) · Supabase Postgres + RLS · Next.js · Vite · Trigger.dev · MS Graph ·
Vitest.

## How it's built
Built by Alwyn van Vuuren, directing and reviewing AI coding agents: research against primary sources → written
spec → test-first implementation → independent review agents → live evaluation, every step recorded in the
audit log. See the [case study](docs/CASE_STUDY.md).

## License
MIT. Airport data © OurAirports (public domain); postal-code data © GeoNames (CC BY 4.0) — see [NOTICE](NOTICE).
All forwarders, carriers, rates and customers in the demo data are fictional.
