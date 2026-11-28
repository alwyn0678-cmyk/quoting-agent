# Demo redesign — direction A "Instrument" (2026-11-28)

**Why:** the demo (`apps/demo`) is a recruiter's first contact with QuoteAgent. It is clean but reads as a generic
template: system font, the proof (an injection caught, EUR 1.00 demanded → EUR 3,638.53 quoted) is below the first
screen on phones, "Walk through an example" opens the plainest run, the strongest evidence (a price linked to its
spreadsheet cell; extracted facts linked to the email's words) is buried, and there is no share preview.
**Research:** `docs/research/demo-design-best-in-class.md` (36 sites; patterns 1–12; audit; directions A/B/C).
**Owner decision (2026-11-28):** direction **A "Instrument"**; **demo only now**, dashboard restyle later.

## Direction
A calibrated instrument on warm paper: every value has a mark, a unit and a source (lab notebook × Stripe Docs).
Keep today's palette and the four actor colours (untrusted / model / code / escalate); add a real type pair and a
highlighter. Tokens exactly as in the research, section "A. Instrument".
- Type: Instrument Sans (variable, SIL OFL) for text and display (600, −0.03 em); IBM Plex Mono (SIL OFL) 400/500
  for labels, codes, cells, ids. Self-hosted WOFF2, Latin subset, ≤ 90 KB total, `font-display: swap` with
  metric-adjusted fallbacks; CJK text keeps the system font via `unicode-range`. Licences recorded in NOTICE.
- Highlighter `#fff0b3` (light) and its dark equivalent; every text pair ≥ 4.5:1 (target ≥ 5.4:1 as today).

## Scope
1. **Tokens and fonts** across both demo pages (`src/styles.css`, `Shell.tsx`).
2. **Home.** Headline ≤ 3 lines at 1440 px. The hero card replays the m22 run in four beats (the injection marked;
   what the model read; what code priced and the guard; EUR 1.00 struck against EUR 3,638.53) with ▶ Replay / pause,
   step dots and "Open this run". The beats are built only from the exported trace. On phones the hero card sits
   directly after the lede (inside the first 844 px screen). "Walk through an example" opens m22. The proof tiles
   become one compact lab-result row (k = 3, held-out split, date, model, audit log ↗). A "What to look at in two
   minutes" strip (3–4 links into the runs and the walkthrough), a byline line, and a link to `docs/CASE_STUDY.md`.
   An `og:image` share card (1200×630) generated at build time from the exported data, plus `og:`/`twitter:` meta.
3. **Run trace.** A sticky step rail in the actor colours (an escalation drawn as an amber square stop) and a mono
   run header built only from recorded fields. From 1024 px, email and extraction side by side with **brushing**:
   focusing or hovering an extracted field highlights its verbatim text in the email (highlighter sweep); fields
   whose value is not verbatim in the email are left unmarked (never fuzzy-matched). Notes become "Why" disclosures.
4. **Rate-import walkthrough.** From 1100 px the sheet stays sticky on the left while steps 2–6 scroll on the right;
   below that, a cell reference opens an inline row excerpt instead of scrolling back to step 1. A sticky 01–06
   progress chip bar. Shorter page on phones.
5. **Bugs from the audit:** `.verdict` overflow at 390 px (separators inside `nowrap` spans), `.ri-toc` overflow,
   tap targets (mapping badges 20 px, cell links 26–28 px) → ≥ 24 px, aiming for 44.

## Constraints (non-negotiable)
Static and keyless (fetch only own `data/*.json`; no analytics, no CDN). Never show buy rates (`SENSITIVE_KEYS` test
covers brushing, excerpts, the share card). Every figure comes from recorded data: no count-ups, no illustrative or
elapsed-time values; a number's value is never animated. Motion only explains cause and effect (150–200 ms state,
320 ms reveal, existing `--ease`); the replay is ≤ 4 s, interruptible, and its final frame is the static default;
with `prefers-reduced-motion` it shows the final frame and never autoplays. Real `button`s (Space plays/pauses,
arrows step), `:focus-visible` kept, steps announced through a polite live region, brushing on focus as well as
hover. No video, WebGL, or animation library. Works at 390 px: only deliberate containers scroll sideways; a sticky
element leaves ≥ 60 % of an 844 px screen. Bundle: JS growth ≤ 15 KB gzipped over today, fonts ≤ 90 KB.

## Acceptance criteria (each one pass/fail test or scripted check)
1. Fonts: the built site references only self-hosted WOFF2 files; total font bytes ≤ 90 KB (build-size test).
2. The hero replay's beats are derived from the m22 trace; a unit test fails if a beat shows a value absent from it.
3. Replay state machine (pure): play/pause/step/finish; reduced motion → final state, no autoplay (unit tests).
4. "Walk through an example" selects m22 (unit/smoke test).
5. Brushing: for every exported run, each marked span is a verbatim substring of that run's email; non-verbatim fields
   produce no mark (unit test over all 19 traces).
6. No sensitive keys reach brushing data, row excerpts or the share card (`build-demo-data.test.ts` extended).
7. `og:image` exists in the build, is 1200×630, and its figures equal the m22 trace's (test on the generator input).
8. Smoke render (`npm run smoke`) covers the hero replay final frame, the trace rail, brushing marks and the
   walkthrough's sticky layout markup.
9. Layout at 390 px: no element wider than the viewport except the sheet and picker rows; the hero card's top is
   < 844 px on the home page (scripted Playwright check, screenshots kept).
10. Contrast: every text token pair ≥ 4.5:1 in light and dark (unit test computing WCAG ratios from the tokens).
11. Existing gates stay green: root vitest, typechecks, `eval:replay` 85/85, `demo:data -- --check`, demo
    typecheck/build/smoke, CI.

## Out of scope
The product dashboard restyle (later pass, same tokens), new recorded runs, any change to pricing or the pipeline.
