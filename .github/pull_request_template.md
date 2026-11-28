## What changes

<!-- One behaviour per PR is easiest to review. Link the issue: "Closes #123". -->

## The test that proves it

<!-- Name the test (file › test name). It failed before this change and passes after. For a bug, it reproduces the bug. -->

## Checks

- [ ] `npm test` passes
- [ ] `npm run typecheck` passes
- [ ] `npm run eval:replay` is still exact (85/85), or the PR explains why a recorded run's outcome changes
- [ ] `npm run eval:ingest` passes (if rate import changed)
- [ ] `supabase start && npm run db:test` passes (if SQL or migrations changed)
- [ ] No held-out fixture (`"split": "holdout"`) was edited
- [ ] No secrets, keys, real customer data or real tariffs; emails are fictional (`*.example`)

## Invariants this touches

<!-- See CONTRIBUTING.md → "The invariants". Tick each one this PR touches, and say how it still holds. -->

- [ ] None
- [ ] 1 · model handles language only
- [ ] 2 · every quote line has a receipt
- [ ] 3 · untrusted input fenced off
- [ ] 4 · fail closed, by name
- [ ] 5 · tenant identity from auth, enforced by the database
- [ ] 6 · side effects idempotent, irreversible ones need a human
- [ ] 7 · provider-agnostic (`LlmClient` port)
- [ ] 8 · behaviour-changing artefacts versioned; the eval gate re-runs

## Domain claims

<!-- Any rate, surcharge, formula, incoterm rule or "typical email" claim this relies on: the docs/ASSUMPTIONS.md row(s) added or updated, with source and how to verify. Write "none" if none. -->

## Live model spend

- [ ] None needed
- [ ] A live run is needed (a new recording or the release gate); the maintainer decides
