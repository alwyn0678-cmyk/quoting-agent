# Contributing to QuoteAgent

Thanks for considering it. QuoteAgent needs two kinds of help, and both count the same:

- **Code**: pricing modules, rate-sheet formats, the dashboard, evals and tooling.
- **Freight knowledge**: checking a pricing rule against a real tariff, saying what a real quote request looks
  like, or reviewing a reply template in your language. Most of the project's open questions are domain questions.
  They are listed in [`docs/ASSUMPTIONS.md`](docs/ASSUMPTIONS.md).

New here? Start with [`docs/GOOD_FIRST_ISSUES.md`](docs/GOOD_FIRST_ISSUES.md). Every task there lists the files to
touch and the test that shows it is done.

## Setup

You need Node 22.9 or newer.

```bash
git clone https://github.com/alwyn0678-cmyk/quoting-agent.git && cd quoting-agent
npm install
export QUOTEAGENT_MODEL=demo/replay QUOTEAGENT_EXTRACT_MODEL=demo/replay QUOTEAGENT_DRAFT_MODEL=demo/replay
npm start -- evals/fixtures/07-prompt-injection-ignore-instructions.json
```

The `export` line is **replay mode**. The pipeline uses recorded model responses for the 85 bundled emails;
everything else runs for real. Keep that line in your shell while you work.

Optional extras:

| For | You need |
|---|---|
| SQL proofs and `npm run trial` | Docker (Colima is enough on a Mac) and the [Supabase CLI](https://supabase.com/docs/guides/local-development) |
| The reviewer dashboard (`apps/web`) | `npm install` inside `apps/web` (it has its own lockfile) |
| The Trigger.dev worker (`packages/trigger`) | `npm install --prefix packages/trigger` |

## Keys, money and the hosted database

Several scripts in `package.json` load a `.env` file if one exists (`--env-file-if-exists=.env`). The rules:

- **A model key makes runs live and billed.** `npm start`, `npm run eval` and `npm run eval:gate` call the
  provider once a key is set. Keep the replay `export` above in your shell. Run a live eval only when you mean to
  pay for it.
- **The `eval:web-*` and `eval:live-*` runners talk to whichever Supabase project their environment names.** Point
  them only at your local stack.
- **`scripts/db.sh` runs against a hosted Supabase project.** Most `db:*` scripts (`db:migrate`, `db:seed`,
  `db:test:ac1`, …) call `scripts/db.sh` with the credentials in `.env`. You don't need them. For database work,
  use the local stack: `supabase start`, then `npm run db:test`.
- **Never commit secrets.** `.env` is gitignored; [`.env.example`](.env.example) lists every variable with no
  values. Don't paste keys, tokens or real customer emails into issues, fixtures or PRs.

## Tests

```bash
npm test                 # 1,807 hermetic unit tests: no keys, no network
npm run typecheck        # strict TypeScript, whole repo
npm run eval:replay      # the full pipeline over all 85 recorded runs; must be exact
npm run eval:ingest      # the 12 golden rate sheets through their mappings
supabase start && npm run db:test   # 42 SQL proofs on a fresh local database (Docker)
```

CI runs all of these on every pull request:
- typecheck
- unit tests
- `eval:replay` and `eval:ingest`
- the SQL proofs on a fresh local Supabase
- the dashboard's production build
- the demo site's build and smoke test

A PR is ready when they all pass locally.

## How work is done here

These norms come from the maintainer's working rules ([`CLAUDE.md`](CLAUDE.md)). They apply to every change.

1. **Test first.** Write the failing test, watch it fail, make it pass, then run the whole suite. A bug fix starts
   with a test that reproduces the bug.
2. **One behaviour, one test.** Every acceptance criterion maps to exactly one pass/fail test. If a behaviour can't
   be a test, it isn't a criterion.
3. **Never assert exact strings on model output.** LLM steps are nondeterministic. Use structured output and
   assert on a normalised schema, a pass band or a predicate. The live gate is pass^k: every one of k runs must
   pass. Safety fixtures must always pass.
4. **Small, surgical changes.** Every changed line should trace to the issue. Don't reformat or refactor code
   around your change. If you spot something else, open an issue.
5. **Ship working pipelines, not scaffolding.** A change should leave something that runs end to end with tests.
   Plumbing that only becomes useful later belongs in a later change.

### The invariants

A PR that breaks one of these will not be merged, however good the rest is.

1. **The model handles language only.** Deterministic code owns every number, decision and outbound action. The
   model never computes or restates a price; drafts use slots that code fills.
2. **Every quote line has a receipt**: the rate row, the snapshot or version, the mapping version, the FX rate,
   and who confirmed it.
3. **Untrusted input is fenced off.** Email bodies, attachments, tenant files and tool output go only to
   quarantined extraction steps. Outbound messages are built from templates and verified values. Untrusted text
   never reaches an outbound channel, and never reaches a later prompt as instructions.
4. **Fail closed.** Any guard, policy or validation failure resolves to a named escalation reason
   ([`packages/core/src/reasons.ts`](packages/core/src/reasons.ts)). It never resolves to a guess or a partial
   output.
5. **Tenant identity comes from authentication.** It is enforced by the database (RLS) and by tenant-scoped code.
   It never comes from prompt text or a client-supplied header.
6. **Side effects are idempotent and go through policy.** Irreversible actions need a human.
7. **Provider-agnostic.** All model access goes through the `LlmClient` port. No business logic may depend on one
   vendor.
8. **Version what changes behaviour**: prompts, models, rate snapshots, mappings and policies. A change to any of
   them re-runs the eval gate.

### Domain claims go in `docs/ASSUMPTIONS.md`

Nobody on this project is a freight-pricing authority. So any rate, surcharge, formula, incoterm rule or "what a
typical email looks like" counts as an **assumption** until it is checked against a primary source or a real
tariff.

If your change relies on one, add a row to [`docs/ASSUMPTIONS.md`](docs/ASSUMPTIONS.md) in its format: **claim ·
source (or "invented") · how to verify**.

Two more rules:
- Mock data must be clearly fictional and generated, never copied from a real tariff. Use `*.example` email
  domains and invented company names.
- Respect source licences, and add the attribution to [`NOTICE`](NOTICE).

Do you work in freight? Then confirming or correcting an assumption, with a source, is one of the most valuable
PRs you can open.

### Changing prompts, recordings or fixtures

- `npm run eval:replay` must stay exact. If your change alters what the pipeline does with a recorded email,
  explain why in the PR. A recording is re-made only with a live run, which costs money, so leave that to the
  maintainer and say in the PR that one is needed.
- **Never edit a held-out fixture** (`"split": "holdout"`, the `x*` files) to make it pass. Held-out emails exist
  to catch overfitting.
- If the demo data changes, `npm run demo:data -- --check` fails. Regenerate it with `npm run demo:data`.

## Pull requests

1. Fork, then branch from `main`.
2. Write the test, then the change.
3. Run the commands in [Tests](#tests).
4. Open the PR with the template filled in: what changed, which test proves it, which invariants it touches, and
   any ASSUMPTIONS rows added.

Keep PRs small. One behaviour per PR is easiest to review. Commit messages follow the existing history:
`feat(scope): …`, `fix(scope): …`, `docs: …`, `test: …`.

## Reporting bugs, asking for a mode or a rate format

Use the [issue forms](https://github.com/alwyn0678-cmyk/quoting-agent/issues/new/choose):
- **bug**
- **feature**
- **new mode or rate-sheet format**: describe how your carrier's sheet is laid out, using fictional numbers

For security problems, including a prompt injection that changes a price or a recipient, do **not** open a public
issue. Follow [SECURITY.md](SECURITY.md).

## Code of conduct

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Licence

By contributing, you agree that your contribution is licensed under the project's [MIT licence](LICENSE).
