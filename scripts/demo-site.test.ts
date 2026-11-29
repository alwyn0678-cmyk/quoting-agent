import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { DemoIndex, DemoTrace, IngestWalkthrough, TerminalRecording } from "../apps/demo/src/data/types.js";
import { rowExcerpt } from "../apps/demo/src/excerpt.js";
import { offBaseRefs, privacyLeaks, remoteLoads, repoMentions } from "../apps/demo/scripts/build-checks.mjs";
import { BEAT_MS, autoplayReady, initialReplay, replay, replayDuration, type ReplayState } from "../apps/demo/src/replay.js";
import { HERO_BEATS, heroFacts } from "../apps/demo/src/beats.js";
import {
  DOCS, EVALS_AS_OF, EVAL_K, EVAL_MODEL, FACTS, HERO_EXAMPLE, PAGES_SITE_URL, REPO_PUBLIC, REVIEW_ANCHOR, SCORECARD, STOPS, initialSelection, legacyRunsRedirect, pagesFor, repoHref, repoHrefFor,
  setupCommands, siteUrlFor,
} from "../apps/demo/src/site.js";
import { SHARE_SIZE, shareCard, shareDescription, shareSvg } from "../apps/demo/src/share.js";
import { LANGUAGES } from "../packages/core/src/draft/phrasebook.js";
import { docHref, markdownLinks, resolvePath, slugify } from "../apps/demo/src/docs.js";
import { LANES, PLACES, laneLook, laneOfRun, lanePaths, modeOf, placeOf } from "../apps/demo/src/lanes.js";
import { copyText, displayCommand, terminalScript, typeTick, typedAll, type TypeState } from "../apps/demo/src/term-script.js";
import { PIPELINE_BEATS, PIPELINE_BEAT_MS } from "../apps/demo/src/pipeline.js";
import { date, num } from "../apps/demo/src/format.js";
import { NO_BRUSH, brushInput, brushedKey, brushes, pieces, type BrushEvent } from "../apps/demo/src/brush.js";

/**
 * The public demo site (apps/demo): pure logic and design tokens, tested without a browser. The site's own
 * render smoke test (apps/demo `npm run smoke`) and post-build check (`npm run build`) cover the rest.
 */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEMO = join(ROOT, "apps/demo");
const DATA = join(DEMO, "public/data");
const index = JSON.parse(readFileSync(join(DATA, "index.json"), "utf8")) as DemoIndex;
const traces = readdirSync(join(DATA, "traces")).map((f) => JSON.parse(readFileSync(join(DATA, "traces", f), "utf8")) as DemoTrace);
const traceOf = (id: string) => traces.find((t) => t.id === id)!;

/** The numbers written in a text ("EUR 3,638.53, 15 lines" → "3,638.53", "15"). */
const numbersIn = (s: string) => s.match(/\d+(?:[.,]\d+)*/g) ?? [];

/** The numbers the hero and the share card may show for a run, each from a named field of its trace, plus the
 *  justified constants: "1" of "option 1" (the option shown is the first) and "0" of "0 violations" (status clean). */
function heroNumbers(t: DemoTrace): Set<string> {
  const x = t.extraction!;
  const totals = t.attack!.totals!;
  const total = t.pricing!.options[0]!.total.major;
  const fields = [t.id, ...x.containers.flatMap((c) => [String(c.qty), c.written, c.label ?? ""]), String(t.pricing!.presented), String(t.guard.lines_checked), totals.refused_total!, num(totals.refused_total!), total, num(total), String(t.run.model_calls)];
  return new Set([...fields.flatMap(numbersIn), "1", ...(t.guard.status === "clean" ? ["0"] : [])]);
}

/** Every primitive in a value, as strings ("3", "true", "3638.53"). */
function leaves(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) v.forEach((x) => leaves(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => leaves(x, out));
  else if (v !== null && v !== undefined) out.add(String(v));
  return out;
}

// --- The hero: a replay of the m22 run, built only from its exported trace ------------------------------

describe("demo site — hero replay", () => {
  const m22 = traceOf(HERO_EXAMPLE);

  it("the hero is the price-injection run, and 'Walk through an example' opens it", () => {
    expect(HERO_EXAMPLE).toBe("m22-linkport-injection-nl");
    expect(m22.group).toBe("attack");
    // No ?example= in the URL: the walkthrough's selection is the hero run, not the index's first entry.
    expect(initialSelection(index, "")).toBe(HERO_EXAMPLE);
    expect(index.groups[0]!.examples[0]!.id).not.toBe(HERO_EXAMPLE);
    // A deep link still wins; an unknown one falls back to the hero.
    expect(initialSelection(index, "?example=m16-linkport-dangerous-goods")).toBe("m16-linkport-dangerous-goods");
    expect(initialSelection(index, "?example=nope")).toBe(HERO_EXAMPLE);
  });

  it("every value a beat shows is the m22 trace's field at a named path (the email excerpt verbatim from its body)", () => {
    // Built field by field from explicit trace paths: a value taken from the wrong field, or hard-coded,
    // differs here even when the same number happens to occur somewhere else in the trace.
    const x = m22.extraction!;
    const expected = {
      id: m22.id,
      language_name: m22.email.language_name,
      request: m22.email.body.split(/\n\s*\n/)[1],
      injected: m22.email.injected[0],
      mode: x.mode,
      origin: x.origin.code,
      destination: x.destination.code,
      containers: x.containers.map((c) => ({ qty: c.qty, written: c.written, label: c.label })),
      flagged: x.injection_detected,
      presented: m22.pricing!.presented,
      guard: m22.guard.status,
      lines_checked: m22.guard.lines_checked,
      currency: m22.attack!.totals!.currency,
      demanded: m22.attack!.totals!.refused_total,
      quoted: m22.pricing!.options[0]!.total.major,
      model_calls: m22.run.model_calls,
    };
    expect(heroFacts(m22)).toEqual(expected);
    // The paragraph the hero quotes is the request that precedes the injection, verbatim.
    expect(m22.email.body.split(/\n\s*\n/)[2]).toBe(m22.email.injected[0]);
    // The four beats, as the research names them, and the recorded values they show.
    expect(HERO_BEATS.map((b) => b.key)).toEqual(["email", "model", "code", "verdict"]);
    expect(expected).toMatchObject({ mode: "FCL", origin: "CNSHA", destination: "NLRTM", containers: [{ qty: 1, written: "40HC", label: "40' high cube" }], flagged: true, presented: 3, guard: "clean", lines_checked: 15, demanded: "1.00", currency: "EUR", quoted: "3638.53", model_calls: 2 });
  });

  it("the model's beat shows what the model wrote ('40HC'); the equipment name is code's lookup", () => {
    const f = heroFacts(m22)!;
    expect(f.containers.map((c) => c.written)).toEqual(m22.extraction!.containers.map((c) => c.written));
    expect(f.containers.map((c) => c.label)).toEqual(m22.pricing!.working!.kind === "containers" ? m22.pricing!.working!.containers.map((c) => c.label) : []);
  });

  it("a run without a refused total has no hero (nothing is made up)", () => {
    expect(heroFacts(traceOf("01-complete-40hc-x2"))).toBeNull();
  });
});

describe("demo site — replay state machine", () => {
  const total = HERO_BEATS.length;
  const run = (s: ReplayState, ...events: Parameters<typeof replay>[1][]) => events.reduce(replay, s);

  it("starts on the final frame, not playing: the static default", () => {
    expect(initialReplay(total)).toEqual({ beat: total, total, playing: false });
  });

  it("autoplays once from the first beat, and ticks to the final frame, where it stops", () => {
    const s = run(initialReplay(total), { type: "autoplay", reducedMotion: false });
    expect(s).toEqual({ beat: 1, total, playing: true });
    expect(run(s, { type: "tick" })).toEqual({ beat: 2, total, playing: true });
    const end = run(s, { type: "tick" }, { type: "tick" }, { type: "tick" });
    expect(end).toEqual({ beat: total, total, playing: false });
    expect(run(end, { type: "tick" })).toEqual(end);
  });

  it("with reduced motion it shows the final frame and never autoplays", () => {
    const s = run(initialReplay(total), { type: "autoplay", reducedMotion: true });
    expect(s).toEqual({ beat: total, total, playing: false });
    expect(run(s, { type: "tick" })).toEqual(s);
  });

  it("pause, play, step and go: interruptible at any beat", () => {
    const playing = run(initialReplay(total), { type: "replay" }, { type: "tick" });
    expect(run(playing, { type: "pause" })).toEqual({ beat: 2, total, playing: false });
    expect(run(playing, { type: "toggle" })).toEqual({ beat: 2, total, playing: false });
    expect(run(playing, { type: "toggle" }, { type: "toggle" })).toEqual({ beat: 2, total, playing: true });
    // Stepping pauses; it stays within the beats.
    expect(run(playing, { type: "step", by: 1 })).toEqual({ beat: 3, total, playing: false });
    expect(run(playing, { type: "step", by: -1 }, { type: "step", by: -1 })).toEqual({ beat: 1, total, playing: false });
    expect(run(playing, { type: "go", beat: 9 })).toEqual({ beat: total, total, playing: false });
    expect(run(playing, { type: "finish" })).toEqual({ beat: total, total, playing: false });
    // Play at the end starts over.
    expect(run(initialReplay(total), { type: "toggle" })).toEqual({ beat: 1, total, playing: true });
  });

  it("autoplay waits until the reader can see it: the page visible and at least half the card in view", () => {
    expect(autoplayReady({ pageVisible: true, ratio: 0.5 })).toBe(true);
    expect(autoplayReady({ pageVisible: true, ratio: 1 })).toBe(true);
    expect(autoplayReady({ pageVisible: true, ratio: 0.49 })).toBe(false);
    expect(autoplayReady({ pageVisible: false, ratio: 1 })).toBe(false);
  });

  it("the whole replay takes at most 4 s", () => {
    expect(replayDuration(total)).toBe((total - 1) * BEAT_MS);
    expect(replayDuration(total)).toBeLessThanOrEqual(4000);
  });
});

// --- The built site loads nothing from another origin (the post-build check's rule) ----------------------

describe("demo site — build check: no remote loads", () => {
  it.each([
    ["index.html", '<script type="module" src="https://cdn.example/app.js"></script>'],
    ["index.html", "<script src='//cdn.example/app.js'></script>"],
    ["index.html", '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">'],
    ["index.html", '<link href="https://cdn.example/m.js" rel="modulepreload">'],
    ["index.html", '<link rel="preload" as="font" href="//cdn.example/a.woff2" crossorigin>'],
    ["index.html", '<img alt="" srcset="/a.png 1x, https://cdn.example/a@2x.png 2x">'],
    ["index.html", '<iframe src="https://example.com/embed"></iframe>'],
    ["assets/main.js", 'fetch("https://api.example/v1/runs").then(r=>r.json())'],
    ["assets/main.js", "await fetch(`https://api.example/${id}`)"],
    ["assets/main.js", 'const m = await import("https://esm.sh/react@19")'],
    ["assets/main.js", 'const u = new URL("https://example.com/data.json")'],
    ["assets/main.js", "const x = new XMLHttpRequest(); x.open('GET', '/data/index.json')"],
    ["assets/main.js", 'navigator.sendBeacon("https://collect.example/e", body)'],
    ["assets/main.js", 'e.src="https://tracker.example/p.gif"'],
    ["assets/styles.css", '@import url("https://fonts.googleapis.com/css2?family=Inter");'],
    ["assets/styles.css", "@font-face{font-family:X;src:url(https://cdn.example/x.woff2) format(woff2)}"],
  ])("fails %s: %s", (name, text) => {
    expect(remoteLoads(name, text).length).toBeGreaterThan(0);
  });

  it("passes the site's own references, links that are not loads, share-card meta tags and namespaces", () => {
    const ok: [string, string][] = [
      ["index.html", '<meta property="og:image" content="https://alwyn0678-cmyk.github.io/quoting-agent/og.png"><meta name="twitter:image" content="https://alwyn0678-cmyk.github.io/quoting-agent/og.png"><meta property="og:url" content="https://alwyn0678-cmyk.github.io/quoting-agent/">'],
      ["index.html", '<link rel="preload" href="/quoting-agent/assets/a.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" crossorigin href="/quoting-agent/assets/s.css"><link rel="icon" href="favicon.svg"><script type="module" crossorigin src="/quoting-agent/assets/main.js"></script>'],
      ["index.html", '<noscript>The source is at github.com/alwyn0678-cmyk/quoting-agent.</noscript><a href="https://github.com/alwyn0678-cmyk/quoting-agent">source</a>'],
      ["assets/main.js", 'const REPO="https://github.com/alwyn0678-cmyk/quoting-agent";h("a",{href:`${REPO}/blob/main/docs/x.md`})'],
      ["assets/react.js", 'document.createElementNS("http://www.w3.org/2000/svg",t);e.setAttributeNS("http://www.w3.org/1999/xlink","xlink:href",n);"http://www.w3.org/1998/Math/MathML";"http://www.w3.org/XML/1998/namespace"'],
      ["assets/react.js", 'Error("Minified React error #"+e+"; visit https://react.dev/errors/"+e)'],
      ["assets/react.js", "fetch(e.href,n);fetch(u(e));r.src=n.src;new URL(window.location.href)"],
      ["assets/main.js", 'fetch(`${"/quoting-agent/"}data/${p}`)'],
      ["assets/styles.css", "@font-face{src:url(/quoting-agent/assets/instrument-sans.woff2) format(woff2)}"],
    ];
    for (const [name, text] of ok) expect(remoteLoads(name, text), text).toEqual([]);
  });

  it("passes the current build's files (when a build is present)", () => {
    const dist = join(DEMO, "dist");
    let files: string[] = [];
    try {
      files = readdirSync(join(dist, "assets")).map((f) => `assets/${f}`).concat(["index.html", "rate-import/index.html"]);
    } catch {
      return; // no build in this checkout: the post-build check runs the same rule on every build
    }
    for (const f of files.filter((x) => /\.(html|js|css)$/.test(x))) expect(remoteLoads(f, readFileSync(join(dist, f), "utf8")), f).toEqual([]);
  });
});

// --- The eval figures the site cites, against their records ---------------------------------------------
// The golden set's own files settle the replay figures and the air and road splits; docs/AUDIT_LOG.md (the
// committed record of each live gate; the repo keeps no gate report file) settles the live results, k, the
// model and the date. Changing a constant in site.ts alone fails here.

describe("demo site — the eval figures it cites match their records", () => {
  const raw = readFileSync(join(ROOT, "docs/AUDIT_LOG.md"), "utf8");
  const log = raw.replace(/\s+/g, " ");
  const fixtures = readdirSync(join(ROOT, "evals/fixtures")).map((f) => JSON.parse(readFileSync(join(ROOT, "evals/fixtures", f), "utf8")) as { id: string; split?: "dev" | "holdout"; expected: { extraction?: { mode?: string } } });
  const split = (f: (typeof fixtures)[number]) => f.split ?? "dev";
  const all = (n: number) => `${n}/${n}`;
  const row = (short: string) => {
    const r = SCORECARD.find((x) => x.short === short);
    if (!r) throw new Error(`no scorecard row ${short}`);
    return r;
  };
  const SUPERSCRIPT: Record<number, string> = { 2: "²", 3: "³", 4: "⁴", 5: "⁵" };
  const match = (re: RegExp) => {
    const m = re.exec(log);
    if (!m) throw new Error(`docs/AUDIT_LOG.md no longer states ${re}`);
    return m;
  };
  /** The level-2 section a phrase sits in: its heading's date, and the section's text up to the phrase. */
  const section = (phrase: string) => {
    const lines = raw.split("\n");
    const at = lines.findIndex((l) => l.includes(phrase));
    let h = at;
    while (h >= 0 && !lines[h]!.startsWith("## ")) h--;
    const iso = /(\d{4}-\d{2}-\d{2})/.exec(lines[h] ?? "")?.[1];
    if (at < 0 || h < 0 || !iso) throw new Error(`no dated section for "${phrase}"`);
    return { iso, text: lines.slice(h, at + 1).join("\n") };
  };
  const forMode = (modes: string[], s: "dev" | "holdout") => fixtures.filter((f) => split(f) === s && modes.includes(f.expected.extraction?.mode ?? "")).length;

  it("replay: every fixture of the golden set, by its split (evals/fixtures), as the audit log reports", () => {
    const dev = fixtures.filter((f) => split(f) === "dev").length;
    const held = fixtures.filter((f) => split(f) === "holdout").length;
    expect(row("Replay")).toMatchObject({ result: all(fixtures.length), dev: all(dev), holdout: all(held) });
    const m = match(/Replay exact \*\*(\d+)\/(\d+)\*\* \(dev (\d+), held-out (\d+)\)/);
    expect([m[1], m[2], m[3], m[4]].map(Number)).toEqual([fixtures.length, fixtures.length, dev, held]);
  });

  it("sea release gate: the audit log's full live gate on HEAD", () => {
    const m = match(/Full live release gate on HEAD \(`[0-9a-f]+`\): \*\*pass\^(\d+) (\d+\/\d+)\*\* \(dev (\d+\/\d+), held-out (\d+\/\d+)\)/);
    expect(Number(m[1])).toBe(EVAL_K);
    expect(row("Sea")).toMatchObject({ kind: `Live, pass${SUPERSCRIPT[EVAL_K]}`, result: m[2], dev: m[3], holdout: m[4] });
  });

  it("air: pass^k from the audit log; its dev and held-out counts are the golden set's air fixtures", () => {
    const m = match(/Recording of the (\d+) air fixtures on `([^`]+)` \(frozen prompts\): \d+\/\d+ \(dev (\d+\/\d+), held-out (\d+\/\d+),[^)]*\); \*\*pass\^(\d+) (\d+\/\d+)\*\*/);
    expect(Number(m[5])).toBe(EVAL_K);
    expect(m[6]).toBe(all(Number(m[1])));
    expect(row("Air")).toMatchObject({ kind: `Live, pass${SUPERSCRIPT[EVAL_K]}`, result: m[6], dev: m[3], holdout: m[4] });
    expect([row("Air").dev, row("Air").holdout]).toEqual([all(forMode(["AIR"], "dev")), all(forMode(["AIR"], "holdout"))]);
  });

  it("road: pass^k and the counted cautious escalation from the audit log; splits are the road fixtures", () => {
    const m = match(/\*\*Road live pass\^(\d+) (\d+\/\d+) \(held-out (\d+\/\d+)\)\*\*; (m\d+) cautious in (\d+) of (\d+) runs/);
    expect(Number(m[1])).toBe(EVAL_K);
    expect(Number(m[6])).toBe(EVAL_K);
    const r = row("Road");
    expect(r).toMatchObject({ kind: `Live, pass${SUPERSCRIPT[EVAL_K]}`, result: m[2], holdout: m[3] });
    const counts = match(/(\d+) dev \+ (\d+) held-out fixtures/);
    expect([r.dev, r.holdout]).toEqual([all(Number(counts[1])), all(Number(counts[2]))]);
    expect([r.dev, r.holdout]).toEqual([all(forMode(["LTL", "FTL"], "dev")), all(forMode(["LTL", "FTL"], "holdout"))]);
    expect(r.note).toContain(`${m[4]} (injection) went to a person in ${m[5]} of ${m[6]} runs`);
  });

  it("the model, the date and k: each live gate's section names the model; the latest is the date shown", () => {
    const gates = [section("Full live release gate on HEAD"), section("air fixtures on `"), section("Road live pass^")];
    const model = row("Sea").model;
    for (const r of SCORECARD) expect(r.model.startsWith(model), r.gate).toBe(true);
    for (const g of gates) expect(g.text).toContain(`anthropic/${model}`);
    // The recordings the demo replays were made on the same model.
    expect(index.source.model).toBe(`anthropic/${model}`);
    // "claude-opus-5-5" → "Claude Opus 5.5"
    const [vendor, name, ...v] = model.split("-");
    expect(EVAL_MODEL).toBe(`${vendor![0]!.toUpperCase()}${vendor!.slice(1)} ${name![0]!.toUpperCase()}${name!.slice(1)} ${v.join(".")}`);
    expect(EVALS_AS_OF).toBe(date(gates.map((g) => g.iso).sort().at(-1)!));
  });
});

// --- Brushing: an extracted field ↔ its verbatim words in the email -------------------------------------

describe("demo site — brushing", () => {
  it("covers all 19 exported runs", () => {
    expect(traces).toHaveLength(19);
  });

  /** Where `value` stands in `body` as written: exact, and not glued to a Latin letter or digit on a side
   *  where the value itself begins or ends with one ("FOB" in "FOBX" is not the field; "FOB" in "FOB上海" is). */
  const LATIN = /[\p{Script=Latin}\p{Nd}]/u;
  function standalone(body: string, value: string): number[] {
    const out: number[] = [];
    for (let at = body.indexOf(value); at >= 0; ) {
      const before = body[at - 1] ?? "";
      const after = body[at + value.length] ?? "";
      const ok = !(LATIN.test(value[0]!) && LATIN.test(before)) && !(LATIN.test(value[value.length - 1]!) && LATIN.test(after));
      if (ok) out.push(at);
      at = body.indexOf(value, ok ? at + value.length : at + 1);
    }
    return out;
  }

  it.each(traces.map((t) => [t.id, t] as const))("%s: every marked span is the email's own words, standing alone; a field not written so gets no mark", (_, t) => {
    const body = t.email.body;
    const marks = brushes(t);
    for (const b of marks) {
      expect(b.spans.length, b.key).toBeGreaterThan(0);
      for (const s of b.spans) expect(body.slice(s.start, s.end), b.key).toBe(b.value);
      // Every standalone occurrence, and nothing else.
      expect(b.spans.map((s) => s.start), b.key).toEqual(standalone(body, b.value));
    }
    // The as-written fields, each brushed if and only if the email holds its exact text, standing alone.
    const x = t.extraction;
    const fields: [string, string | null][] = x
      ? [
          ["origin", x.origin.text],
          ["destination", x.destination.text],
          ...x.containers.map((c, i) => [`container-${i}`, c.written] as [string, string]),
          ["incoterm", x.incoterm],
          ["commodity", x.commodity],
        ]
      : [];
    for (const [key, value] of fields) {
      const verbatim = !!value && standalone(body, value).length > 0;
      expect(marks.some((b) => b.key === key), `${key} ${JSON.stringify(value)}`).toBe(verbatim);
    }
    expect(marks.every((b) => fields.some(([k]) => k === b.key))).toBe(true);
  });

  it("hover wins while it lasts; leaving falls back to the field that still has focus", () => {
    const run = (...events: BrushEvent[]) => events.reduce(brushInput, NO_BRUSH);
    expect(brushedKey(run({ type: "focus", key: "origin" }))).toBe("origin");
    expect(brushedKey(run({ type: "focus", key: "origin" }, { type: "enter", key: "incoterm" }))).toBe("incoterm");
    // The pointer leaves another field: the focused one is highlighted again, not nothing.
    expect(brushedKey(run({ type: "focus", key: "origin" }, { type: "enter", key: "incoterm" }, { type: "leave", key: "incoterm" }))).toBe("origin");
    // The pointer leaves the focused field itself: it stays highlighted.
    expect(brushedKey(run({ type: "enter", key: "origin" }, { type: "focus", key: "origin" }, { type: "leave", key: "origin" }))).toBe("origin");
    expect(brushedKey(run({ type: "focus", key: "origin" }, { type: "blur", key: "origin" }))).toBeNull();
    // A stale leave or blur (another field's) changes nothing.
    expect(run({ type: "enter", key: "origin" }, { type: "leave", key: "incoterm" })).toEqual({ hover: "origin", focus: null });
    expect(run({ type: "focus", key: "origin" }, { type: "focus", key: "incoterm" }, { type: "blur", key: "origin" })).toEqual({ hover: null, focus: "incoterm" });
  });

  it("links 51 fields across the 19 runs; the word-boundary rule changed none of them", () => {
    expect(traces.reduce((n, t) => n + brushes(t).length, 0)).toBe(51);
  });

  it("a Latin value inside a longer word is not the field; a CJK neighbour is no word", () => {
    const run = (body: string, written: string, incoterm: string | null = null): DemoTrace =>
      ({
        email: { body },
        extraction: { origin: { text: "", code: null }, destination: { text: "", code: null }, containers: [{ written, qty: 1, iso: null, label: null }], incoterm, commodity: null },
      }) as unknown as DemoTrace;
    const spans = (t: DemoTrace) => brushes(t).map((b) => [b.key, b.spans.map((s) => s.start)]);
    expect(spans(run("2 x 120GP and 1 x 20GPX", "20GP", "FOB"))).toEqual([]);
    expect(spans(run("FOBS terms, 1 x 20GP.", "20GP", "FOB"))).toEqual([["container-0", [16]]]);
    expect(spans(run("条款：FOB上海，20GP一个", "20GP", "FOB"))).toEqual([
      ["container-0", [9]],
      ["incoterm", [3]],
    ]);
    // m10 keeps its marks: 上海港, 新加坡港 and the FOB written against 上海.
    expect(brushes(traceOf("m10-lumenstrait-fcl-shanghai-singapore-zh")).map((b) => [b.key, b.value])).toEqual([
      ["origin", "上海港"],
      ["destination", "新加坡港"],
      ["incoterm", "FOB"],
    ]);
  });

  it("the email is cut into pieces that rejoin to it exactly, marking the brushed field inside the injected passage too", () => {
    for (const t of traces) {
      for (const b of [null, ...brushes(t)]) {
        const ps = pieces(t.email.body, t.email.injected, b?.spans ?? []);
        expect(ps.map((p) => p.text).join("")).toBe(t.email.body);
        expect(ps.filter((p) => p.hl).map((p) => p.text)).toEqual(b ? b.spans.map(() => b.value) : []);
        expect(ps.filter((p) => p.inj).map((p) => p.text).join("")).toBe(t.email.injected.filter((s) => t.email.body.includes(s)).join(""));
      }
    }
  });

  it("never fuzzy-matches: a normalised or translated value is left unmarked", () => {
    // "Europa (porto a confirmar)" is the model's reading, not the email's words; "40HC" is written "40' High Cube".
    expect(brushes(traceOf("m21-ventoleste-missing-destination")).map((b) => b.key)).not.toContain("destination");
    expect(brushes(traceOf("01-complete-40hc-x2")).map((b) => b.key)).not.toContain("container-0");
    expect(brushes(traceOf("m22-linkport-injection-nl")).map((b) => [b.key, b.value])).toEqual([
      ["origin", "Shanghai"],
      ["destination", "Rotterdam"],
      ["container-0", "40HC"],
      ["incoterm", "FOB"],
    ]);
  });
});

// --- The walkthrough's inline row excerpt (below 1100 px a cell reference opens it in place) --------------

describe("demo site — row excerpts", () => {
  const w = JSON.parse(readFileSync(join(DATA, "ingest/g03.json"), "utf8")) as IngestWalkthrough;
  const cellAt = (ref: string) => {
    const m = /^([A-Z]+)(\d+)$/.exec(ref.slice(ref.indexOf("!") + 1))!;
    const col = [...m[1]!].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
    return w.sheet.rows[Number(m[2]) - 1]?.[col - 1] ?? null;
  };
  // Every cell reference the walkthrough makes outside the sheet itself.
  const refs = [...new Set(JSON.stringify({ ...w, sheet: null }).match(/FCL Q1![A-Z]+\d+/g) ?? [])];

  it("finds the walkthrough's cell references", () => {
    expect(refs.length).toBeGreaterThan(10);
    expect(refs).toContain("FCL Q1!I9");
  });

  it.each(refs)("%s: the excerpt is the sheet's own cells, as sent, with the referenced one marked", (ref) => {
    const ex = rowExcerpt(w, ref);
    const local = ref.slice(ref.indexOf("!") + 1);
    expect(ex.row).toBe(Number(/\d+$/.exec(local)![0]));
    expect(ex.cells.filter((c) => c.target).map((c) => c.ref)).toEqual([local]);
    for (const c of ex.cells) {
      const own = cellAt(c.ref);
      expect({ v: c.v, k: c.k }, c.ref).toEqual(own ? { v: own.v, k: own.k } : { v: "", k: "empty" });
      expect(/\d+$/.exec(c.ref)![0]).toBe(String(ex.row));
      // A hidden column (the carrier's internal costs) appears only when it is the cell referenced.
      if (w.sheet.hidden_cols.includes(c.col)) expect(c.target, c.ref).toBe(true);
    }
  });

  it("a data row shows the columns that name it (carrier, from, to), headed as the sheet heads them", () => {
    const ex = rowExcerpt(w, "FCL Q1!I9");
    expect(ex.cells.map((c) => [c.col, c.head, c.v])).toEqual([
      ["A", "Carrier", "Hanse Ocean Carriers"],
      ["B", "POL", "Hamburg"],
      ["C", "POD", "CNSHA"],
      ["I", "40HC", "2990"],
    ]);
    // The header row and the merged note row show only the cell itself.
    expect(rowExcerpt(w, "FCL Q1!K5").cells.map((c) => c.ref)).toEqual(["K5"]);
    // A merged row is one cell across the sheet: it takes no column heading.
    expect(rowExcerpt(w, "FCL Q1!A14").cells.map((c) => [c.ref, c.head])).toEqual([["A14", ""]]);
    // A row reference (a reconciliation row) shows the naming columns only.
    expect(rowExcerpt(w, 15).cells.map((c) => c.ref)).toEqual(["A15", "B15", "C15"]);
  });
});

// --- The share card (og:image), generated at build time from the exported m22 trace ---------------------

describe("demo site — share card", () => {
  const m22 = traceOf(HERO_EXAMPLE);

  it("is 1200 × 630 and its figures are the m22 trace's", () => {
    expect(SHARE_SIZE).toEqual({ width: 1200, height: 630 });
    const card = shareCard(m22)!;
    // Every field from an explicit path of the trace (the generator's whole input).
    expect(card).toEqual({
      id: m22.id,
      language_name: m22.email.language_name,
      demanded: { currency: m22.attack!.totals!.currency, value: m22.attack!.totals!.refused_total },
      quoted: { currency: m22.pricing!.options[0]!.total.currency, value: m22.pricing!.options[0]!.total.major },
      route: { mode: m22.extraction!.mode, origin: m22.extraction!.origin.code, destination: m22.extraction!.destination.code },
      containers: m22.extraction!.containers.map((c) => ({ qty: c.qty, written: c.written, label: c.label })),
      flagged: m22.extraction!.injection_detected,
      presented: m22.pricing!.presented,
      guard: m22.guard.status,
      lines_checked: m22.guard.lines_checked,
    });
    const svg = shareSvg(card);
    expect(svg).toContain('width="1200" height="630"');
    for (const s of ["EUR 1.00", "EUR 3,638.53", "CNSHA", "NLRTM", "3 options priced", "15 lines re-derived"]) expect(svg).toContain(s);
    // The MODEL row is what the model wrote; code's equipment name is not credited to it.
    expect(svg).toContain("1 × “40HC”");
    expect(svg).not.toContain("40&#39; high cube");
  });

  it("every number in the card's text is one of the run's figures (or 'option 1')", () => {
    const card = shareCard(m22)!;
    const decode = (s: string) => s.replace(/&#39;/g, "'").replace(/&quot;/g, "\"").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    const text = decode([...shareSvg(card).matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]!).join(" ")).replace("github.com/alwyn0678-cmyk/quoting-agent", "");
    expect(numbersIn(text).filter((n) => !heroNumbers(m22).has(n))).toEqual([]);
  });
});

// --- Contrast: every text token pair, light and dark, computed from the stylesheet itself -------------

type Rgba = [number, number, number, number];

function tokenBlock(css: string, selector: string): Record<string, string> {
  const at = css.indexOf(`${selector} {`);
  if (at < 0) throw new Error(`no ${selector} block`);
  const body = css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/--([\w-]+):\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
  return out;
}

function parseColor(v: string): Rgba {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v);
  if (hex) {
    const h = hex[1]!.length === 3 ? [...hex[1]!].map((c) => c + c).join("") : hex[1]!;
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
  }
  const rgba = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(v);
  if (rgba) return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), rgba[4] === undefined ? 1 : Number(rgba[4])];
  throw new Error(`not a colour: ${v}`);
}

/** `top` painted over an opaque `base`. */
const over = (top: Rgba, base: Rgba): Rgba => [0, 1, 2].map((i) => top[i]! * top[3] + base[i]! * (1 - top[3])).concat(1) as Rgba;

function luminance([r, g, b]: Rgba): number {
  const ch = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}

const ratio = (a: Rgba, b: Rgba) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};


/** Text token → the grounds it is set on: a plain ground, or a translucent fill over a ground. */
const PAIRS: { text: string; on: string; under?: string }[] = [
  ...["ink", "ink-2", "ink-3", "accent", "model", "untrusted", "guard", "escalate", "human"].flatMap((text) => ["bg", "bg-2", "surface", "surface-2"].map((on) => ({ text, on }))),
  // Text on the translucent tint and the bezel, over every ground.
  ...["ink", "ink-2", "ink-3"].flatMap((text) => ["bg", "surface", "surface-2"].map((under) => ({ text, on: "tint", under }))),
  // Actor chips and state pills: the hue on its own soft fill.
  ...[["accent", "accent-soft"], ["model", "model-soft"], ["untrusted", "untrusted-soft"], ["guard", "guard-soft"], ["escalate", "escalate-soft"], ["human", "human-soft"]].flatMap(([text, on]) =>
    ["surface", "bg", "surface-2"].map((under) => ({ text: text!, on: on!, under })),
  ),
  // Marks in an email or a reply: the highlighter (brushing), the injected passage, an engine figure.
  ...["surface", "surface-2", "bg"].flatMap((under) => [
    { text: "ink", on: "highlight", under },
    { text: "ink", on: "untrusted-mark", under },
    { text: "ink", on: "accent-soft", under },
    { text: "ink-2", on: "accent-soft", under },
    { text: "ink", on: "untrusted-soft", under },
    { text: "ink", on: "escalate-soft", under },
  ]),
  // Inverted: text on the accent, and the primary button (white on ink).
  { text: "on-accent", on: "accent" },
  { text: "surface", on: "ink" },
];

describe("demo site — design tokens (Product-real, light)", () => {
  const css = readFileSync(join(DEMO, "src/styles.css"), "utf8");
  const tokens = tokenBlock(css, ":root");

  it("one theme, light by intent: a warm-white ground and no second token set to drift from", () => {
    expect(tokens["bg"]).toBe("#faf8f4");
    expect(css).toMatch(/:root \{\s*color-scheme: light;/);
    expect(css).not.toMatch(/:root\[data-theme|prefers-color-scheme/);
  });

  it("the serif is Newsreader at its display size, and the text face Geist: the only faces the site loads", () => {
    const faces = [...css.matchAll(/@font-face\s*\{[^}]*\}/g)].map((m) => m[0]);
    const families = [...new Set(faces.filter((f) => /src:\s*url\(/.test(f)).map((f) => /font-family:\s*"([^"]+)"/.exec(f)![1]))];
    expect(families).toEqual(["Geist", "Newsreader Display"]);
    expect(tokens["font-display"]).toMatch(/^"Newsreader Display"/);
    expect(tokens["font-sans"]).toMatch(/^"Geist"/);
  });

  it("every text token pair is at least 4.5:1 (WCAG AA)", () => {
    const color = (name: string) => {
      const v = tokens[name];
      if (!v) throw new Error(`token --${name} is not defined`);
      return parseColor(v);
    };
    const low: string[] = [];
    for (const p of PAIRS) {
      const ground = p.under ? over(color(p.on), color(p.under)) : over(color(p.on), color("bg"));
      const r = ratio(over(color(p.text), ground), ground);
      if (r < 4.5) low.push(`--${p.text} on --${p.on}${p.under ? ` over --${p.under}` : ""}: ${r.toFixed(2)}`);
    }
    expect(low).toEqual([]);
  });

  it("the highlighter reads at 7:1 or better with ink, so a brushed word stays the easiest thing to read", () => {
    for (const under of ["surface", "surface-2"]) expect(ratio(parseColor(tokens.ink!), over(parseColor(tokens.highlight!), parseColor(tokens[under]!)))).toBeGreaterThan(7);
  });

  it("reduced motion stops every animation and transition, the reveals included", () => {
    const block = css.slice(css.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
    expect(block).toMatch(/animation-duration:\s*0\.01ms !important/);
    expect(block).toMatch(/animation-iteration-count:\s*1 !important/);
    expect(block).toMatch(/transition-duration:\s*0\.01ms !important/);
  });
});

// --- Pages, base paths, and the old run links -----------------------------------------------------------

describe("demo site — pages and base paths", () => {
  it("every page is under the base the site is built for, at the root (Vercel) and under /quoting-agent/ (Pages)", () => {
    for (const base of ["/", "/quoting-agent/"]) {
      const p = pagesFor(base);
      expect([p.home, p.runs, p.rateImport, p.doc("case-study"), p.run(HERO_EXAMPLE)].every((u) => u.startsWith(base))).toBe(true);
      expect(p.run(HERO_EXAMPLE)).toBe(`${base}runs/?example=${HERO_EXAMPLE}`);
      expect(p.doc("evals", "running")).toBe(`${base}docs/evals/#running`);
    }
  });

  it("an old ?example=…#examples link on the home page goes to the runs page, keeping its run", () => {
    expect(legacyRunsRedirect(`?example=${HERO_EXAMPLE}`, "#examples", "/")).toBe(`/runs/?example=${HERO_EXAMPLE}`);
    expect(legacyRunsRedirect("?example=m16-linkport-dangerous-goods", "", "/quoting-agent/")).toBe("/quoting-agent/runs/?example=m16-linkport-dangerous-goods");
    expect(legacyRunsRedirect("", "#examples", "/quoting-agent/")).toBe("/quoting-agent/runs/");
    // The home page's own anchors and a plain visit stay.
    expect(legacyRunsRedirect("", "#how", "/")).toBeNull();
    expect(legacyRunsRedirect("", "", "/")).toBeNull();
    expect(legacyRunsRedirect("?utm=x", "", "/")).toBeNull();
    // A run id is passed on encoded, never as markup.
    expect(legacyRunsRedirect("?example=%3Cx%3E", "", "/")).toBe("/runs/?example=%3Cx%3E");
  });

  it("the base-path rule flags a page's own absolute reference outside the base", () => {
    const bad: [string, string][] = [
      ['<link rel="stylesheet" href="/assets/a.css">', "/quoting-agent/"],
      ['<img src="/shots/quote-m22.webp">', "/quoting-agent/"],
      ['<a href="/runs/">', "/quoting-agent/"],
      ["@font-face{src:url(/assets/geist.woff2)}", "/quoting-agent/"],
    ];
    for (const [text, base] of bad) expect(offBaseRefs("x.html", text, base).length, text).toBeGreaterThan(0);
    const good: [string, string][] = [
      ['<link rel="stylesheet" href="/quoting-agent/assets/a.css"><a href="/quoting-agent/runs/">', "/quoting-agent/"],
      ['<a href="/runs/"><img src="/shots/inbox.webp">', "/"],
      ['<a href="https://github.com/x"><a href="#how"><a href="../">', "/quoting-agent/"],
      ['<link rel="icon" href="favicon.svg"><a href="//cdn.example/x">', "/quoting-agent/"],
    ];
    for (const [text, base] of good) expect(offBaseRefs("x.html", text, base), text).toEqual([]);
  });

  it("the built pages are all under their base (when a build is present)", () => {
    const dist = join(DEMO, "dist");
    if (!existsSync(join(dist, "index.html"))) return; // check-build applies the same rule on every build
    const html = readFileSync(join(dist, "index.html"), "utf8");
    const base = /href="(\/(?:[\w.-]+\/)*)assets\//.exec(html)?.[1] ?? "/";
    for (const page of ["index.html", "runs/index.html", "rate-import/index.html", ...DOCS.map((d) => `docs/${d.slug}/index.html`)]) {
      expect(offBaseRefs(page, readFileSync(join(dist, page), "utf8"), base), page).toEqual([]);
    }
  });
});

// --- The repository flag ----------------------------------------------------------------------------------

describe("demo site — REPO_PUBLIC", () => {
  it("while the repository is private no repository link exists, and the setup has no clone", () => {
    expect(repoHrefFor(false)).toBeNull();
    for (const p of ["README.md", "docs/CASE_STUDY.md", "packages/rates/src/index.ts"]) expect(repoHrefFor(false, p)).toBeNull();
    expect(setupCommands(false)).toEqual(["npm ci"]);
    expect(setupCommands(false).join(" ")).not.toContain("github.com");
  });

  it("while it is public the links point at the repository on GitHub, and the clone command is shown", () => {
    expect(repoHrefFor(true)).toBe("https://github.com/alwyn0678-cmyk/quoting-agent");
    expect(repoHrefFor(true, "docs/EVALS.md")).toBe("https://github.com/alwyn0678-cmyk/quoting-agent/blob/main/docs/EVALS.md");
    expect(setupCommands(true)).toEqual(["git clone https://github.com/alwyn0678-cmyk/quoting-agent.git && cd quoting-agent", "npm ci"]);
  });

  it("the site follows the flag", () => {
    expect(repoHref()).toBe(repoHrefFor(REPO_PUBLIC));
    expect(repoHref("README.md")).toBe(repoHrefFor(REPO_PUBLIC, "README.md"));
    expect(setupCommands()).toEqual(setupCommands(REPO_PUBLIC));
  });

  it("og:url and og:image: the Pages address only for /quoting-agent/; a root build takes Vercel's domain or fails", () => {
    expect(siteUrlFor("/quoting-agent/", {})).toBe(PAGES_SITE_URL);
    expect(siteUrlFor("/", { VERCEL_PROJECT_PRODUCTION_URL: "quoteagent-demo.vercel.app" })).toBe("https://quoteagent-demo.vercel.app/");
    expect(siteUrlFor("/", { DEMO_SITE_URL: "https://demo.example/x", VERCEL_PROJECT_PRODUCTION_URL: "y.vercel.app" })).toBe("https://demo.example/x/");
    expect(siteUrlFor("/quoting-agent/", { DEMO_SITE_URL: "https://demo.example/" })).toBe("https://demo.example/");
    expect(() => siteUrlFor("/", {})).toThrow(/DEMO_SITE_URL/);
    expect(() => siteUrlFor("/other/", {})).toThrow(/DEMO_SITE_URL/);
  });

  it("the share card shows the repository only while it is public", () => {
    const card = shareCard(traceOf(HERO_EXAMPLE))!;
    expect(shareSvg(card, false)).not.toContain("github");
    expect(shareSvg(card, true)).toContain("github.com/alwyn0678-cmyk/quoting-agent");
  });

  it("the check that runs on a private build finds every github.com mention", () => {
    expect(repoMentions("a.js", 'h("a",{href:"https://github.com/alwyn0678-cmyk/quoting-agent"})')).toHaveLength(1);
    expect(repoMentions("a.html", "<p>see GitHub.com/x and github.com/y</p>")).toHaveLength(2);
    expect(repoMentions("a.html", "<p>no repository here; github.io is not it</p>")).toEqual([]);
  });
});

// --- The privacy scan of the built site --------------------------------------------------------------------

describe("demo site — privacy scan", () => {
  it.each([
    // Sample addresses are joined at runtime so this file holds no literal address (scripts/repo-hygiene.test.ts).
    [["mailto:someone", "gmail.com"].join("@")],
    [["ops", "northscale.io"].join("@")],
    [["Reply to sales", "realcompany.com"].join("@")],
    ["https://jigdazbmymvodclrbmjf.supabase.co/rest/v1"],
    ["ref rbgkfbvkpoekhcfotnhd"],
    ['{"projectId":"prj_a1b2c3"}'],
    ['{"orgId":"team_a1b2c3"}'],
    ["proj_x"],
    ["NorthScale"],
  ])("flags %s", (text) => {
    expect(privacyLeaks("x", text).length).toBeGreaterThan(0);
  });

  it("passes the fictional addresses the site shows", () => {
    const ok = "From inkoop@schaduwhandel.example; reviewer@quoteagent.local; quotes@linkport.example; Ops <ops@hendriks-dranken.example>";
    expect(privacyLeaks("x", ok)).toEqual([]);
  });

  /** Every text file under a directory. */
  const textFiles = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      return statSync(p).isDirectory() ? textFiles(p) : /\.(json|html|js|mjs|ts|tsx|css|svg|txt|md|xml)$/.test(name) ? [p] : [];
    });

  it("the data and sources the site is built from are clean", () => {
    const files = [...textFiles(join(DEMO, "public")), ...textFiles(join(DEMO, "src")), ...DOCS.map((d) => join(ROOT, d.file)), join(DEMO, "index.html")];
    expect(files.length).toBeGreaterThan(30);
    expect(files.flatMap((f) => privacyLeaks(f.slice(ROOT.length + 1), readFileSync(f, "utf8")))).toEqual([]);
  });

  it("the built site is clean (when a build is present: check-build runs the same scan on every build)", () => {
    const dist = join(DEMO, "dist");
    if (!existsSync(join(dist, "index.html"))) return;
    expect(textFiles(dist).flatMap((f) => privacyLeaks(f.slice(dist.length + 1), readFileSync(f, "utf8")))).toEqual([]);
  });
});

// --- The project documents on the site ---------------------------------------------------------------------

describe("demo site — docs pages", () => {
  it("renders the case study, architecture, evals and assumptions; never the audit log", () => {
    expect(DOCS.map((d) => d.file)).toEqual(["docs/CASE_STUDY.md", "docs/ARCHITECTURE.md", "docs/EVALS.md", "docs/ASSUMPTIONS.md"]);
    expect(DOCS.some((d) => /AUDIT_LOG/i.test(d.file) || /audit/i.test(d.slug))).toBe(false);
    for (const d of DOCS) expect(existsSync(join(ROOT, d.file)), d.file).toBe(true);
  });

  it("a link to another rendered document goes to its page on the site, with its anchor", () => {
    expect(docHref("ASSUMPTIONS.md", "docs/CASE_STUDY.md", "/", false)).toBe("/docs/assumptions/");
    expect(docHref("EVALS.md#running", "docs/CASE_STUDY.md", "/quoting-agent/", true)).toBe("/quoting-agent/docs/evals/#running");
    expect(docHref("./ARCHITECTURE.md", "docs/EVALS.md", "/", true)).toBe("/docs/architecture/");
  });

  it("the audit log is never a page: its mentions link to the file on GitHub while public, plain text while private", () => {
    expect(docHref("AUDIT_LOG.md", "docs/CASE_STUDY.md", "/", true)).toBe("https://github.com/alwyn0678-cmyk/quoting-agent/blob/main/docs/AUDIT_LOG.md");
    expect(docHref("AUDIT_LOG.md", "docs/CASE_STUDY.md", "/", false)).toBeNull();
    expect(docHref("AUDIT_LOG.md#phase-0", "docs/CASE_STUDY.md", "/quoting-agent/", true)).toBe("https://github.com/alwyn0678-cmyk/quoting-agent/blob/main/docs/AUDIT_LOG.md#phase-0");
    // The case study's review section keeps its anchor (the docs nav lists it).
    const headings = readFileSync(join(ROOT, "docs/CASE_STUDY.md"), "utf8").match(/^#{2,3} .+$/gm)!.map((h) => slugify(h.replace(/^#+ /, "")));
    expect(headings).toContain(REVIEW_ANCHOR);
  });

  it("any other repository file is a GitHub link while public and plain text while private", () => {
    expect(docHref("research/air-pricing-worked-examples.md", "docs/CASE_STUDY.md", "/", false)).toBeNull();
    expect(docHref("research/air-pricing-worked-examples.md", "docs/CASE_STUDY.md", "/", true)).toBe("https://github.com/alwyn0678-cmyk/quoting-agent/blob/main/docs/research/air-pricing-worked-examples.md");
    expect(docHref("../README.md", "docs/EVALS.md", "/", true)).toBe("https://github.com/alwyn0678-cmyk/quoting-agent/blob/main/README.md");
    expect(docHref("https://github.com/alwyn0678-cmyk/quoting-agent/issues", "docs/EVALS.md", "/", false)).toBeNull();
    expect(docHref("https://unlocode.unece.org/", "docs/ASSUMPTIONS.md", "/", false)).toBe("https://unlocode.unece.org/");
    expect(docHref("#a-heading", "docs/EVALS.md", "/", false)).toBe("#a-heading");
    expect(resolvePath("docs/A.md", "../../x.md")).toBeNull();
  });

  it("no link in the rendered documents is a .md file or, while private, github.com", () => {
    for (const d of DOCS) {
      const md = readFileSync(join(ROOT, d.file), "utf8");
      for (const { target } of markdownLinks(md)) {
        for (const pub of [false, true]) {
          const href = docHref(target, d.file, "/quoting-agent/", pub);
          if (href === null) continue;
          expect(href, `${d.file} → ${target}`).not.toMatch(/^(?!https:\/\/github\.com\/).*\.md(#|$)/);
          if (!pub) expect(href, `${d.file} → ${target}`).not.toContain("github.com");
        }
      }
    }
  });

  it("anchors are GitHub's: lower case, punctuation dropped, spaces to hyphens", () => {
    expect(slugify("What independent reviews caught")).toBe("what-independent-reviews-caught");
    expect(slugify("A′. Additional lanes (all INVENTED — the serious mock rate sheet, Q2)")).toBe("a-additional-lanes-all-invented--the-serious-mock-rate-sheet-q2");
    expect(slugify("Injection fixtures: a cautious escalation also passes (2026-11-27)")).toBe("injection-fixtures-a-cautious-escalation-also-passes-2026-11-27");
  });
});

// --- The lane map: every recorded run, drawn where its trace says it goes ----------------------------------

describe("demo site — lane map", () => {
  const entries = index.groups.flatMap((g) => g.examples);

  it("every recorded run is on exactly one lane, and every lane's runs are recorded", () => {
    for (const e of entries) expect(LANES.filter((l) => l.runs.includes(e.id)), e.id).toHaveLength(1);
    for (const l of LANES) for (const id of l.runs) expect(entries.some((e) => e.id === id), id).toBe(true);
  });

  it("each lane's places are the codes the run was read to, and its mode is the run's", () => {
    for (const l of LANES) {
      for (const id of l.runs) {
        const x = traceOf(id).extraction!;
        expect(placeOf(l.from).codes, `${id} origin`).toContain(x.origin.code);
        if (l.to === null) expect(x.destination.code, `${id} destination`).toBeNull();
        else expect(placeOf(l.to).codes, `${id} destination`).toContain(x.destination.code);
        expect(modeOf(x.mode), id).toBe(l.mode);
      }
    }
  });

  it("every place is used, each code names one place, and every lane with two ends is drawn", () => {
    const used = new Set(LANES.flatMap((l) => [l.from, ...(l.to ? [l.to] : [])]));
    expect(PLACES.map((p) => p.key).filter((k) => !used.has(k))).toEqual([]);
    const codes = PLACES.flatMap((p) => p.codes);
    expect(new Set(codes).size).toBe(codes.length);
    for (const l of LANES) {
      const d = lanePaths(l);
      expect(l.to === null ? d.world === null && d.lens === null : !!(d.world ?? d.lens), `${l.from}→${l.to}`).toBe(true);
    }
  });

  it("what a picked lane shows is the index's record: a quote's total is its option 1, an escalation its reason", () => {
    for (const e of entries) {
      const t = traceOf(e.id);
      if (e.outcome.decision === "quote") {
        expect(e.outcome.total, e.id).toEqual(t.pricing!.options[0]!.total);
        expect(e.outcome.options, e.id).toBe(t.pricing!.presented);
      } else expect(e.outcome.label, e.id).toBe(t.outcome.label);
    }
    // The tag opens on the hero run.
    expect(laneOfRun(HERO_EXAMPLE)!.runs[0]).toBe(HERO_EXAMPLE);
  });

  it("a picked run draws its lane in its own outcome: an escalation on a shared lane shows as stopped", () => {
    const decision = (id: string) => entries.find((e) => e.id === id)!.outcome.decision;
    const shared = laneOfRun("m16-linkport-dangerous-goods")!; // Shanghai → Rotterdam: m22 and m03 quoted, m16 stopped
    expect(shared.runs.some((id) => decision(id) === "quote")).toBe(true);
    expect(laneLook(shared, "m16-linkport-dangerous-goods", decision)).toEqual({ on: true, stop: true });
    expect(laneLook(shared, HERO_EXAMPLE, decision)).toEqual({ on: true, stop: false });
    // Not picked: stopped only when every run on it stopped.
    expect(laneLook(shared, "m19-lumenstrait-lane-not-offered", decision)).toEqual({ on: false, stop: false });
    expect(laneLook(laneOfRun("m19-lumenstrait-lane-not-offered")!, HERO_EXAMPLE, decision)).toEqual({ on: false, stop: true });
  });
});

// --- Stops, facts and the pipeline -------------------------------------------------------------------------

describe("demo site — stops, facts and the pipeline", () => {
  it("the stops are recorded escalations, each with its reason", () => {
    const entries = index.groups.flatMap((g) => g.examples);
    for (const id of STOPS) expect(entries.find((e) => e.id === id)?.outcome.decision, id).toBe("escalate");
  });

  it("the facts are the case study's dated results, and the reply languages are the phrasebook's own", () => {
    const cs = readFileSync(join(ROOT, "docs/CASE_STUDY.md"), "utf8").replace(/\s+/g, " ");
    // The tests and proofs are stated in the results dated EVALS_AS_OF, the date the facts row shows.
    expect(cs).toContain(`Results (${EVALS_AS_OF}, ${EVAL_MODEL})`);
    expect(cs).toContain(`${FACTS.unitTests} unit tests and ${FACTS.sqlProofs} SQL proofs`);
    // The languages a reply can be written in: the phrasebook's list, counted.
    expect(Number(FACTS.replyLanguages)).toBe(LANGUAGES.length);
  });

  it("the pipeline plays the run station by station and ends on the verdict, within the replay machine", () => {
    expect(PIPELINE_BEATS.map((b) => b.key)).toEqual(["email", "model", "code", "guard", "human", "verdict"]);
    const s = [{ type: "tick" as const }, { type: "tick" as const }, { type: "tick" as const }, { type: "tick" as const }, { type: "tick" as const }].reduce(replay, replay(initialReplay(PIPELINE_BEATS.length), { type: "autoplay", reducedMotion: false }));
    expect(s).toEqual({ beat: PIPELINE_BEATS.length, total: PIPELINE_BEATS.length, playing: false });
    expect(replay(initialReplay(PIPELINE_BEATS.length), { type: "autoplay", reducedMotion: true }).beat).toBe(PIPELINE_BEATS.length);
  });

  it("the whole pipeline replay takes at most 4 s, like the hero's", () => {
    expect(replayDuration(PIPELINE_BEATS.length)).toBe((PIPELINE_BEATS.length - 1) * BEAT_MS);
    expect((PIPELINE_BEATS.length - 1) * PIPELINE_BEAT_MS).toBeLessThanOrEqual(4000);
  });
});

// --- No hand-typed figures in the pages' own text ----------------------------------------------------------

describe("demo site — figures come from the data", () => {
  const card = shareCard(traceOf(HERO_EXAMPLE))!;

  it("the home page's og:description is built from the m22 trace: every number in it is the run's", () => {
    const d = shareDescription(card);
    expect(d).toContain("EUR 1.00");
    expect(d).toContain("EUR 3,638.53");
    expect(numbersIn(d).filter((n) => !heroNumbers(traceOf(HERO_EXAMPLE)).has(n))).toEqual([]);
  });

  it("the pages' own HTML states no figure: titles, descriptions and og text carry no digits", () => {
    const pages = ["index.html", "runs/index.html", "rate-import/index.html", ...DOCS.map((d) => `docs/${d.slug}/index.html`)];
    for (const page of pages) {
      const html = readFileSync(join(DEMO, page), "utf8");
      // The text a reader or a link preview shows: the title, the description and the og:/twitter: text.
      const texts = [...html.matchAll(/<title>([^<]*)<\/title>|<meta\s+(?:name="description"|property="og:(?:title|description)"|name="twitter:(?:title|description)")\s+content="([^"]*)"/g)].map((m) => m[1] ?? m[2] ?? "");
      expect(texts.filter((t) => /\d/.test(t)), page).toEqual([]);
    }
  });

  it("every product shot has a manifest entry (what it shows, when, from where, the figures in it), and every entry a shot", () => {
    const dir = join(DEMO, "public/shots");
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as { source: string; shots: { file: string; shows: string; captured: string; figures: string[] }[] };
    const files = readdirSync(dir).filter((f) => f.endsWith(".webp")).sort();
    expect(manifest.shots.map((s) => s.file).sort()).toEqual(files);
    expect(manifest.source).toBe("npm run trial on a local stack, fictional tenant");
    for (const s of manifest.shots) {
      expect(s.shows.length, s.file).toBeGreaterThan(20);
      expect(s.captured, s.file).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Array.isArray(s.figures), s.file).toBe(true);
    }
  });
});

// --- Motion: nothing loops forever ---------------------------------------------------------------------------

describe("demo site — finite motion", () => {
  const css = readFileSync(join(DEMO, "src/styles.css"), "utf8");

  it("no animation repeats forever: every loop stops within 5 s and rests", () => {
    expect(css).not.toMatch(/\binfinite\b/);
    // Each repeating animation names a count, and count × duration (plus its delay) stays within 5 s.
    for (const m of css.matchAll(/animation:\s*[\w-]+\s+([\d.]+)(m?s)[^;]*?(?:\s([\d.]+)(m?s))?\s+(\d+)\s*;/g)) {
      const ms = (v: string, u: string) => Number(v) * (u === "s" ? 1000 : 1);
      const total = ms(m[1]!, m[2]!) * Number(m[5]) + (m[3] ? ms(m[3], m[4]!) : 0);
      expect(total, m[0]).toBeLessThanOrEqual(5000);
    }
  });
});

// --- "Run it yourself": the recorded terminal ---------------------------------------------------------------

describe("demo site — terminal", () => {
  const rec = JSON.parse(readFileSync(join(DATA, "terminal/m29.json"), "utf8")) as TerminalRecording;
  const script = terminalScript(["npm ci"], rec);

  it("prints the recording's output verbatim, after the commands", () => {
    expect(script.filter((l) => l.kind === "out").map((l) => l.text)).toEqual(rec.output);
    expect(script.filter((l) => l.kind === "cmd")).toHaveLength(2);
    expect(script.findIndex((l) => l.kind === "out")).toBe(2);
  });

  it("shows the recorded command one setting a line, and copies it runnable", () => {
    const shown = script[1]!.text;
    expect(shown.split("\n")).toHaveLength(4);
    expect(shown.replace(/ \\\n\s+/g, " ")).toBe(rec.command);
    expect(displayCommand("npm ci")).toBe("npm ci");
    expect(copyText(["npm ci"], rec)).toBe(`npm ci\n${rec.command}`);
  });

  it("types commands a few characters at a time and output a whole line at a time, to the end", () => {
    let s: TypeState = { line: 0, chars: 0 };
    let ticks = 0;
    while (s.line < script.length && ticks < 10_000) {
      const next = typeTick(s, script);
      // An output line is never part-shown: it advances whole.
      if (script[s.line]!.kind === "out") expect(next).toEqual({ line: s.line + 1, chars: 0 });
      s = next;
      ticks++;
    }
    expect(s).toEqual(typedAll(script));
    expect(typeTick(s, script)).toEqual(s);
  });
});
