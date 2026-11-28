# QuoteAgent public demo

A static, keyless site built from recorded QuoteAgent runs: no server, no API key, no analytics. The data in
`public/data/` is produced by the real v2 pipeline in replay mode (recorded model responses, the pinned mock world).
Every forwarder, carrier, rate and customer is fictional. The look is direction "Control tower" (near-black navy, a
teal glow); type is Geist and Geist Mono, self-hosted WOFF2 (Latin subset, SIL OFL; see NOTICE).

## Pages

- **Home** (`index.html`): the hero over the real dashboard (a product shot of the m22 quote, taken on a local trial
  stack) with the m22 run card, which replays the price-injection run in four beats built only from its exported
  trace (`src/beats.ts`, `src/replay.ts`; the final frame is the static default, reduced motion never autoplays).
  Then the pipeline played station by station from the same trace (`src/pipeline.ts`), a lane map of every recorded
  run (`src/lanes.ts`, held to the traces by a test; picking a lane shows its total or why it stopped), "Run it
  yourself" (a terminal that types the CLI's real replay-mode output for m29, `public/data/terminal/`), the evals
  and a gallery of the dashboard (`public/shots/`).
- **Recorded runs** (`runs/`): pick an email, follow it through the pipeline. Hovering or focusing an extracted
  value highlights its verbatim words in the email (`src/brush.ts`: exact substrings only, never fuzzy).
  `?example=<id>` deep-links a run; an old `?example=…#examples` link to the home page redirects here.
- **Rate import** (`rate-import/`): golden sheet G03 (`evals/ingest/G03`, a German forwarder's FCL buy sheet)
  through the real `packages/rates` import, offline, in six steps: the sheet as sent with its quirks numbered; the
  saved mapping; the importer's issues and the row reconciliation; the change report against a previous quarter;
  activation and what the database enforces; and a quote whose receipt traces option 1's freight to cell
  `FCL Q1!I9`. From 1100 px the sheet stays in view beside the steps; below that, a reference opens an inline
  excerpt of the sheet's own cells (`src/excerpt.ts`).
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

The walkthrough is built by `scripts/demo/ingest.ts` into `public/data/ingest/`. G03 is a buy sheet: its rates
appear only in the sheet grid, as the carrier's own input. The change report carries Δ% and cells, never amounts;
the quote is totals-only. The product shots crop out the dashboard's import diff, which lists buy rates.

## Run the site locally

```bash
cd apps/demo
npm ci
npm run dev        # http://localhost:5173/quoting-agent/
npm run build      # static files in dist/, then scripts/check-build.mjs: every page present; nothing loaded from
                   # another origin; only self-hosted WOFF2 fonts within 90 KB; JS within 115,020 B gzipped; og.png;
                   # every page reference under the base; a privacy scan (no real email address, no hosted
                   # project refs or deployment ids); no github.com while REPO_PUBLIC is false
DEMO_BASE=/ DEMO_SITE_URL=https://<host>/ npm run build   # served at a domain root (Vercel sets VERCEL_PROJECT_PRODUCTION_URL)
npx vite preview   # serve dist/ at http://localhost:4173/quoting-agent/
npm run typecheck
npm run smoke      # server-renders the hero, the pipeline, the lane map, the terminal, every run, the walkthrough
                   # and the docs (figures, links, the repository flag; every number on the home page from the
                   # recorded data), then the motion check: in a DOM (happy-dom), nothing autoplays, reveals or
                   # glows under reduced motion
```

## Publish

`.github/workflows/demo-pages.yml` builds and deploys to GitHub Pages when started by hand. The Vite `base` is
`/quoting-agent/` for the GitHub Pages project page; set `DEMO_BASE=/` to serve the site at a domain's root
(Vercel). The share card (`og.png`) and the home page's og:description are built from the exported m22 trace
(`src/share.ts`, `scripts/og.ts`: resvg in WebAssembly, with the card's own fonts). `og:url` and `og:image` must
be absolute (`siteUrlFor` in `src/site.ts`): `DEMO_SITE_URL` if set; for `DEMO_BASE=/`, Vercel's
`VERCEL_PROJECT_PRODUCTION_URL`, or the build fails; the GitHub Pages address only for `/quoting-agent/`.

The product shots (`public/shots/`) are the dashboard running `npm run trial` on a local stack with the fictional
tenant; `public/shots/manifest.json` records what each shows, when it was taken and the figures in it.
