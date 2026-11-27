# P2a Rate ingestion (deterministic) — design (2026-11-27)

**Why:** a forwarder cannot run QuoteAgent on their own business until their rate sheets become the tariffs
it prices from. Today the hosted path prices only legacy container rate cards; air and road price only on
the built-in mock world. **Owner decision (2026-11-27):** production before more modes — P2 → P3 → P4.
Research: `docs/research/rate-sheet-ingestion.md` (layouts per mode, messiness catalogue M1–M20, validation
practice, defaults D1–D8, golden set G01–G12). Forks are decided here with reasons (owner-overridable).

**Split:** P2a (this spec) = the deterministic path: saved mapping templates, interpreter, validation,
diff, human activation, versioned snapshots in Postgres, the hosted tariff source for every mode, a dashboard
Rates page and the golden set's saved-template path. **P2b** (next) = the AI-proposed mapping (a bounded,
fenced loop whose only output is a mapping spec a person confirms) and the AI-path precision bar.

**Exit test (P2a):** every golden sheet G01–G11 imports through its saved mapping with precision = recall =
100 % against its canonical lines, every planted defect raises its named code, reconciliation adds up, and an
activated snapshot prices a live request end to end in the hosted path (SQL proofs + an integration eval).

## Invariants this must keep
- The model is not involved in P2a. In P2b it may only emit a mapping spec (data), never a rate.
- Uploaded files are untrusted (invariant 3): never execute formulas, macros or links; `.xlsm`/`.xls*` macro
  formats are refused before opening; cell text never reaches a prompt in P2a, and only fenced in P2b.
- Every canonical line keeps a receipt to its source: `sha256(file) · sheet!cell` + mapping id/version.
- Activation is a human act (authenticated reviewer, idempotent, recorded); active snapshots are never edited;
  a new snapshot supersedes from its `valid_from`; nothing is purged (receipts need old snapshots).

## 1. Reading files (`packages/rates/src/read/`)
- `.xlsx` via exceljs (already a dependency) and `.csv` (declared delimiter + encoding, incl. Windows-1252).
  Output: a grid model — sheets (name, hidden), rows/cols (hidden), cells (raw text, Excel type, formula flag,
  merged-range origin). Formulas are never evaluated: a formula cell is `INGEST_FORMULA_CELL` (block) unless
  the mapping declares `formulas: cached` (then the cached value is used and the cell is reported).
- File checks before parsing (D6): extension/magic, ≤ 10 MB, total rows ≤ `MAX_LINES_PER_TARIFF`-derived cap,
  macro formats refused. Each its own named code.

## 2. Mapping spec (`mapping.ts`, zod)
The research's D2 YAML, stored as JSON in the DB and YAML in fixtures: `match` fingerprint · `tariff` defaults
(mode, price_kind, carrier, currency, validity) · `table` (header rows, data start/stop, skip/ignore rules,
`columns`, `unpivot`, `charges`) · `constants` (person-confirmed charges from notes, with `source` cell) ·
`numbers` (decimal/thousands/strip) · `tokens` (value states) · `places` (aliases, groups, marker stripping) ·
`zones` (road) · `formulas: block|cached`. Versioned: `mapping id` + `version`; a version bump is a behaviour
change (invariant 8).

## 3. Parsers (`parse/`, pure, each with the research's examples as tests)
`money`/`decimal` (declared locale; "USD 10,000", "1.850,00", "0,55"), `currency` (cell > column > header >
default; conflict = `INGEST_CURRENCY_CONFLICT`), `date` (declared orders + Excel serial; ambiguous =
`INGEST_DATE_ORDER_UNDECLARED`), `range` ("45-99", "+45", "bis 50", "1000+"; shared endpoint =
`INGEST_RANGE_SHARED_ENDPOINT`), `place` (UN/LOCODE, IATA, alias table, groups; no fuzzy match →
`INGEST_UNKNOWN_PLACE`), `equipment` (synonyms → ISO 6346), `split` ("LHR/LGW"), `token` → value state.

## 4. Interpreter (`interpret.ts`)
Grid + mapping + as-of → `{ tariffs: TariffWire[], rows: RowOutcome[], issues: Issue[] }`.
- **Value states (D3):** NUMBER · INCLUDED (no line; recorded on the freight receipt) · NOT_OFFERED and
  ON_REQUEST (no line; the row is SKIPPED with the reason) · SUBJECT_TO (blocks until resolved).
  Blank = NOT_OFFERED unless the column declares `blank: zero` (research O1, logged).
- **Reconciliation (D4):** every source data row ends MAPPED(n) / SKIPPED(reason) / REJECTED(code, cell); the
  counts must add up (`INGEST_ROW_RECONCILIATION` otherwise).
- Rows already expired on the as-of date are reported (`INGEST_EXPIRED_ROWS`, warn), not imported (M19).
- Output passes the existing strict `loadTariff`; its errors become blocking issues with the source cell.

## 5. Validation, diff, activation (`validate.ts`, `diff.ts` + DB)
- **Codes (D6):** blocking (file type, too large, formula, undeclared date order, unmapped column, unparseable
  cell, unknown place, unknown charge code, subject-to unresolved, shared range endpoint, currency conflict,
  duplicate in file, UFN, no validity, reconciliation, every loader error) and warnings needing a named
  person's acknowledgement (rate jump > 25 %, lane dropped, expired rows, hidden column/sheet ignored,
  table/note ignored, note with an amount). UFN/no validity: the reviewer may type an end date (≤ 400 days),
  stored as theirs. Thresholds INVENTED (research O2) and logged.
- **Diff (D7):** key = mode · carrier · origin · destination · equipment/zone · charge code · price kind;
  buckets ADDED / REMOVED / CHANGED (old → new, Δ, Δ%) / VALIDITY_ONLY / UNCHANGED; lane coverage before/after;
  sorted by |Δ%|; each row with its source cell; hash stored with the activation.
- **DB (new migration):** `rate_imports` (tenant, file sha256, name, mapping id/version, status
  `draft|blocked|ready|activated|superseded|rejected`, issues jsonb, reconciliation jsonb, diff jsonb + hash,
  created_by), `tariff_snapshots` (tenant, import id, tariff id, version, mode, canonical tariff jsonb, content
  hash, valid_from/to, status `active|superseded`, activated_by/at), `rate_mappings` (tenant, id, version,
  spec jsonb, fingerprint, confirmed_by). RLS tenant-scoped; browser roles read only; writes through RPCs:
  `create_rate_import` (worker/CLI path, service role or an owner RPC), `activate_rate_import(import_id,
  acknowledged_warning_codes[], reviewer_valid_to?)` (authenticated reviewer; refuses blocked imports and
  unacknowledged warnings; idempotent; supersedes the previous active snapshot for the same tariff id from the
  new `valid_from`). Table/sequence/function grant matrices and SQL proofs for each rule.
- **Hosted tariff source:** `SupabaseCanonicalTariffSource` reads the tenant's active snapshots, runs
  `loadTariff` on each (a bad snapshot is `tariff_config_error`, never a crash) and is combined with the
  legacy card source. The pipeline (`ingest/run.ts`, Trigger worker) uses it, so hosted air and road price.

## 6. Interfaces
- **CLI:** `npm run rates -- import <file> --mapping <file.yaml> [--tenant] [--as-of]` prints the report
  (issues with cells, reconciliation, diff) offline; `--upload` stores a draft import (local/hosted DB).
  Activation is never in the CLI — it is a reviewer's act in the dashboard.
- **Dashboard Rates page:** imports list with status; an import's report (blocking issues with cells, warnings
  with acknowledge checkboxes, reconciliation, diff table, download); Activate (disabled while blocked).
  Upload of a file + choice of a saved mapping (server action → interpreter → draft import).

## 7. Golden set (`evals/ingest/`)
`scripts/gen-messy-sheets.ts` (seeded) renders G01–G11 from canonical mock-world-style lines with the research's
quirks; each `evals/ingest/<id>/` holds the sheet, the saved `mapping.yaml` and `expected.json` (canonical lines,
codes, reconciliation counts). `npm run eval:ingest` scores precision/recall per line (key + charges + validity)
and code coverage; hermetic and in CI. G12's deterministic parts (macro file refused, formulas never evaluated,
size cap before parsing) are P2a tests; its AI-path predicate is P2b.

## Out of scope (P2a)
AI mapping (P2b) · PDFs/screenshots (M18) · strike-through amendments (M17) · multiplier tables (M20) ·
Sheets/SharePoint connectors and the SQL edge agent (later P2 slices).
