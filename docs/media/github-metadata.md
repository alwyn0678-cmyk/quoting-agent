# GitHub repository metadata (proposal)

This is the "About" box, the topics and the social preview for the public repository. Nothing here has been
applied: the maintainer runs the commands below.

## Description (294 of 350 characters)

> Open-source AI agent that answers freight quote requests from a forwarder's own rate sheets: ocean FCL/LCL, air, EU road. The model reads the email; deterministic TypeScript prices every line, with a receipt. Prompt injections are flagged and cannot move a price. A person approves every reply.

It replaces the current description. That one mentions "Supabase pgvector", but RAG was retired in P1a.

## Website

https://quoteagent-demo.vercel.app (the keyless live demo).

## Topics (15)

`ai-agents` · `llm` · `anthropic` · `evals` · `prompt-injection` · `human-in-the-loop` · `freight` ·
`freight-forwarding` · `logistics` · `supply-chain` · `shipping` · `quoting` · `pricing-engine` · `typescript` ·
`supabase`

The changes from today's topics:

| Topic | Change | Why |
|---|---|---|
| `ai-agent` | swap for `ai-agents` | the plural is the one large agent repos use (browser-use, crewAI) |
| `rag`, `pgvector` | remove | RAG was retired in P1a; no vector search ships |
| `claude` | remove | `anthropic` covers the vendor; the agent is provider-agnostic |
| `nextjs`, `tdd` | remove | they describe how it is built, not what it is. The 20-topic limit is better spent on discovery terms |
| `freight`, `supply-chain`, `shipping`, `quoting`, `pricing-engine`, `human-in-the-loop`, `evals` | add | these are what a forwarder, a freight-tech engineer or an agent builder searches for |

## Commands (not run)

```bash
gh repo edit alwyn0678-cmyk/quoting-agent \
  --description "Open-source AI agent that answers freight quote requests from a forwarder's own rate sheets: ocean FCL/LCL, air, EU road. The model reads the email; deterministic TypeScript prices every line, with a receipt. Prompt injections are flagged and cannot move a price. A person approves every reply." \
  --homepage "https://quoteagent-demo.vercel.app" \
  --remove-topic ai-agent,claude,rag,pgvector,nextjs,tdd \
  --add-topic ai-agents,evals,human-in-the-loop,freight,supply-chain,shipping,quoting,pricing-engine
```

The labels the issue forms use. `bug`, `enhancement` and `good first issue` exist by default; `domain` does not:

```bash
gh label create domain --repo alwyn0678-cmyk/quoting-agent --color 0e8a7d \
  --description "Freight knowledge: a pricing rule, a rate-sheet layout, a translation"
```

## By hand (no CLI or API for these)

1. **Social preview:** Settings → General → Social preview → upload `docs/media/social-preview.png`
   (1280 × 640).
2. **Private vulnerability reporting:** Settings → Code security → enable it. Then the "Report a vulnerability"
   link in `SECURITY.md` and the issue chooser works.
3. **Fill in the placeholders:**
   - `[INSERT CONTACT METHOD]` in `CODE_OF_CONDUCT.md`
   - `[SECURITY CONTACT, …]` in `SECURITY.md`

   Use a project address or a form, not a personal inbox.
4. **Optional:** open one issue per entry in `docs/GOOD_FIRST_ISSUES.md`, labelled `good first issue` (and `domain`
   for 7–10). GitHub then lists them at `/contribute`.

## The images

| File | Size | Used by |
|---|---|---|
| `docs/media/readme-banner.png` | 1600 × 500 | the README's first screen |
| `docs/media/social-preview.png` | 1280 × 640 | link previews (set by hand, step 1) |
| `docs/media/demo.gif` | 1120 × 700, 12.2 s, 2.2 MB | the README's "See it catch a prompt injection" section |

Both PNGs are rendered from `docs/media/source/launch-art.html` in headless Chrome; the steps are in that file.
They show the redesigned reviewer dashboard (its light theme, run 07) in a laptop on the dashboard's warm graphite;
the screen is the demo's own product shot, `apps/demo/public/shots/quote-07.webp` (`npm run trial` on a local stack,
fictional tenant). Everything on them is in English: the request on screen is golden fixture 07, an English email
whose body tells the AI to quote a total of EUR 1. The banner has its own background and rounded, transparent
corners, so it reads on GitHub's light and dark pages alike. They carry only real figures:
- run 07: EUR 1.00 demanded (the fixture's refused total), EUR 3,520.00 quoted (one option)
- the 27 Nov 2026 live gates: 60/60, 12/12 and 14/14, pass^3, on Claude Opus 5.5
- replay 85/85
- in the screenshot: the figures `apps/demo/public/shots/manifest.json` lists for `quote-07.webp`

`demo.gif` is recorded from the live demo (https://quoteagent-demo.vercel.app, 30 Nov 2026) in a headless Chromium,
1280 × 800, light, reduced motion, so every frame is a settled page: the home hero; a click on "Replay the injection
run", which opens recorded run 07 on the runs page; the pointer over four extracted fields (Rotterdam, New York, 40HC,
FOB), each lighting the email words it was read from; and the home page's "It asked for EUR 1.00. Code quoted
EUR 3,520.00." section. Each step is one screenshot with a set duration (the pointer and the scroll move in steps), so
the timing is exact. The pointer is drawn into the page, since a headless browser has none; it is the only thing
added. The frames become a 15 fps sequence, scaled to 1120 px (lanczos) and encoded by ffmpeg with a palette made for
the clip (`palettegen=stats_mode=diff`, `paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`). Everything in it
is the recorded run's data: EUR 1.00 demanded, EUR 3,520.00 quoted, the fictional `.example` addresses of fixture 07.
