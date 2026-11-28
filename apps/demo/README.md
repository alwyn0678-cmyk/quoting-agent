# QuoteAgent public demo

A static, keyless page that walks a visitor through recorded QuoteAgent runs: the email, the model's
structured reading, the code checks, pricing with its working, the independent guard, the reply in the
customer's language, and the human approval step. No server, no API key, no analytics.

The data in `public/data/` is produced by the real v2 pipeline in replay mode (recorded model responses,
the pinned mock world). Every forwarder, carrier, rate and customer is fictional.

A second page, `rate-import/` ("Rate import" in the nav, linked from the home hero), walks one golden rate
sheet from the carrier's spreadsheet to a priced quote: G03 (`evals/ingest/G03`, a German forwarder's FCL buy
sheet) through the real `packages/rates` import, offline. Six steps: the sheet as sent, with its quirks numbered
on the grid; the saved mapping; the importer's issues and the row reconciliation; the change report against a
previous quarter; activation and what the database enforces; and a quote priced from the imported tariff whose
receipt traces option 1's freight to cell `FCL Q1!I9`. Any cell reference on the page highlights that cell in
step 1. Two inputs are made for the page and say so: the previous quarter (G03's sheet at Q4 dates and rates)
and the request email, priced on its gold reading (no model call; the rest is the real pipeline).

## Rebuild the data

From the repository root:

```bash
npm ci
npm run demo:data            # writes apps/demo/public/data (index.json, traces/<fixture>.json, ingest/*.json)
npm run demo:data -- --check # writes nothing; fails if the committed data is stale (CI runs this)
```

The examples are listed in `scripts/demo/examples.ts`. The export fails if any example no longer passes
its golden-set expectation. Only the customer-facing projection is exported: no buy prices, margins,
tariff ids or hashes (tested in `scripts/build-demo-data.test.ts`).

The walkthrough is built by `scripts/demo/ingest.ts` into `public/data/ingest/` (`index.json`, `g03.json`). It
fails if G03's issues or reconciliation no longer match `evals/ingest/G03/expected.json`, or if option 1's
freight no longer traces to `FCL Q1!I9`. G03 is a buy sheet: its rates appear only in the sheet grid, as the
carrier's own input. The change report carries Δ% and cells, never amounts; the mapping is shown without its
comment lines (one restates a sheet amount); the quote is totals-only. A test walks every walkthrough file for
`SENSITIVE_KEYS` and for any buy amount outside the sheet, and checks that a second export is byte-identical.

## Run the site locally

```bash
cd apps/demo
npm ci
npm run dev        # http://localhost:5173/quoting-agent/ (walkthrough: /quoting-agent/rate-import/)
npm run build      # static files in dist/ (index.html and rate-import/index.html)
npx vite preview   # serve dist/ at http://localhost:4173/quoting-agent/
npm run typecheck
npm run smoke      # server-renders every example and the walkthrough, and checks their titles and figures
```

## Publish

`.github/workflows/demo-pages.yml` builds and deploys to GitHub Pages. It runs only when started by hand
(workflow_dispatch), after Pages is enabled for the repository with GitHub Actions as the source. The
Vite `base` is `/quoting-agent/` for the project page.
