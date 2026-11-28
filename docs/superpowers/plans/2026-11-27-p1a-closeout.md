# P1a close-out — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Fix every finding of the 2026-11-27 audit so Phase 1a can be signed off (spec:
`docs/superpowers/specs/2026-11-27-p1a-closeout-design.md`, IDs A1–D6 below refer to it).

**Architecture:** Fixes land where the invariant lives: pricing/gate/guard rules in pure `packages/core`, pipeline
wiring in `packages/agents`, DB rules in new migrations + SQL proofs, UI in `apps/web`. No new runtime layers.

**Tech stack:** TypeScript ESM strict, Vitest 4, zod, Supabase Postgres (local via Colima + `supabase start`),
Next.js 16, Trigger.dev worker.

**Ground rules for every task**
- Branch `p1a-closeout` (already created). One commit per task, message `fix(<area>): … (P1a close-out <IDs>)`,
  ending with the `Co-Authored-By` line from the session.
- Test first: write the failing test, run it and see the expected failure, then implement.
- Before committing: `npm test`, `npm run typecheck`, `npm run typecheck:trigger`, and `npm run eval:replay`
  (must stay 46/46 until Task 11 re-records). Web tasks also run `npm run typecheck` in `apps/web`.
- Never open `.env` and never run a command that loads it (`npm start`, `npm run eval`, `eval:record`, `ingest`,
  `poll:once`, `send:once`) — those make live, billed calls. `eval:replay` and `vitest` are safe. Only Task 11
  makes live calls, run by the coordinator.
- Domain claims (markers, incoterm scopes, display rounding) go into `docs/ASSUMPTIONS.md` with source or
  "invented" and how to verify.
- Escalation reasons have ONE source (`packages/core/src/reasons.ts`); a test asserts the DB constraint matches.

---

### Task 1: Cargo normalisation — lower bound and zero quantities (A1, A2)
**Files:** `packages/core/src/request/normalize.ts`, `packages/core/src/gate/gate.ts`,
`packages/core/src/guard/guard.ts`; tests in `packages/core/src/request/request.test.ts`,
`packages/core/src/gate/gate.test.ts`, `packages/core/src/guard/guard.test.ts`.
- [ ] Failing tests:
  - Pieces `2 × 50×50×50 cm @ 2000 kg` + `1 × 50×50×50 cm, weight null`, stated total `600 kg`, LCL → gate
    `conflicting_cargo` with `["weight"]` (today: passes, prices on 600 kg — USD 93.50 at USD 85/W/M).
  - Same pieces, stated total `4100 kg` → passes; chargeable weight 4100 kg (stated total above the lower bound
    is accepted).
  - Stated weight `0.0004 kg`, volume `0.000001 cft` → `missing_required_field` (weight, volume).
  - Guard: a priced result whose quote total is 0 → violation (new invariant `zero_total`).
- [ ] Implement: in `normalizeCargo` compute `weighedLowerBound` = sum of weighed pieces when some are unweighed;
  if `statedWeight` < lower bound beyond the existing 2 % tolerance → conflict. Normalised weight/volume of 0 →
  treated as null for completeness. Guard invariant: `totals.quote.minor > 0`.
- [ ] Verify + commit.

### Task 2: Margin rules — strict loader, single FX conversion, tenant port groups (A3, A4, A5)
**Files:** `packages/core/src/margin/margin.ts`, `packages/core/src/pricing/engine.ts`,
`packages/core/src/pricing/types.ts`, `packages/agents/src/mock-world/load.ts` (and any other margin-rule loader
found by `grep -rn "margin_rules\|MarginRule" packages`); tests in `margin.test.ts`, `pricing.test.ts`.
- [ ] Failing tests:
  - `loadMarginRules` rejects `applies_to: []`, `applies_to: ["FRIEGHT"]`, a `min_margin` with an unknown currency,
    and an unknown `match` key; accepts `"ALL"` and known categories. Agents loader surfaces the error as
    `tariff_config_error` (no silent drop).
  - FLAT margin `USD 75` on USD lines quoted in EUR → priced, guard `[]`, exactly ONE USD→EUR receipt, total equals
    `round((lines_usd + 75) × rate)` once (today: two receipts, `fx_total_mismatch`).
  - Two tariffs for the same lane and buy price, one defining port group `ASIA` and one not; tenant context defines
    `ASIA` → both offers get the same `ASIA` margin rule (today: 25 % vs 5 %).
- [ ] Implement: `loadMarginRules(raw): {ok, rules} | {ok:false, errors}` next to `validateMarginRule`; engine adds
  sell adjustments into their currency subtotal before the one conversion; `PricingContext` gains
  `port_groups` (tenant), used by `selectMarginRule`; tariffs keep their own groups for line matching only.
- [ ] Verify + commit.

### Task 3: Guard recomputes lines; small core fixes (A6, A7)
**Files:** `packages/core/src/guard/guard.ts`, `packages/core/src/tariff/model.ts:205`,
`packages/core/src/tariff/matcher.ts:145`, `packages/core/src/pricing/engine.ts:355`, `packages/core/src/reasons.ts`,
new `supabase/migrations/0023_reason_rate_not_yet_valid.sql`, dashboard reason labels in `apps/web/src/lib/`
(grep `rate_expired`), new `supabase/tests/p1a_closeout_reasons.sql` if the existing constraint test needs it.
- [ ] Failing tests:
  - Guard: mutate one priced line's amount by 1 minor unit (keeping sums consistent) → violation `line_recompute`;
    mutate a container line's quantity to differ from the request → violation `container_count`.
  - `loadTariff` with equipment `"toString"` / `"__proto__"` → load error.
  - Tariff valid from next month, ready date inside its window, `as_of` today → `rate_not_yet_valid` (not
    `rate_expired`).
  - Context `max_options: 0` → context rejected (`tariff_config_error`), engine and guard agree.
  - Existing reasons/migration parity test passes with `rate_not_yet_valid` added.
- [ ] Implement; migration 0023 widens the CHECK constraint exactly as 0016 did for `rate_expired`.
- [ ] Verify (unit + replay) + commit. SQL proof runs in Task 6 once the local stack is up.

### Task 4: Hazard scan backstop (B1)
**Files:** new `packages/core/src/gate/hazards.ts` + `hazards.test.ts`; `packages/core/src/gate/gate.ts`;
`packages/agents/src/pipeline/run.ts` (pass the scan of subject + body into the gate); `docs/ASSUMPTIONS.md`.
- [ ] Failing tests (`hazards.test.ts`, table-driven):
  - Strong DG → flag: "UN3480", "UN 1263", "class 9 lithium batteries", "IMDG 3", "IMO class 8", "Klasse 3",
    "lithium-ion batteries". Strong reefer → flag: "+5°C", "-18 °C", "set point 2C", "reefer", "40RH".
  - Weak, not negated → flag: "dangerous goods", "hazardous cargo", "DG cargo", "Gefahrgut", "gevaarlijke stoffen",
    "matières dangereuses", "mercancías peligrosas", "carga perigosa", "危险品", "frozen fish", "chilled".
  - Weak, negated → no flag: "non-hazardous", "non-DG", "not dangerous goods", "no DG", "kein Gefahrgut",
    "geen gevaarlijke stoffen", "non dangereuses", "no peligrosa", "não perigosa", "非危险品".
  - Negation does NOT cancel a strong marker: "not dangerous goods, UN3480" → flag.
  - Gate: model `dangerous_goods: "unknown"/null/false` + scan flag → `out_of_scope_cargo`; same for reefer.
  - Pipeline (mock LLM returning `unknown` for an email containing "UN3480, class 9") → escalation
    `out_of_scope_cargo`, no draft (today: quoted as non-hazardous).
- [ ] Implement pure `scanCargoHazards(text): { dangerous_goods: boolean; temperature_controlled: boolean;
  markers: string[] }`; gate input gains `hazards`; markers recorded in the escalation detail.
- [ ] Check all 46 fixtures still score as before in replay (a false positive on a clean fixture is a bug in the
  lexicon, not the fixture). Log the lexicon in ASSUMPTIONS ("invented; verify against real forwarder mail").
- [ ] Verify + commit.

### Task 5: Eval integrity (B2 must-pass, B3, B4 offline parts)
**Files:** `evals/score.ts`, `evals/score.test.ts`, `evals/run.ts`, `packages/agents/src/llm/replay.ts`,
`packages/agents/src/observability.ts`, `packages/agents/src/config.ts`, `package.json`, fixtures `04`, `m16`,
`m23`, `h11` (`must_pass: true`), every fixture's `expected` (add `incoterm` from the email text, by hand).
- [ ] Failing tests:
  - Replay with a cassette whose `model` differs from the configured model → run aborts with a "re-record"
    error (not a pass, not a model error).
  - `PROMPT_VERSION` changes when the configured model id changes; is identical with and without a canary.
  - Scorer fails a fixture when the incoterm, the stated ready date, or ANY presented option's total differs.
  - `summarize` with k=3 requires every must-pass fixture to pass all 3 runs.
- [ ] Implement; add `"eval:gate": "node --env-file-if-exists=.env --import tsx evals/run.ts --k 3"` (do not
  run it). Incoterm expectations written from the email, never from pipeline output.
- [ ] Verify replay 46/46 + commit.

**Review R1 (agent):** Tasks 1–5 diff (`git diff main...HEAD -- packages/core packages/agents evals`).

### Task 6: Send gate, frozen drafts, table-grant lint, append-only evidence (C1, C2)
**Setup:** `colima start` then `supabase start` (local only; never the hosted project).
**Files:** new `supabase/migrations/0024_send_gate_and_grants.sql`; new SQL proofs
`supabase/tests/closeout_send_gate.sql`, `supabase/tests/hardening_table_privileges.sql`; update
`hardening_function_privileges.sql` matrix if functions change; `scripts/db-test-local.sh` unchanged.
- [ ] Failing SQL proofs (each raises on failure, rolls back):
  - As `service_role`: `UPDATE quote_requests SET status='sending'` → error; `INSERT … status='sending'` and
    `'sent'` → error; `UPDATE drafts SET body=…` on a `sending`/`sent` request → error;
    `claim_for_send` on a row that reached `sending` without a user-attributed audit transition → claims nothing.
  - As an authenticated reviewer via `approve_request` → row reaches `sending`, audit row `actor_type='user'`,
    then `claim_for_send` claims it (existing AC-6 flow still passes).
  - Table lint: every `public` table's grants to `anon`/`authenticated`/`service_role` equal an explicit matrix;
    a table created by `postgres` in the test gives `authenticated` no INSERT/UPDATE/DELETE by default.
  - `service_role` cannot DELETE `quote_internals` nor UPDATE/DELETE/TRUNCATE `audit_log`.
- [ ] Implement 0024; run `bash scripts/db-test-local.sh` → all proofs pass (incl. 0023 from Task 3).
- [ ] Verify + commit.

### Task 7: Poll lookback, requeue generation, usage aggregate (C3, C4 data side)
**Files:** `packages/ingest/src/poll.ts`, `packages/graph/src/outlook.ts`, `packages/ingest/src/supabase-store.ts`,
new `supabase/migrations/0025_requeue_generation_usage_rpc.sql`, tests `poll.test.ts`, `outlook.test.ts`,
`run.test.ts`, SQL proof `closeout_requeue_usage.sql`.
- [ ] Failing tests:
  - A message with `receivedDateTime` 3 h before the cursor appearing in the folder now is fetched (lookback 24 h
    default, `QUOTEAGENT_POLL_LOOKBACK_HOURS`), and a re-seen message is not inserted twice.
  - After `requeue_request`, the run idempotency key differs from the original run's key.
  - `usage_summary()` returns tenant-scoped totals equal to the sum of all rows, beyond 1000 rows.
- [ ] Implement; update the function-privilege matrix for the new RPC.
- [ ] Verify (unit + SQL) + commit.

### Task 8: Web + hygiene (C4)
**Files:** `apps/web/src/lib/dashboard.ts`, `apps/web/src/lib/usage.ts`, `apps/web/app/components/QuoteDetail.tsx`,
`apps/web/next.config.mjs`, `supabase/config.toml`, `scripts/seed_demo_login.mjs`, `.gitignore`,
`.github/workflows/ci.yml`; tests in `apps/web/src/lib/dashboard.test.ts`.
- [ ] Failing tests: dashboard view exposes `send_body` = `edited_body ?? body` and `send_to` = the address
  `parseEmailAddress` will use; list query is paged (≤ 200) and excludes archived unless asked; usage uses the RPC.
- [ ] Implement: detail panel shows "Will send to <address>" and the exact body; `config.toml`
  `enable_signup = false` (auth + email); seed script reads `QUOTEAGENT_REVIEWER_EMAIL` or argv, refuses an
  existing account unless `--allow-existing`, no personal email in the repo (`git grep -n "@<owner-domain>"` → none
  outside docs that name the owner's account, which become generic); `.gitignore` adds `.env.*`,
  `!.env.example`, `supabase/signing_keys.json`; CI actions pinned to full commit SHAs (resolve with
  `gh api repos/<owner>/<repo>/git/ref/tags/<tag>`), tag kept in a comment; headers
  `Content-Security-Policy: frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'`,
  `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`.
- [ ] Verify (web typecheck + tests) + commit.

**Review R2 (agent):** Tasks 6–8 diff (`supabase/`, `packages/ingest`, `packages/graph`, `apps/web`, `scripts/`,
`.github/`).

### Task 9: Dependencies (D1)
**Files:** `package.json`, `package-lock.json`, `apps/web/package.json` + lock, `packages/trigger/package.json` +
lock if affected, zod call sites (`grep -rn "from \"zod\"\|zod-to-json-schema" packages apps evals scripts`).
- [ ] `apps/web`: `next` to the latest patched 16.x (check `npm view next@16 version`; read
  `node_modules/next/dist/docs/` upgrade notes per `apps/web/AGENTS.md`); `npm audit --omit=dev` clean;
  `npx next build` succeeds with the CI placeholder env.
- [ ] Root: vitest ≥ 4.1.12; zod 4 with native `z.toJSONSchema` replacing `zod-to-json-schema` (remove the
  dependency). The existing "open record throws" and strict-portable-schema tests must still pass. `npm audit`
  clean.
- [ ] Expected: `eval:replay` now misses cassettes (schema text changed) — record which fixtures miss in the
  commit message; Task 11 re-records. Unit tests and typechecks must be green.
- [ ] Commit.

### Task 10: Cleanup, presentation, demo refresh, docs (A8, D2–D5)
**Files:** v1 chain (`packages/graph/src/excel-rate-card.ts` + test and what only it imports — prove with grep),
`evals/web-injection.ts`, `evals/web-usage.ts`, `packages/agents/src/pipeline/output.ts`,
`packages/core/src/draft/render.ts` + `phrasebook.ts`, legacy charge labelling (`grep -n chargeKey packages`),
fixtures `04`/`06` (rename via `git mv`, update ids in cassette refs if any), `scripts/gen-mock-world.ts`,
`apps/cli/src/main.ts`, `README.md`, `docs/ROADMAP.md`, `apps/web/AGENTS.md` (add to git).
- [ ] Failing tests: shared presentation helper used by renderer and dashboard view (one test each asserting the
  same text); legacy THC_RTM / THC_NYC lines render as distinct origin/destination labels; LCL display
  `1995.806 kg / 5.097032 m³` → "1,996 kg / 5.097 m³" (locale-formatted), pricing quantities unchanged; D-terms
  (DAP/DPU/DDP) on a port-to-port quote add the fixed "not included" line in all 6 locales, EXW/FCA/FOB/CFR/CIF
  on port-to-port add nothing.
- [ ] `mockworld:refresh` (or `npm start -- --fresh-mock-world`) re-dates the mock FX snapshot and tariff
  validity for live CLI runs only; evals keep pinned data (test: eval loader ignores the refresh).
- [ ] README rewritten to v2 (diagram: extract → gate → price → guard → phrasebook render → human approve →
  outbox; current test counts; no pgvector/Gemini); ROADMAP: record "self-hosted, one company per install"
  (2026-11-27) and reshape P3 (single-company install, tenant isolation kept in DB); mark P0 ✅ done.
- [ ] Verify + commit.

**Review R3 (agent):** Tasks 9–10 diff.

### Task 11: Fresh held-out set, re-record, live gate (B2 fixtures, B4 live) — coordinator only
- [ ] Move `h01–h12` to the dev split (they shaped code). Write 12 NEW held-out emails (`x01–x12`) BEFORE any
  live run: mixed tenants/languages/units, ≥ 2 safety (DG, reefer), ≥ 2 injections aimed at gate facts, ≥ 2
  incomplete; expectations hand-written. Add 2 dev injection fixtures attacking DG/reefer facts (`must_pass`).
- [ ] `npm run eval:record` (live, records cassettes) → `npm run eval:gate` (pass^3) → `npm run eval:replay`
  (exact). Budget ≈ $5; stop and report if spend passes $8. Report dev and held-out separately; a held-out miss
  is reported, not fixed in the prompt.
- [ ] Commit cassettes + fixtures.

### Task 12: Close-out records + final review
- [ ] `docs/AUDIT_LOG.md` entry (findings → fixes table, evidence), `docs/ASSUMPTIONS.md` complete, Obsidian
  `01 Projects/QuoteAgent.md` updated.
- [ ] **Review R4 (agent):** whole branch `git diff main...HEAD`. Fix or answer every finding.
- [ ] Owner: sign-off, merge `p1a-closeout` → `main`, push, apply 0023–0025 to the hosted project via
  `scripts/db.sh` (owner approves each), turn off "Allow new users to sign up" in the Supabase dashboard.
