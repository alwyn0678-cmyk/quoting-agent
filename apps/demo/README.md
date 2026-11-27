# QuoteAgent public demo

A static, keyless page that walks a visitor through recorded QuoteAgent runs: the email, the model's
structured reading, the code checks, pricing with its working, the independent guard, the reply in the
customer's language, and the human approval step. No server, no API key, no analytics.

The data in `public/data/` is produced by the real v2 pipeline in replay mode (recorded model responses,
the pinned mock world). Every forwarder, carrier, rate and customer is fictional.

## Rebuild the data

From the repository root:

```bash
npm ci
npm run demo:data            # writes apps/demo/public/data (index.json + traces/<fixture>.json)
npm run demo:data -- --check # writes nothing; fails if the committed data is stale (CI runs this)
```

The examples are listed in `scripts/demo/examples.ts`. The export fails if any example no longer passes
its golden-set expectation. Only the customer-facing projection is exported: no buy prices, margins,
tariff ids or hashes (tested in `scripts/build-demo-data.test.ts`).

## Run the site locally

```bash
cd apps/demo
npm ci
npm run dev        # http://localhost:5173/quoting-agent/
npm run build      # static files in dist/
npx vite preview   # serve dist/ at http://localhost:4173/quoting-agent/
npm run typecheck
npm run smoke      # server-renders every example and checks its title, outcome and figures
```

## Publish

`.github/workflows/demo-pages.yml` builds and deploys to GitHub Pages. It runs only when started by hand
(workflow_dispatch), after Pages is enabled for the repository with GitHub Actions as the source. The
Vite `base` is `/quoting-agent/` for the project page.
