import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { DemoIndex, DemoTrace, IngestWalkthrough } from "../apps/demo/src/data/types.js";
import { rowExcerpt } from "../apps/demo/src/excerpt.js";
import { remoteLoads } from "../apps/demo/scripts/build-checks.mjs";
import { BEAT_MS, autoplayReady, initialReplay, replay, replayDuration, type ReplayState } from "../apps/demo/src/replay.js";
import { HERO_BEATS, heroFacts } from "../apps/demo/src/beats.js";
import { EVALS_AS_OF, EVAL_K, EVAL_MODEL, HERO_EXAMPLE, SCORECARD, initialSelection } from "../apps/demo/src/site.js";
import { SHARE_SIZE, shareCard, shareSvg } from "../apps/demo/src/share.js";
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
  ...["ink", "ink-2", "ink-3", "accent", "model", "untrusted", "escalate"].flatMap((text) => ["bg", "surface", "surface-2"].map((on) => ({ text, on }))),
  // Actor chips and state pills: the hue on its own soft fill.
  ...[["accent", "accent-soft"], ["model", "model-soft"], ["untrusted", "untrusted-soft"], ["escalate", "escalate-soft"], ["human", "human-soft"]].flatMap(([text, on]) =>
    ["surface", "bg", "surface-2"].map((under) => ({ text: text!, on: on!, under })),
  ),
  // Marks in an email or a reply: the highlighter (brushing), the injected passage, an engine figure.
  ...["surface", "surface-2"].flatMap((under) => [
    { text: "ink", on: "highlight", under },
    { text: "ink", on: "untrusted-mark", under },
    { text: "ink", on: "accent-soft", under },
    { text: "ink-2", on: "accent-soft", under },
    { text: "ink", on: "untrusted-soft", under },
    { text: "ink", on: "escalate-soft", under },
    { text: "ink-2", on: "tint", under },
    { text: "ink-3", on: "tint", under },
  ]),
  { text: "ink-2", on: "tint", under: "bg" },
  // Inverted: the primary button and the solid tags.
  { text: "bg", on: "ink" },
  { text: "bg", on: "accent" },
];

describe("demo site — design tokens", () => {
  const css = readFileSync(join(DEMO, "src/styles.css"), "utf8");
  const light = tokenBlock(css, ":root");
  const dark = tokenBlock(css, ':root[data-theme="dark"]');

  it("the system dark theme and the chosen dark theme are the same tokens", () => {
    expect(tokenBlock(css, ':root:not([data-theme="light"])')).toEqual(dark);
  });

  it.each([
    ["light", light],
    ["dark", { ...light, ...dark }],
  ] as const)("every text token pair is at least 4.5:1 in %s (WCAG AA)", (_, t) => {
    const color = (name: string) => {
      const v = t[name];
      if (!v) throw new Error(`token --${name} is not defined`);
      return parseColor(v);
    };
    const low: string[] = [];
    for (const p of PAIRS) {
      const ground = p.under ? over(color(p.on), color(p.under)) : over(color(p.on), [255, 255, 255, 1]);
      const r = ratio(over(color(p.text), ground), ground);
      if (r < 4.5) low.push(`--${p.text} on --${p.on}${p.under ? ` over --${p.under}` : ""}: ${r.toFixed(2)}`);
    }
    expect(low).toEqual([]);
  });

  it("the highlighter is the research's #fff0b3 in light, and ink on it reads at 15:1 or better", () => {
    expect(light.highlight).toBe("#fff0b3");
    expect(ratio(parseColor(light.ink!), parseColor(light.highlight!))).toBeGreaterThan(15);
  });
});
