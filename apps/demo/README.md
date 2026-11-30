# QuoteAgent public demo

A static, keyless site built from recorded QuoteAgent runs: no server, no API key, no analytics. The data in
`public/data/` is produced by the real v2 pipeline in replay mode (recorded model responses, the pinned mock world).
Every forwarder, carrier, rate and customer is fictional. The look is "Product-real (light)": a warm-white ground,
one teal accent, the real dashboard shown flat. Type is Newsreader (its 72 pt optical size, regular and italic,
instanced at build time from `@fontsource-variable/newsreader` by `scripts/fonts.ts`) for display and Geist for
text, self-hosted WOFF2 (Latin subset, SIL OFL; see NOTICE); codes and cells use the system monospace.

## Pages

- **Home** (`index.html`), five sections: the hero over the real dashboard (the run-07 quote, taken on a local trial
  stack, flat in a CSS laptop); how it works in three steps, each with what it did in the run-07 injection; the evals (the
  scorecard, four recorded quotes from the index, the dated facts); the injection run, its demand struck against
  code's quote (`src/hero.ts`, every value from the exported trace); and the way in, with a "Run it yourself" card
  holding the real keyless clone and replay commands (`src/commands.ts`, the m29 command from
  `public/data/terminal/`) and a copy button, no output. Motion is one soft reveal a section, none under reduced
  motion.
- **Recorded runs** (`runs/`): pick an email (twenty, all in English: `scripts/demo/examples.ts`), follow it through the
  pipeline. Hovering or focusing an extracted value highlights its verbatim words in the email (`src/brush.ts`: exact
  substrings only, never fuzzy).
  `?example=<id>` deep-links a run; an old `?example=…#examples` link to the home page redirects here.
- **Rate import** (`rate-import/`): golden sheet G10 (`evals/ingest/G10`, a Durban forwarder's export workbook from
  its carrier: an FCL and an LCL tariff on two tabs, a read-me tab and a hidden sheet of old rates) through the real
  `packages/rates` import, offline, in six steps: the workbook as sent, every tab of it, with its quirks numbered;
  the saved mapping; the importer's issues and the row reconciliation; the change report against a previous
  quarter; activation and what the database enforces; and a quote whose receipt traces option 1's freight to cell
  `FCL ZADUR!D9`. From 1100 px the sheet stays in view beside the steps, and a reference opens its own tab; below
  that, a reference opens an inline excerpt of the sheet's own cells (`src/excerpt.ts`).
- **Docs** (`docs/<slug>/`): the case study, architecture, evals and assumptions, rendered from `docs/*.md` at build
  time (`scripts/docs.ts`, `marked`). Links to other documents stay on the site; `docs/AUDIT_LOG.md` is never a
  page here: while the repository is public its mentions link to the file on GitHub, else they are plain text.

`REPO_PUBLIC` in `src/site.ts` gates every github.com link (the source button, "Read the source", the clone
command, repository files named on the pages, the share card's repository line). While it is `false` nothing on the
site names the repository; `check-build` fails the build if anything does.

## Rebuild the data

From the repository root:

```bash
npm ci
npm run demo:data            # writes apps/demo/public/data (index, traces, ingest walkthrough, terminal recording)
npm run demo:data -- --check # writes nothing; fails if the committed data is stale (CI runs this)
```

The examples are listed in `scripts/demo/examples.ts`. The export fails if any example no longer passes its
golden-set expectation. Only the customer-facing projection is exported: no buy prices, margins, tariff ids or
hashes (tested in `scripts/build-demo-data.test.ts`). The terminal recording (`scripts/demo/terminal.ts`) runs the
CLI's entry point without the .env file, in an environment holding only PATH, HOME and the replay settings.

The walkthrough is built by `scripts/demo/ingest.ts` into `public/data/ingest/`. G10 is a buy workbook: its rates
appear only in the sheet grids, as the carrier's own input. The change report carries Δ% and cells, never amounts;
the quote is totals-only. The product shots crop out the dashboard's import diff, which lists buy rates.

## Run the site locally

```bash
cd apps/demo
npm ci
npm run dev        # http://localhost:5173/quoting-agent/
npm run build      # static files in dist/, then scripts/check-build.mjs: every page present; nothing loaded from
                   # another origin; only self-hosted WOFF2 fonts within 90 KB, with their OFL texts; JS within
                   # 107,000 B gzipped; og.png; every page reference under the base; a privacy scan (no real email
                   # address, no hosted project refs or deployment ids); no github.com while REPO_PUBLIC is false
DEMO_BASE=/ DEMO_SITE_URL=https://<host>/ npm run build   # served at a domain root (Vercel sets VERCEL_PROJECT_PRODUCTION_URL)
npx vite preview   # serve dist/ at http://localhost:4173/quoting-agent/
npm run typecheck
npm run smoke      # server-renders the home page, every run, the walkthrough and the docs (figures, links, the
                   # repository flag; every number on the home page from the recorded data), then the motion
                   # check: in a DOM (happy-dom), every reveal shows at once under reduced motion, nothing plays,
                   # types or counts, and the copy button copies exactly the commands
```

## Publish

`.github/workflows/demo-pages.yml` builds and deploys to GitHub Pages when started by hand. The Vite `base` is
`/quoting-agent/` for the GitHub Pages project page; set `DEMO_BASE=/` to serve the site at a domain's root
(Vercel). The share card (`og.png`) and the home page's og:description are built from the exported hero trace (run 07)
(`src/share.ts`, `scripts/og.ts`: resvg in WebAssembly, with the card's own fonts). `og:url` and `og:image` must
be absolute (`siteUrlFor` in `src/site.ts`): `DEMO_SITE_URL` if set; for `DEMO_BASE=/`, Vercel's
`VERCEL_PROJECT_PRODUCTION_URL`, or the build fails; the GitHub Pages address only for `/quoting-agent/`.

The product shots (`public/shots/`) are the dashboard running `npm run trial` on a local stack with the fictional
tenant; `public/shots/manifest.json` records what each shows, when it was taken and the figures in it.
