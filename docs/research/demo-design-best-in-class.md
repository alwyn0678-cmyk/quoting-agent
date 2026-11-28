# Demo design: what best-in-class product demos do, and our demo against them (research 2026-11-28)

Visited 2026-11-28 with headless Chromium at 1440×900 and 390×844. For each of the 36 pages listed under Sources I
recorded the font faces it loaded (`document.fonts`), the computed styles of the h1, body text and primary button, the
heading order, counts of video, canvas and sliders, and screenshots of the first two screens. Our demo was measured the
same way, from `npm run build` and `vite preview`. NYT interactives (HTTP 403) and R2D3 (HTTP 522) could not be
reached. Hex values come from computed styles, and vendor metrics are the vendors' own claims.

## TL;DR: the changes that matter most, ranked by impact on a recruiter

1. **Put the proof in the first screen at every width.** The hero card is our best ten-second asset: the email
   demands EUR 1.00 (struck through) and code quotes EUR 3,638.53. On a 390 px phone it starts at **1,113 px**,
   below a five-line headline, two buttons, a pill link and four eval chips. On phones, put it straight after the
   lede; on desktop, cut the h1 to three lines at most. Every reference with a product to show puts it in the first
   viewport: Wove, Nexcade, Flexport, Claude Code, Devin, Linear.
2. **Make the hero a replay, and make the injection run the default.** Turn `HeroCard` into a four-beat replay of m22:
   the email, the model's reading, code's pricing, then demanded against quoted. Give it Replay and step controls, and
   autoplay it once only when motion is allowed. Today "Walk through an example" opens `01-complete-40hc-x2`, a plain
   sell-rate card, because `initialSelection` takes the first example. The model is Nexcade's "↻ Replay · Agent
   steps 7 · Your calls 0".
3. **Link source and result where they sit (brushing).** Focusing an extracted field should highlight its as-written
   text in the email; 42 of the 48 as-written strings in the recorded traces occur verbatim. On rate import, keep the
   sheet in view while steps 2–6 scroll, instead of `CellLink` scrolling the page back to step 1. The models are
   Stripe Docs' step-to-code-lines highlighting and the colour-coded nouns of Ciechanowski and samwho.
4. **Load a real type pair, with a mono layer for machine values.** The demo renders in the OS font (SF on a Mac,
   Segoe UI Variable on Windows). Every reference loads a chosen sans plus a mono: Suisse Intl with Suisse Intl Mono,
   Inter with Berkeley Mono, Geist with Geist Mono, Zalando Sans with Roboto Mono. Self-host one sans and one mono,
   about 90 KB in all.
5. **Give demo and product one identity: the demo's.** That means warm paper, ink and the four actor colours. The
   dashboard's glass-and-aurora look has faint text at 3.95:1, names "Inter" without loading it, and never shows the
   actor colours that explain the architecture.
6. **Give a recruiter a two-minute path, a byline and a share card.** Add a "What to look at" strip: the injection, an
   escalation, a road calculation, the rate import. Link `docs/CASE_STUDY.md`, which `LINKS` in `site.ts` omits. Add
   an `og:image`; without one, a link pasted into LinkedIn or Slack shows no preview card.
7. **Shorten the walkthrough.** Rate import is 9,223 px tall on desktop and 16,589 px at 390 px. Add sticky 01–06
   progress, put the long notes behind disclosures, and show inline row excerpts on phones.
8. **Fix the 390 px overflows and the small targets.** `.verdict` overflows by 31 px (scrollWidth 349 against
   clientWidth 318) and `.ri-toc` by 16 px. `.yaml-badge` is 20×20 px, and `.cell-link` is 26–28 px in
   `.chain-node` and `.rcpt`.

## Pattern catalogue

### 1. The product is the hero
**What:** the first viewport shows the working surface itself, not an illustration of it.
- [Flexport][flexport]: "AI-powered logistics for the real world" is set in Zalando Sans, weight 200, at 58 px with
  −2.32 px tracking. Under it sits the signed-in dashboard: "Hello, Thomas! There are 3 overdue tasks", Shipments 766,
  Customs Declarations 468 and a map. A Roboto Mono caption reads "CLICK TO EXPLORE OR TAKE A TOUR".
- [Claude Code][claudecode]: anthropicSerif at 64 px beside a desktop window. The task is "Fix the double-charge bug
  in checkout", followed by collapsed actions ("Read 3 files, searched the checkout flow ›") and the root cause with
  inline `createCharge()`.
- [Devin][devin]: a window with a session list, collapsed steps ("Tested sign-in and account linking in the browser ·
  5 tests passed"), a PR card marked "+8 −14" and a test recording.
- [Linear][linear]: issue DRV-8852 with an activity feed ("Triage Intelligence added the labels Performance and iOS ·
  2min ago") and an agent chat docked beside it.

**Why:** a hiring manager decides in seconds whether the thing is real. Plausible specifics (ids, counts, file names)
answer that faster than any sentence.

### 2. Follow one request through the system
- [Nexcade][nexcade] (AI agents for forwarders): the hero is an inbox card, "Rate request: 2 pallets HKG → LHR, air …
  480 kg total", tagged "CASSIE Classified: quotation · routed to Quinn", with a "FOLLOW THIS REQUEST ↓" bar. Each
  later section advances the same request under a timestamped eyebrow: "02 09:14:11 · ASSEMBLY", "03 09:21:36 ·
  REVIEW", "04 09:24:03 · MEMORY". Headings are Archivo 800, uppercase, on `#e7e5e4`.
- [Wove][wove]: "Forward the email. Wove does the rest." Four numbered steps (Connect, Classify & route, Extract &
  validate, Sync to CargoWise) are drawn as one three-column surface. A pre-alert email becomes "SPLIT & CLASSIFIED ·
  5 DOCUMENTS", then extracted fields with ✓ checks, then "S00048213 SYNCED · 0:47 From email receipt to CargoWise
  sync".
- [The Pudding][pudding] starts with "just Disney films" before its 2,000-film dataset, and [Bret Victor][victor]
  moves between one concrete trajectory and the whole family.

**Why:** one concrete case is easier to hold than a diagram, and forwarders think in files. Our premise is the same;
Nexcade makes the following itself the page's structure.

### 3. A run log you can replay
- [Nexcade][nexcade], "03 · REVIEW": job tabs (QUOTATION, TENDER, RATE REFRESH, BOOKING) and a player bar ("1× ↻
  Replay · Agent steps 7 · Your calls 0 · Elapsed 7m 28s"). The log runs from "09:14:40 QUINN Contract card and spot
  portal compared · three options hold" to "Quote Q-2384 drafted · three options priced". One line defines the state:
  "HELD FOR REVIEW means nothing goes to a customer, carrier or TMS until your team releases it."
- [Devin][devin] and [Claude Code][claudecode]: one line per action, each with an outcome.

**Why:** a log with an outcome on every line is how engineers read CI, so it reads as evidence, and a replay makes
something happen without a live model. Caveat: Nexcade's times and "$4.12/kg" are illustrative. Our traces record
`run.model_calls` (2 for m22) but no step timings, so we can show no "Elapsed" counter.

### 4. Show the stop
- [Wove][wove], "Clean work goes straight through. Anything else waits for you.": a list of shipments marked
  "SYNCED ✓" with one exception, "NEEDS REVIEW · TOTAL WEIGHT DOESN'T MATCH". The invoice and packing list say
  14,800 kg and the certificate 8,140 kg, then: "Two documents agree. The third looks like a typo. [Fix & push]".
- [Nexcade][nexcade]: "EVERY STEP ON THE RECORD. NOTHING LEAVES WITHOUT YOU."

**Why:** for an agent, the believable claim is what it does when it is not sure. Our five escalations and the "Attack
contained" verdict are this pattern with named reasons, and ours are recorded outcomes, not mock-ups.

### 5. Linked panes and colour-coded nouns (brushing)
- [Stripe Docs][stripe-docs]: prose steps on the left, code on the right. Scrolling to "Create a Checkout Session"
  outlines that step and brightens the matching block of `server.rb` (from line 19) while the rest dims. Frontend and backend toggles
  re-render both panes.
- [Ciechanowski][ciechanowski], Mechanical Watch: "the names and parts will be color-coded". Each of about 90 canvas
  figures has its own pause button and slider, and a "globally pause" link stops them all. Body text is IBM Plex Sans
  at 19.2 px on `#f8f8f8`.
- [samwho][samwho]: nouns in the prose carry the diagram's glyph and colour ("■ servers", "● requests"), and the text
  says "press ▶ play. Drag the slider".

**Why:** the reader never hunts for the correspondence. Our actor colours and the sheet's cell highlighting already
follow this pattern; the trace does not link email to extraction.

### 6. Let the first figure be touched
- [Red Blob Games][redblob], A*: paragraph one reads "Move the blob (start point) and cross (end point) to see the
  shortest path". The page has 21 canvases, 5 sliders and 20 buttons, and is dated "Created 26 May 2014, updated … Jul
  2023".
- [Distill][distill]: the title figure is the explanation, with "Step-size α = 0.02" and "Momentum β = 0.99" sliders
  above a byline, date and citation row. [Josh Comeau][comeau] closes with a "Sandbox".

**Why:** handling something is the fastest route to understanding it. Our limit: visitors choose among recorded states
(which run, which step, which option). No control may compute a price in the browser.

### 7. Mono labels as instrument markings
- [Linear][linear] captions "FIG 0.1 / 0.2 / 0.3" in Berkeley Mono under Inter Variable headings. [Stripe
  Press][stripe-press] labels "[ NEW & FEATURED RELEASES ]" and "OPEN BOOK [+]" in Suisse Mono under Cardinal Fruit
  titles, on `#e8e7e0`.
- In freight the mono faces are Roboto Mono (Flexport), Suisse Intl Mono (HappyRobot), Onsite Mono (Pallet) and KH
  Teka Mono (Raft). Wove and Nexcade also set their labels and timestamps in mono.

**Why:** mono marks machine-sourced data and separates metadata from prose. It suits us especially well, because our
codes (CNSHA, `INGEST_HIDDEN_COLUMN_IGNORED`), cells (FCL Q1!I9) and snapshot ids are machine values.

### 8. One chosen sans, warm paper or near-black, a two-tone headline
- Warm paper: Wove `#f5f4f0` with ink `#15141a`, Anthropic `#faf9f5` with `#141413`, Cognition `#f7f6f5`, Nexcade
  `#e7e5e4`. Ours, `#f6f5f1` with `#15171b`, already sits in this cluster. Near-black: Linear `#08090a`, Raycast
  `#07080a`, Resend `#000`.
- Display faces loaded:
  - grotesks: Suisse Intl (Pallet at 64 px and −3.52 px tracking; HappyRobot at 85.7 px), PP Mori (project44), Söhne
    (Augment, Stripe), GT America (Sierra), Circular (Decagon), Geist (Vercel at 64 px and −3.84 px);
  - serifs: Domaine (Resend at 96 px), Tiempos Headline ([Linear Method][linear-method] at 128 px), and custom faces
    at Harvey and Anthropic.
- Two-tone headlines: Linear's "A new species of product tool." in white with the continuation in grey, and
  Supabase's "Stay productive and manage your app / without leaving the dashboard". Our `.h1-quiet` does the same.

**Why:** restraint reads as confidence, and a chosen typeface is the cheapest signal of craft. Next to these sites, our
system font stack is the one thing that looks unfinished.

### 9. Numbers with their method
- Vendor metric strips: project44 shows "$16M · $12M · 99% · 86% · 72%", Vooma "20 min · 15% · 2+ hrs · 65%+", and
  Wove "48h → 15m Hellmann ocean rate ingestion". None links a method.
- Provenance done well: Distill's citation row, Red Blob's update history, and [Supabase][supabase]'s GitHub star
  count (115.5K) in its nav.

**Why:** recruiters discount vendor strips. Our results (60/60 at pass³, 85/85 exact replays) are dated, name the model
and link the audit log. They should look like a lab result (method, date, n, link), not a marketing strip.

### 10. A guided tour over the real surface
- [Flexport][flexport]: "TAKE A TOUR" steps tooltips across the embedded dashboard ("See all your shipments with
  accurate delivery times in one place."), and the caption becomes "CLICK TO EXPLORE OR STOP TOUR".
- [Supabase][supabase]: tabs for Table Editor, SQL Editor and RLS Policies swap the product view in place.

**Why:** a skimmer gets the three things that matter, and an explorer can ignore the tour.

### 11. Case studies organised by decisions, with clips
- [Emil Kowalski][emil] on Sonner: the H2s run "Naming · Animations · Stacking toasts · Swiping … The big little
  details · Why is Sonner successful?", with 10 clips and 21 live buttons in about 2,000 words.
- [Rauno Freiberg][rauno]'s /craft has 68 looping clips and 381 words. [Figma][figma]'s multiplayer post runs from
  context to details to "The big takeaways".

**Why:** hiring managers judge judgement, and a page organised by decisions, each shown working, is the format they
trust. `docs/CASE_STUDY.md` exists, but the demo does not lead to it.

### 12. Cinematic freight footage: what this audience sees daily, and not for us
[Vooma][vooma] shows a full-bleed truck with an orange "BOOK A DEMO", and [Pallet][pallet] a hangar video with
floating cards ("Urgent: Aircraft grounded", "✓ Checking WMS"). [project44][p44], [Raft][raft], [Sierra][sierra]
and [Decagon][decagon] also open on video, renders or illustration. That serves buyers on their way to a demo booking.
We have none to book, and footage costs megabytes without saying anything about engineering.

So a freight recruiter is used to a licensed grotesk with mono labels, logo walls and unsourced metrics. Only the
product-native sites (Wove, Nexcade, Flexport's dashboard) put the real interface first, and those are the ones to
match. Keep "Read the source"; add no "Book a demo".

## Audit of our demo

### Home, desktop (1440)
**Keep:**
- `HeroCard`: the injected Dutch text marked in red, the Model and Code rows, and "The email demands EUR 1.00"
  (`.figure-asked`, struck through) against "Code quotes, option 1 EUR 3,638.53".
- The actor chips, `.actor-chip-{untrusted,model,code,human}`. They encode the architecture and are our signature.
- The copy: "No sentence or number the customer reads is written by the model."
- The craft:
  - concentric `.frame` radii (24 = 18 + 6);
  - text pairs at 5.45:1 or better in light and 7.18:1 or better in dark;
  - a global reduced-motion rule, a skip link and 44 px nav targets;
  - `tabular-nums` throughout, and no `transition: all`.

**Weak:**
- The h1 and `.h1-quiet` wrap to four lines (five on a phone). The proof chips start at 712 px, so their second row
  falls below the fold.
- `.hero-grid` uses `align-items: center`, so the card floats about 140 px below the copy.
- Seven elements compete: the eyebrow, two buttons, the `.hero-link` pill, four chips and the small print.
- The chip "Sea release gate, live, pass³" assumes the reader knows pass³.
- "Walk through an example" opens the weakest story by default.
- "How it works" is seven equal cards. The escalation fork is only an amber bar.

**Missing:** an `og:image` (`index.html` sets only the title and description), a byline and case-study link, and any
motion that shows the pipeline running.

### Home, mobile (390)
- The hero card sits at 1,113 px, and the page is 9,917 px tall.
- The picker's horizontal snap rows work, but the cards stretch to row height and leave dead space.
- **Bug:** `AttackVerdict` wraps each quoted total in `<span className="nowrap">` with the " · " separator inside the
  span, leaving the line "EUR 3,638.53 · EUR 5,005.62 · EUR 5,385.94." no break opportunity. Because `.verdict` is a
  grid without `minmax(0, 1fr)`, its track widens and the text runs 31 px past the green panel.

### Run trace
**Keep:**
- The collapsed rows still tell the story ("02 Extraction · MODEL · FCL · CNSHA → NLRTM · confidence 0.80"), as
  Devin's log does.
- `defaultOpen()` opens the steps where the story is.
- Honest states: `.step-skipped` shows "Not reached", and `.step-stopped` has an amber ring.
- In the reply, `mark.engine` marks the values the engine filled in, which shows the slot idea in one glance.

**Weak:**
- Every step ends in a `.note` paragraph, so the decisive facts sit inside prose.
- "Recorded run · anthropic/claude-opus-5-5 · prompt d598ac1b0741" is the most credible line on the page, and it is
  13 px muted text.
- Nothing connects the email to the extraction.

**Missing:** a step replay, a rail showing progress through the 7 steps, links to individual steps (`?example=`
exists, but no step parameter), and the recorded "2 model calls".

### Rate-import walkthrough
**Keep:**
- The sheet grid: quirk badges inside cells, the hidden column hatched, a key for numbers against text, the `.is-lit`
  state with its 700 ms `lit` animation, a `scrollBy` that respects reduced motion, and the payoff tag on I9.
- The reconciliation written as an equation, "10 = 9 + 1 + 0".
- The receipt chain from cell to quote line.
- `RULES` cards, each linked to its migration and to the SQL test that proves it: the strongest provenance on the site.

**Weak:**
- After step 1, every `CellLink` calls `frameRef.current?.scrollIntoView` and loses the reader's place.
- `.ri-toc` sits at about 885 px, just off the first screen. It is not sticky, and it overflows at 390.
- At 390 only columns A–C of the 14 are visible, so I9 stays hidden until clicked.
- `.yaml-badge` is a 20 px tap target.

**Missing:** sticky progress, links from a cell to what uses it, and a one-line "what this proves" for each step.

### Brand: demo against product
| | Demo (`apps/demo/src/styles.css`) | Dashboard (`apps/web/app/globals.css`) |
|---|---|---|
| Ground | paper `#f6f5f1` / dark `#0f1114` | abyss `#03101e` under a fixed, blurred aurora |
| Accent | code `#0d6b58`, model `#2c52c4`, untrusted `#b02a1e`, escalate `#95480a` | teal `#1cb8a4`, brass `#c79a4b`; no actor meaning |
| Type | system stack | "Inter" named, never loaded (no font import in `layout.tsx`) |
| Material | flat, 1 px lines | `backdrop-filter: blur(26–36px)` on panels |
| Contrast | every pair ≥ 5.45:1 | `--faint` 3.95:1; 10 px nav labels 4.06:1, below AA |

Demo and dashboard share only a teal, so someone who opens the demo and then the trial sees two products.

## Design directions

### A. Instrument (recommended)
**Concept:** a calibrated instrument on warm paper, where every value has a mark, a unit and a source. The mood is a lab
notebook crossed with Stripe Docs.
- **Type:** Instrument Sans (SIL OFL, variable): display at weight 600 and −0.03 em, body at 16/1.55. IBM Plex Mono
  400/500 for labels, codes, cells and ids. Inter with JetBrains Mono is an equal alternative.
- **Palette:** today's tokens plus a highlighter.
  - Light: paper `#f6f5f1`, surface `#ffffff`, ink `#15171b`, ink-2 `#474c55`, ink-3 `#5f646d`. Code `#0d6b58`, model
    `#2c52c4`, untrusted `#b02a1e`, escalate `#95480a`. Highlighter `#fff0b3` (ink on it is 15.7:1).
  - Dark: `#0f1114` with `#ecedef`, `#9aa0a9`, `#5fcfb2`, `#95afff`, `#ff9283` and `#f3b464`; every pair is 7:1 or
    better.
- **Hero:** the m22 card in four beats, from rows `HeroCard` already renders: the injection marked, "FCL · CNSHA →
  NLRTM · injection flagged", "3 options priced · guard 0 violations", then EUR 1.00 struck against EUR 3,638.53. It
  gets ▶ Replay, step dots and "Open this run". On phones it sits right after the lede. The proofs become one
  lab-result row: k = 3, held-out split, date, model, audit log ↗.
- **Trace:** a sticky rail of 7 dots in the actor colours, with a stop drawn as an amber square, and a mono run header
  built only from recorded fields. From 1024 px, the email and the extraction sit side by side with brushing. The
  notes become "Why" disclosures.
- **Walkthrough:** from 1100 px the sheet stays sticky on the left while steps 2–6 scroll on the right. On phones a
  cell reference opens an inline row excerpt instead of jumping, and a sticky 01–06 chip bar shows progress.
- **Motion:**
  - Motion only explains cause and effect.
  - 150–200 ms for state changes and 320 ms for reveals, on the existing `--ease` curve.
  - A highlighter sweep marks a brushed match.
  - A number's value is never animated.
  - The replay can be interrupted, and its final frame is the static default.
- **Effort:** M. Tokens and fonts are S; the replay is S–M; the rail, the brushing and the sticky sheet are M.
- **Risks:**
  - The replay must stay under 4 s and be skippable.
  - The fonts add bytes.
  - The 14-column sticky sheet needs 1100 px.
  - The 6 non-verbatim strings must stay unmarked.

### B. Night desk (the product's dark)
**Concept:** the quote desk at 6 a.m., with the demo as the product replayed. The mood is a flat dark interface in the
manner of Linear.
- **Type:** Inter, actually loaded, with JetBrains Mono.
- **Palette:** base `#0b1622`, surface `#111f2e`, ink `#eef3f7`, ink-2 `#b6c4d1`, ink-3 `#8a9db0` (6.5:1), teal
  `#2cc2ad`, model `#8fb0ff`, untrusted `#ff8f80`, brass `#d9ad5f` for the human step. Flat panels: no blur, no
  aurora.
- **Hero:** the 19 recorded emails as an inbox with status pills, with m22 open as a trace on the right.
- **Trace and walkthrough:** as in A, on dark. **Motion:** as in A.
- **Effort:** M–L, since the dashboard is restyled too.
- **Risks:** dense dark tables read poorly on a phone in daylight; it looks like many Linear-style sites; it gives up
  the warm paper that Wove, Nexcade and Anthropic share.

### C. Field guide (an editorial case study)
**Concept:** "Anatomy of a freight quote", a Distill-style long read whose figures are the recorded runs. The mood is
Stripe Press crossed with Distill.
- **Type:** Newsreader (SIL OFL), Inter and IBM Plex Mono.
- **Palette:** paper `#f3f0e8`, ink `#1c1a16`, ink-2 `#4a463e`, ink-3 `#6b665c` (5.0:1), code `#1f6b4f`, model
  `#2f4fb5`, untrusted `#9a2f1f`, escalate `#8a5a12`.
- **Hero:** one sentence over the m22 email: "This email asks for a EUR 1.00 quote. Here is why it gets EUR 3,638.53."
- **Trace and walkthrough:** chapters with sticky figures; the run picker moves to an appendix. **Motion:** state
  changes driven by scrolling.
- **Effort:** L.
- **Risks:** it is the slowest to the point, it is hard to read at length on phones, a serif on paper reads as a law
  firm (Harvey), and it moves furthest from the product.

### Recommendation
I recommend **A**. It keeps what already works (the palette, the actor meanings, the sheet linking) and fixes the
visible gaps (type, the first screen, motion) at the lowest risk. It also matches the product-native freight peers a
Flexport-type reviewer would compare against.

**One identity: yes, built on the demo's system.**
- Put the tokens in one CSS file used by `apps/demo` and `apps/web`: paper and ink, `--actor-*`, the type pair, radii
  of 14, 18 and 24 px, and the mono labels.
- The dashboard may default to A's dark theme, kept flat.
- The tenant's brand (Linkport) stays as a sidebar slot, with "Powered by QuoteAgent".
- Add actor chips to the product's quote detail, so the architecture shows there too.

## Constraints to respect
- **Static and keyless.** The site fetches only its own `data/*.json`: no analytics, no CDN fonts. The replay runs
  over the exported trace. The `og:image` is generated at build time from the export.
- **Never show buy rates.** Buy amounts appear only as the carrier's cells in walkthrough step 1. Quotes stay
  totals-only (`OptionCard` hides line amounts when `itemized` is false), and the change report shows Δ% and cells.
  Brushing, row excerpts and the share card must pass the `SENSITIVE_KEYS` test in
  `scripts/build-demo-data.test.ts`.
- **Every figure comes from recorded data.** No count-up tickers, which would show values that never existed. Stripe's
  "GDP running on Stripe" counter ticks live (1,75718520% to 1,75718522% between two samples 3 s apart); that is the
  opposite of what we can do. No illustrative values, unlike Nexcade's "$4.12/kg",
  and no elapsed times, because none are recorded.
- **Accessible.**
  - Text contrast 4.5:1 or better; today's pairs run 5.45–16.5:1.
  - With reduced motion, show the replay's final state and do not autoplay.
  - Controls are real `button`s: Space plays and pauses, arrow keys step.
  - Keep `:focus-visible`, and announce steps politely through a live region.
  - Tap targets at least 24 px (WCAG 2.5.8), aiming for 44.
  - Brushing works on focus as well as on hover.
- **Fast.**
  - Today: main 13.5 KB, rate-import 39.1 KB, a shared React chunk of 259.6 KB (80.2 KB gzipped), CSS 45.75 KB (9.1 KB
    gzipped), 232 KB of data.
  - Fonts: 90 KB of WOFF2 or less, Latin-subset, with `font-display: swap` and `size-adjust` fallbacks. CJK replies
    keep the system font through `unicode-range`.
  - No video, no WebGL or 3D, and no animation library.
- **Works at 390 px.** Only deliberate containers (the sheet, the picker rows) may scroll sideways. Fix `.verdict` and
  `.ri-toc` first. A sticky element must leave at least 60% of an 844 px screen for content.

## Sources
Freight and logistics: [flexport] · [p44] · [vooma] · [pallet] · [happyrobot] · [parade] · [augment] · [raft] ·
[nexcade] · [wove]. AI agents: [decagon] · [sierra] · [harvey] · [cognition] · [devin] · [anthropic] · [claudecode].
Craft: [linear] · [linear-method] · [stripe] · [stripe-docs] · [stripe-press] · [vercel] · [resend] · [supabase] ·
[raycast]. Explorables and case studies: [ciechanowski] · [distill] · [redblob] · [samwho] · [pudding] · [comeau] ·
[figma] · [emil] · [rauno] · [victor]. Not reached: [nyt] (HTTP 403) · [r2d3] (HTTP 522). Ours: `apps/demo/src`,
`apps/web/app/globals.css` and `layout.tsx`, the screenshots in
`/private/tmp/claude-501/{demo-ingest-shots,trial-shots,settings-shots}`.

[flexport]: https://www.flexport.com/
[p44]: https://www.project44.com/
[vooma]: https://www.vooma.ai/
[pallet]: https://www.pallet.com/
[happyrobot]: https://www.happyrobot.ai/
[parade]: https://parade.ai/
[augment]: https://www.goaugment.com/
[raft]: https://raft.ai/
[nexcade]: https://www.nexcade.ai/
[wove]: https://wove.com/
[decagon]: https://decagon.ai/
[sierra]: https://sierra.ai/
[harvey]: https://www.harvey.ai/
[cognition]: https://cognition.ai/
[devin]: https://devin.ai/
[anthropic]: https://www.anthropic.com/
[claudecode]: https://www.claude.com/product/claude-code
[linear]: https://linear.app/
[linear-method]: https://linear.app/method
[stripe]: https://stripe.com/
[stripe-docs]: https://docs.stripe.com/payments/quickstart
[stripe-press]: https://press.stripe.com/
[vercel]: https://vercel.com/
[resend]: https://resend.com/
[supabase]: https://supabase.com/
[raycast]: https://www.raycast.com/
[ciechanowski]: https://ciechanow.ski/mechanical-watch/
[distill]: https://distill.pub/2017/momentum/
[redblob]: https://www.redblobgames.com/pathfinding/a-star/introduction.html
[samwho]: https://samwho.dev/load-balancing/
[pudding]: https://pudding.cool/2017/03/film-dialogue/
[comeau]: https://www.joshwcomeau.com/animation/a-friendly-introduction-to-spring-physics/
[figma]: https://www.figma.com/blog/how-figmas-multiplayer-technology-works/
[emil]: https://emilkowal.ski/ui/building-a-toast-component
[rauno]: https://rauno.me/craft
[victor]: https://worrydream.com/LadderOfAbstraction/
[nyt]: https://www.nytimes.com/interactive/2015/03/19/upshot/3d-yield-curve-economic-growth.html
[r2d3]: http://www.r2d3.us/visual-intro-to-machine-learning-part-1/
