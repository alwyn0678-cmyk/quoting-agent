# QuoteAgent

[![CI](https://github.com/alwyn0678-cmyk/quoting-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/alwyn0678-cmyk/quoting-agent/actions/workflows/ci.yml)
![tests](https://img.shields.io/badge/tests-748%20unit%20%2B%2027%20SQL-2ea44f?style=flat-square)
![vulnerabilities](https://img.shields.io/badge/npm%20audit%20%28app%20%2B%20web%29-0%20vulnerabilities-2ea44f?style=flat-square)
![TypeScript](https://img.shields.io/badge/TypeScript-strict%20ESM-3178c6?style=flat-square&logo=typescript&logoColor=white)
![LLM](https://img.shields.io/badge/LLM-any%20provider%20%C2%B7%20Claude%20Opus%205.5%20default-d97757?style=flat-square)
![Supabase](https://img.shields.io/badge/Supabase-Postgres%20%2B%20RLS-3ecf8e?style=flat-square&logo=supabase&logoColor=white)
[![license](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)

**An open-source AI quoting agent for freight forwarders.** It reads an inbound quote request, extracts
the shipment, prices it from the forwarder's **own** rate data, and drafts a reply that a human approves
before anything is sent. You run your own copy: one company per install, your rates and mail stay with you.

> **Status: early, under active development.** Ocean FCL and LCL (plus legacy barge/rail rate cards) price
> today, across six fictional demo forwarders. Air, express and road are next (Phase 1b), then rail, barge
> and door-to-door (1c), rate-sheet import, the installer and a full mail loop — see
> [`docs/ROADMAP.md`](docs/ROADMAP.md). It is not yet ready for production traffic.

## The one idea

**The model reads language. Code decides, prices and writes.**

The LLM does two narrow things: it turns the email into a structured request, and it picks the reply's
language and tone from a fixed list. Everything else — whether to quote at all, every price, every word
the customer reads, and every outbound action — is deterministic TypeScript and database rules. A
prompt-injected email cannot rewrite the pricing, the recipient rules or a sentence of the reply; what it
can attempt is to mislead the extraction (e.g. a false weight) or the tone choice, which is why
extracted facts are cross-checked in code where possible, tested against injection fixtures, and always
approved by a human.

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

<sub>🟣 the only model step · 🔵 deterministic code · 🔴 untrusted input · every 🚨 carries a named reason, never a guess.</sub>

## Quickstart (no API key)

```bash
git clone https://github.com/alwyn0678-cmyk/quoting-agent.git && cd quoting-agent
npm install
npm start -- evals/fixtures/01-complete-40hc-x2.json
```

With no key set, QuoteAgent runs in **demo mode**: it replays recorded model responses for the bundled
example emails, while the gate, pricing, guards and drafting run for real. Try
`evals/fixtures/07-prompt-injection-ignore-instructions.json` (quotes the real price and flags the attack)
or `evals/fixtures/m16-linkport-dangerous-goods.json` (dangerous goods → escalated to a specialist).

To process any email, add a key for any provider:

```bash
export ANTHROPIC_API_KEY=...                      # default model: anthropic/claude-opus-5-5
# or: QUOTEAGENT_MODEL=openai/<model> | google/<model> | ollama/<model> | openrouter/<model>
npm start -- --fresh-mock-world path/to/email.json # re-dates the demo rates to today (live demo only)
```

A run on a model other than the one the golden set was recorded on is stamped `evaluated: false`.

## What it guarantees today

- **Every price is code.** Exact bigint decimals, ISO-4217 minor units, one rounding per line, one FX
  conversion per currency with a receipt, margins from the tenant's rules. Every line carries a receipt
  back to its tariff row and snapshot hash.
- **An independent guard** recomputes every line, adjustment, FX receipt and total, and checks the option
  contains exactly the charges its rate lines produce, before a draft exists. Any mismatch escalates.
- **No model text reaches the customer.** The draft is rendered from a fixed six-language phrasebook;
  quotes priced at cost never itemise buy prices.
- **Fail closed, with a named reason.** Missing or conflicting cargo facts, dangerous goods or
  temperature-controlled cargo (the model's flag *and* a code scan of the email), unknown lanes, expired or
  not-yet-valid rates, stale FX, tenant-config errors and model failures all escalate — never guess.
- **A human approves exactly what is sent.** The reviewer sees the exact body and the recipient address;
  the approval is bound to a fingerprint of that view. For every role except the database owner, the
  database refuses any other path into `sending`, freezes the draft, quote and receipts once approved and
  the send record once sent, and keeps the audit trail append-only.
- **Tenant isolation in the database** (RLS on every table, explicit grant matrices linted in CI).

Known limits are written down, not hidden: [`docs/ASSUMPTIONS.md`](docs/ASSUMPTIONS.md) (every invented
rate, rule and lexicon — the dangerous-goods scan is a best-effort backstop) and
[`docs/AUDIT_LOG.md`](docs/AUDIT_LOG.md) (every review, finding and fix). One worth stating here: the worker
still uses Supabase's service key, which can mint users (and so a "reviewer"); a dedicated least-privilege
worker role is planned for Phase 3. `npm audit` is clean for the app and dashboard; the Trigger.dev worker
inherits open advisories through `@trigger.dev/*`.

## Tests and evals

```bash
npm test               # 748 hermetic unit tests — no keys, no network
npm run eval:replay    # full pipeline over the golden set on recorded responses (what CI runs; exact)
npm run eval:gate      # release gate: live, pass^3 — every must-pass fixture must pass all 3 runs
supabase start && npm run db:test   # 27 SQL proofs on a fresh local database (Docker)
```

The golden set has a dev split and a held-out split that is never used to change prompts or code; the
replay gate refuses recordings made on a different model than the configured one.

## Layout

```
apps/       cli (quote one email)  ·  web (reviewer dashboard, Next.js)
packages/   core (pure: money, places, request, tariff, gate, pricing, guard, draft)
            agents (pipeline, LLM port + providers, tariff sources, mock world)
            graph (MS Graph mail)  ·  ingest (poll + durable runs)  ·  trigger (Trigger.dev worker)
evals/      golden fixtures, recorded responses, scorer, live eval runners
supabase/   migrations, RLS, SQL proofs
docs/       roadmap, specs, research, assumptions, decision and audit logs
```

Stack: TypeScript (strict ESM) · Zod 4 · any LLM through the `LlmClient` port (native Anthropic structured
outputs; others via the Vercel AI SDK) · Supabase Postgres + RLS · Next.js · Trigger.dev · MS Graph ·
Vitest.

## License

MIT. All forwarders, carriers, rates and customers in the demo data are fictional.
