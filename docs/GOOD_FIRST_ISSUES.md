# Good first issues

These are real, scoped starter tasks, found in the code, the [roadmap](ROADMAP.md) and
[ASSUMPTIONS.md](ASSUMPTIONS.md) (28 Nov 2026).

Each task lists:
- the files to touch
- the acceptance test: the one check that shows it is done

Read [CONTRIBUTING.md](../CONTRIBUTING.md) first, especially the invariants and the replay-mode `export`. Comment
on the matching issue, or open one, before you start, so two people don't pick the same task.

The labels are:
- **code**: TypeScript
- **docs**
- **freight**: domain knowledge; little or no code
- **language**: a native speaker
- **XS–M**: rough size

| # | Task | Labels |
|---|---|---|
| 1 | [The CLI's demo banner says "no API key set" when one is set](#1-the-clis-demo-banner-says-no-api-key-set-when-one-is-set) | code · XS |
| 2 | [Make the replay scripts work on Windows](#2-make-the-replay-scripts-work-on-windows) | code · S |
| 3 | [`--json` output for the quote CLI](#3---json-output-for-the-quote-cli) | code · S |
| 4 | [A first `npm run doctor`](#4-a-first-npm-run-doctor) | code · M |
| 5 | [Bring `docs/EVALS.md` up to date](#5-bring-docsevalsmd-up-to-date) | docs · S |
| 6 | [Bring `docs/ARCHITECTURE.md` up to date](#6-bring-docsarchitecturemd-up-to-date) | docs · M |
| 7 | [Native-speaker review of the reply phrasebook, one language at a time](#7-native-speaker-review-of-the-reply-phrasebook-one-language-at-a-time) | language · S |
| 8 | [Check the incoterm scope lines against Incoterms® 2020](#8-check-the-incoterm-scope-lines-against-incoterms-2020) | freight · S |
| 9 | [Check the LCL W/M ratio and rounding against a published tariff](#9-check-the-lcl-wm-ratio-and-rounding-against-a-published-tariff) | freight · S |
| 10 | [Find a first-party source for FTL per-km pricing](#10-find-a-first-party-source-for-ftl-per-km-pricing) | freight · M |

---

## 1. The CLI's demo banner says "no API key set" when one is set

Run the CLI in replay mode with a key in the environment:
- `QUOTEAGENT_MODEL=demo/replay` (and the two per-step variables)
- `ANTHROPIC_API_KEY=anything`

It prints `DEMO MODE — replaying recorded model responses (no API key set)`. Replay mode was chosen explicitly
and a key *is* set, so the reason in brackets is wrong. The banner should state the real reason: no model
configured, or replay selected.

- **Files:** `apps/cli/src/main.ts`, where the banner is printed. The mode comes from
  `packages/agents/src/llm/resolve.ts` (`resolveLlmFromEnv`).
- **Acceptance test:** a new case in `apps/cli/src/main.test.ts`.
  - Spawn the CLI on `evals/fixtures/m29-linkport-air-volume-wins.json`, with a dummy `ANTHROPIC_API_KEY` and the
    three replay variables.
  - Expect stdout to contain `DEMO MODE`, and not to contain `no API key set`.
  - The existing keyless cases still pass.

## 2. Make the replay scripts work on Windows

`npm run eval:replay` is defined as `QUOTEAGENT_MODEL=demo/replay node …`. That form sets the variable in POSIX
shells only, so the script fails in `cmd.exe` and PowerShell. `eval:record` has the same problem.

The fix: give `evals/run.ts` a `--replay` flag that pins all three model variables to `demo/replay` before
`createLlmFromEnv`. Then define the script as `node --import tsx evals/run.ts --replay`. While there, consider a
`quote:replay` script for the CLI, so the README quickstart needs no `export` line.

- **Files:** `evals/run.ts` (its `parseArgs` options), `package.json`.
- **Acceptance test:** a test that asserts two things:
  - no `package.json` script starts with a `NAME=value` assignment
  - `--replay` resolves to replay mode even with `ANTHROPIC_API_KEY` set (in `evals/run.test.ts`)

  `npm run eval:replay` still reports `85/85`.

## 3. `--json` output for the quote CLI

The CLI prints a human-readable draft. Anyone scripting QuoteAgent, a TMS integration for instance, has to scrape
that text. A `--json` flag should print the structured `AgentOutputV2` instead, including the decision, the
options with their totals, the escalation reason and the injection flag. It should still print nothing else on
stdout.

- **Files:** `apps/cli/src/main.ts` (`parseArgs` options, the `USAGE` text), `apps/cli/src/format.ts`.
- **Acceptance test:** a case in `apps/cli/src/main.test.ts`.
  - Replay `evals/fixtures/07-prompt-injection-ignore-instructions.json --json` and `JSON.parse` stdout.
  - Expect decision `quote`, the first option's total `3520.00` EUR and the injection flag `true`.
  - Expect the demo banner to go to stderr, or nowhere.

## 4. A first `npm run doctor`

The roadmap's Phase 3 includes a `quoteagent doctor` command. A useful first slice reports four things:
- whether Node meets `engines` (≥ 22.9)
- which mode a run would use (replay or live), and which model each step would call
- **which** key variables are set, by name only, never their values
- whether Docker and the Supabase CLI are on the path, for `npm run trial`

- **Files:** a new `scripts/doctor.ts` and a `doctor` script in `package.json`.
  - Reuse `resolveLlmFromEnv` from `packages/agents/src/llm/resolve.ts`.
  - Reuse the `Exec` seam from `scripts/trial/local-stack.ts` so tests need no real shell.
- **Acceptance test:** `scripts/doctor.test.ts`, with an injected env and a fake exec, checks four cases:
  - no key: the report says replay
  - `ANTHROPIC_API_KEY=sk-test-123`: the report names `anthropic/claude-opus-5-5` for both steps, and the output
    never contains `sk-test-123`
  - a mixed `demo` + live route: it reports the same error `resolveLlmFromEnv` throws
  - a missing `docker`: a hint, not a crash

## 5. Bring `docs/EVALS.md` up to date

`docs/EVALS.md` still describes Phase 0. It says 164 tests and 8 fixtures, and mentions `npm run eval:rag`, a
script that no longer exists (RAG was retired in P1a). Today there are:
- 1,807 unit tests
- 85 fixtures, split dev/held-out
- `eval:replay`, `eval:ingest`, `eval:gate`, and the `eval:live-*` / `eval:web-*` runners

The current figures are in the README's "Measured, not claimed" table and in [AUDIT_LOG.md](AUDIT_LOG.md).

- **Files:** `docs/EVALS.md`; `scripts/repo-hygiene.test.ts`.
- **Acceptance test:** extend the documented-commands check in `scripts/repo-hygiene.test.ts` to
  `docs/EVALS.md`. Every `npm run <script>` it names must exist in `package.json`. It fails on today's file, on
  `eval:rag`.

## 6. Bring `docs/ARCHITECTURE.md` up to date

`docs/ARCHITECTURE.md` describes a plan from before Phase 1. It has:
- an `ExcelOnline` adapter
- `packages/orchestration` (the worker lives in `packages/trigger`)
- Sonnet and Haiku per step
- a send path that is simulated only

The current shape is in the README and the [case study](CASE_STUDY.md):
- the pipeline: extract → gate → price → guard → draft
- tariff sources, including imported rate snapshots
- the outbox worker with Graph send
- company settings and roles
- RLS

- **Files:** `docs/ARCHITECTURE.md`. Keep the "Alternatives considered" section as history, marked as such.
- **Acceptance test:** a test (next to the hygiene test) that every repository path named in
  `docs/ARCHITECTURE.md`'s components table exists. It fails on today's `packages/orchestration`.

## 7. Native-speaker review of the reply phrasebook, one language at a time

Customers read only text from a fixed phrasebook, in Dutch, German, Spanish, Portuguese or Chinese. These
translations were machine-written and have never had native review. That gap is logged as ASSUMPTIONS H11, H18,
K26, K31, L63 and L70.

If you write commercial email in one of these languages, a review of that one language is a complete PR. Look at
greetings, the option layout, the incoterm and service lines, and the air and road wording.

- **Files:** `packages/core/src/draft/phrasebook.ts`. Most of the tests that pin exact strings are in
  `packages/core/src/draft/draft.test.ts`; `npm test` finds the rest. The ASSUMPTIONS rows above change status to "reviewed by a native
  speaker (language, date)". `npm run demo:data` regenerates the demo site's data.
- **Acceptance test:**
  - `npm test` passes, with any changed expectations updated in the same PR.
  - `npm run eval:replay` stays 85/85.
  - `npm run demo:data -- --check` passes after regeneration.
  - The PR lists every changed phrase, with a one-line reason each.

## 8. Check the incoterm scope lines against Incoterms® 2020

On a port-to-port quote, the draft adds lines such as "collection and pre-carriage not included" (EXW/FCA) or
"insurance not included" (CIF/CIP). Which line goes with which term is ASSUMPTIONS **H17**. It was written from
general knowledge, *not* from the ICC text.

The questions to answer:
- the CPT/CIP place of destination
- the CIF/CIP insurance obligation (articles A5/B5)
- whether forwarders put an on-carriage caveat on CPT/CIP quotes

- **Files:** `docs/ASSUMPTIONS.md` (H17); the mapping is `INCOTERM_SCOPE` in `packages/core/src/draft/present.ts`.
- **Acceptance test:** H17 cites the article for each rule.
  - Where a rule turns out wrong, the PR adds a failing test in `packages/core/src/draft/draft.test.ts` first, then
    fixes `INCOTERM_SCOPE`.
  - Where every rule holds, the PR is the ASSUMPTIONS update alone.

## 9. Check the LCL W/M ratio and rounding against a published tariff

LCL freight is charged per revenue ton: `max(tonnes, m³)` with 1 t = 1 m³, rounded **up** to 3 decimals. This is
ASSUMPTIONS **H2**, marked *invented, unverified*. Two things are unknown:
- whether co-loaders round up to 3 dp, to the next 0.01, or per started revenue ton
- whether some trades use another ratio

The convention is in `revenue_tons` in `packages/core/src/modes/modes.ts`.

- **Files:** `docs/ASSUMPTIONS.md` (H2); `packages/core/src/modes/modes.ts` only if the convention changes.
- **Acceptance test:** H2 cites a published co-loader or carrier LCL tariff, with its section. A rounding that
  differs from the code arrives as a failing worked-example test in `packages/core/src/pricing/pricing.test.ts`
  before the fix.

## 10. Find a first-party source for FTL per-km pricing

EU road prices full truckloads by lane today. A per-km FTL request escalates, because the road research
([road-eu-pricing-worked-examples.md](research/road-eu-pricing-worked-examples.md)) found no first-party published
per-km tariff. Writing a formula without one would be inventing it.

Useful findings would be any of:
- a carrier's or forwarder's published per-km conditions
- a minimum per trip
- a rule for empty running
- a national cost index that carriers link their prices to

- **Files:** a new `docs/research/ftl-per-km-pricing.md`, in the style of the existing research notes, and new
  ASSUMPTIONS rows. No code.
- **Acceptance test:** the note has at least three fully worked examples (input → price, line by line), each
  traced to a cited source. A reader can reproduce each one by hand. These become the tests when the module is
  built.
