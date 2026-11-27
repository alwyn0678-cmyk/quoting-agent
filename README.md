# QuoteAgent

[![CI](https://github.com/alwyn0678-cmyk/quoting-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/alwyn0678-cmyk/quoting-agent/actions/workflows/ci.yml)
![tests](https://img.shields.io/badge/tests-261%20unit%20%2B%2015%20SQL-2ea44f?style=flat-square)
![vulnerabilities](https://img.shields.io/badge/npm%20audit-0%20vulnerabilities-2ea44f?style=flat-square)
![TypeScript](https://img.shields.io/badge/TypeScript-strict%20ESM-3178c6?style=flat-square&logo=typescript&logoColor=white)
![LLM](https://img.shields.io/badge/LLM-any%20provider%20%C2%B7%20Claude%20Opus%205.5%20default-d97757?style=flat-square)
![Supabase](https://img.shields.io/badge/Supabase-pgvector%20%2B%20RLS-3ecf8e?style=flat-square&logo=supabase&logoColor=white)
![Next.js](https://img.shields.io/badge/dashboard-Next.js-000000?style=flat-square&logo=nextdotjs&logoColor=white)
[![license](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)

**An AI agent for a fictional Dutch freight forwarder (Linkport Forwarders BV).** It reads an inbound
FCL ocean-freight quote request (Rotterdam → New York), extracts the structured request, prices it from
a rate card, and drafts a reply — escalating to a human whenever it shouldn't answer on its own.

> **This is a portfolio + learning project.** The bar it's built to is *"explain every component to a
> senior AI engineer without hand-waving"* — not revenue, users, or feature count. So the interesting
> parts are the **judgment calls**, documented below and in [`docs/`](docs/).

## The one idea

**The LLM reads and writes language; deterministic code makes every decision that must be correct.**

Extraction (email → structured request) and drafting (quote → reply prose) are the two LLM boundaries.
Everything between and after them — the quote-vs-escalate decision, the price, the safety guards — is
plain TypeScript that runs the same way every time. The agent is interesting not because it calls a
model, but because of **where it refuses to**.

```mermaid
flowchart LR
    A(["📧 Inbound email<br/>untrusted free text"]):::untrusted
    B["📋 Structured request<br/>constrained schema"]:::data
    G{"⚖️ priceable<br/>& in scope?"}:::code
    P["💶 Price · code<br/>base + surcharges + fees<br/>one auditable €"]:::code
    R[("🔎 Grounding chunks<br/>pgvector · explanations only")]:::data
    D["✍️ Reply prose"]:::llm
    Q{"🛡️ injection ·<br/>price drift ·<br/>canary?"}:::code
    E(["🚨 Escalate<br/>to a human"]):::escalate
    O(["✅ Drafted quote<br/>exact, auditable total"]):::done

    A -. "extract · 🟣 LLM" .-> B
    B == "gate · code" ==> G
    G == "yes" ==> P
    P == "retrieve" ==> R
    R -. "draft · 🟣 LLM" .-> D
    D == "guards · code" ==> Q
    G -- "no" --> E
    Q -- "violation" --> E
    Q == "clean" ==> O

    classDef untrusted fill:#fde4e4,stroke:#d9534f,stroke-width:2px,color:#6b1a1a;
    classDef llm fill:#efe1fb,stroke:#9b59d0,stroke-width:2px,color:#3a1d63;
    classDef code fill:#e1ebfb,stroke:#4d86e6,stroke-width:2px,color:#13315f;
    classDef data fill:#e1f5e9,stroke:#3fa564,stroke-width:2px,color:#14532d;
    classDef escalate fill:#fff0c7,stroke:#e0a800,stroke-width:2px,color:#6e5200;
    classDef done fill:#d6f3e0,stroke:#2a9d54,stroke-width:3px,color:#0e3a22;

    linkStyle 0,4 stroke:#9b59d0,stroke-width:2px;
    linkStyle 6,7 stroke:#d9534f,stroke-width:2px;
    linkStyle 8 stroke:#2a9d54,stroke-width:2.5px;
```

<sub>🟣 **LLM** reads/writes language · 🔵 **deterministic code** makes every decision that must be correct · 🔴 untrusted input · 🟢 verified data. The point is *where it refuses to call the model*.</sub>

## Quickstart

```bash
git clone https://github.com/alwyn0678-cmyk/quoting-agent.git && cd quoting-agent
npm install
npm start -- evals/fixtures/01-complete-40hc-x2.json    # no API key needed (demo mode)
```

With no key set, QuoteAgent runs in **demo mode**: it replays recorded Claude Opus 5.5 responses for
the bundled example emails, while pricing, the gate and every guard run live. Add a key to process any
email, with any provider:

```bash
export ANTHROPIC_API_KEY=sk-ant-...                      # default: anthropic/claude-opus-5-5
# or any provider:  QUOTEAGENT_MODEL=openai/gpt-5.1 | google/gemini-… | ollama/qwen2.5:7b | openrouter/…
```

You'll get a drafted reply with an exact, auditable all-in total — plus a `[usage]` cost line. Try
`04-missing-container-type.json` (escalates: refrigerated cargo goes to a human; its container type is
missing too) or `07-prompt-injection-ignore-instructions.json` (quotes the *real* price and flags the
attack — it does not obey the injected instruction).

```bash
npm test             # 261 offline tests — no keys, no network
npm run eval:replay  # full pipeline over the golden set, replaying recorded responses (what CI runs)
npm run eval         # live golden-set eval on your configured model
npm run eval:gate    # release gate: live, pass^3 (every must-pass fixture passes all 3 runs)
supabase start && npm run db:test   # every SQL proof on a fresh local database (Docker)
```

## Design judgments worth noticing

- **Pricing is deterministic code, never the model.** Exact decimal money in minor units, one rounding
  per line, FX converted once per currency with a receipt, margins per tenant policy — every quote line
  carries a receipt back to its tariff row and snapshot hash, and an independent guard re-checks the
  totals before anything is drafted. An LLM that "usually" prices right is useless to a forwarder.
- **The reply is written by code, not the model.** The model only chooses the reply's language and tone
  from fixed options; every customer-visible word comes from a reviewed six-language phrasebook and every
  number from the engine. An injected email can change a phrase choice — never a price, a promise or a
  recipient. (Retrieval-augmented drafting was retired in P1a for this reason: there is no model prose
  left to ground.)
- **A hard trusted/untrusted boundary — at both LLM steps.** The email is untrusted: extraction reads it
  inside an escaped `<email>` data block, turning free text into a constrained schema. The draft step
  gets engine-verified figures, and the few email-derived text fields it needs (names, lane text,
  commodity) are escaped and confined to a `<customer_fields>` data block of their own.
- **Fail closed, three guard layers.** The gate guarantees a `quote` is priceable; an injection guard
  re-derives the price **against the same card the gate validated** and checks for prompt-leak /
  price-tampering / draft-total drift; a final canary net scans every output. Any violation → drop the
  quote and **escalate to a human**.
- **Everything is a port with a mock-for-tests / live-for-prod pair** — `LlmClient`, `RateEngine`,
  `EmbeddingClient`, `KnowledgeRetriever`, `MailboxReader`. The suite is hermetic (no keys); the demo
  swaps in the real services.
- **Nondeterminism is handled deliberately** — temperature 0, structured (tool-call) output, and
  assertions that are *exact* (numbers/enums), *pass-band* (fuzzy fields), or *predicate* (the draft
  states the exact total, leaks no canary) — **never** exact-string equality on prose.
- **Domain humility.** Every rate, surcharge, and incoterm rule is **invented** and logged in
  [`docs/ASSUMPTIONS.md`](docs/ASSUMPTIONS.md) with a verification path. Nothing domain-specific is
  stated as fact.
- **Audited, adversarially.** Every phase ships through a self-review + independent second-opinion
  gate, reconciled in [`docs/AUDIT_LOG.md`](docs/AUDIT_LOG.md) — including a full-repo hardening sweep
  (five parallel auditors) whose one critical finding came with a composed-pipeline regression test.
  Known gaps are logged there, not hidden.

## Architecture & stack

TypeScript (ESM, strict) · Zod for schemas/validation · any LLM via the `LlmClient` port (native Anthropic
structured outputs; OpenAI, Google, Azure, Bedrock, Ollama, OpenRouter via the Vercel AI SDK) ·
Supabase Postgres + RLS + **pgvector** · Gemini Embedding 2 (768-dim) · Next.js dashboard
(`apps/web`) · Trigger.dev + MS Graph for the autonomous mail path. Tests with Vitest; scripts via `tsx`;
CI runs the hermetic suite + all typecheck roots on every push.

```
apps/        cli (the Phase 0 slice)  ·  web (approval dashboard)
packages/    core (pure pricing/gate/draft)  ·  agents (pipeline, LLM + tariff ports)  ·  graph  ·  ingest  ·  trigger
rates/       the committed Excel rate sheet
evals/       golden fixtures + live eval runners
supabase/    migrations + RLS policies + SQL tests
docs/        design, evals, observability, assumptions, audit trail
```

## Documentation

| Doc | What it covers |
|-----|----------------|
| [AGENT_DESIGN.md](docs/AGENT_DESIGN.md) | the agent architecture and every design judgment above |
| [EVALS.md](docs/EVALS.md) | how it's evaluated — the three layers + nondeterminism strategy |
| [OBSERVABILITY.md](docs/OBSERVABILITY.md) | cost/usage logging, audit log, safety signals, the dashboard |
| [ACCEPTANCE_TESTS.md](docs/ACCEPTANCE_TESTS.md) | spec-as-tests: every promised behaviour as one pass/fail test |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) · [AUTONOMY.md](docs/AUTONOMY.md) | the Phase 1 autonomous path |
| [ASSUMPTIONS.md](docs/ASSUMPTIONS.md) · [DECISION_LOG.md](docs/DECISION_LOG.md) · [AUDIT_LOG.md](docs/AUDIT_LOG.md) | the invented-figure ledger + decision & audit trail |

## Status

**Phase 0** (the CLI vertical slice: email → extract → price → grounded draft) is complete and tested.
**Phase 1** components — Excel→Supabase rate import, the approval dashboard, and the
MS Graph autonomous poll — are built behind the same ports; some live wiring is gated on
account/credential setup. A **2026-07 full-repo audit + hardening sweep** (multi-modal guard fix,
mail-loss pagination, dashboard resilience, SQL hardening migration 0015, 0 npm vulnerabilities) is
documented in [AUDIT_LOG.md](docs/AUDIT_LOG.md). See the docs above for what's live vs. deferred.

## License

MIT (per [DECISION_LOG.md](docs/DECISION_LOG.md) D-01). Domain figures are fictional and invented.
