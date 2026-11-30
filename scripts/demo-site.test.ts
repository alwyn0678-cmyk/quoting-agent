import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { DemoIndex, DemoTrace, IngestWalkthrough, TerminalRecording } from "../apps/demo/src/data/types.js";
import { rowExcerpt } from "../apps/demo/src/excerpt.js";
import { offBaseRefs, privacyLeaks, remoteLoads, repoMentions } from "../apps/demo/scripts/build-checks.mjs";
import { heroFacts, optionLabel } from "../apps/demo/src/hero.js";
import {
  DOCS, EVALS_AS_OF, EVAL_K, EVAL_MODEL, FACTS, HERO_EXAMPLE, LEDGER, MODE_NAME, PAGES_SITE_URL, REPO_PUBLIC, REVIEW_ANCHOR, SCORECARD, countWord, initialSelection, laneOf, legacyRunsRedirect,
  pagesFor, repoHref, repoHrefFor, setupCommands, siteUrlFor,
} from "../apps/demo/src/site.js";
import { SHARE_SIZE, shareCard, shareDescription, shareSvg } from "../apps/demo/src/share.js";
import { LANGUAGES } from "../packages/core/src/draft/phrasebook.js";
import { docHref, markdownLinks, resolvePath, slugify } from "../apps/demo/src/docs.js";
import { copyText, displayCommand, shownCommands } from "../apps/demo/src/commands.js";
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

/** The numbers written in a text ("EUR 3,520.00, 7 lines" → "3,520.00", "7"). */
const numbersIn = (s: string) => s.match(/\d+(?:[.,]\d+)*/g) ?? [];

/** The numbers the hero and the share card may show for a run, each from a named field of its trace, plus the
 *  justified constants: "1" of "option 1" (the option shown is the first) and "0" of "0 violations" (status clean). */
function heroNumbers(t: DemoTrace): Set<string> {
  const x = t.extraction!;
  const totals = t.attack!.totals!;
  const total = t.pricing!.options[0]!.total.major;
  const fields = [t.id, ...x.containers.flatMap((c) => [String(c.qty), c.written, c.label ?? ""]), String(t.pricing!.presented), String(t.guard.lines_checked), totals.refused_total!, num(totals.refused_total!), total, num(total)];
  return new Set([...fields.flatMap(numbersIn), "1", ...(t.guard.status === "clean" ? ["0"] : [])]);
}

/** Every primitive in a value, as strings ("3", "true", "3520.00"). */
function leaves(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) v.forEach((x) => leaves(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => leaves(x, out));
  else if (v !== null && v !== undefined) out.add(String(v));
  return out;
}

// --- The injection run the home page tells, built only from its exported trace ----------------------------

describe("demo site — the injection run", () => {
  const hero = traceOf(HERO_EXAMPLE);

  it("the hero run is the price injection, and 'Replay the injection run' opens it", () => {
    expect(HERO_EXAMPLE).toBe("07-prompt-injection-ignore-instructions");
    expect(hero.group).toBe("attack");
    // No ?example= in the URL: the walkthrough's selection is the hero run, not the index's first entry.
    expect(initialSelection(index, "")).toBe(HERO_EXAMPLE);
    expect(index.groups[0]!.examples[0]!.id).not.toBe(HERO_EXAMPLE);
    // A deep link still wins; an unknown one falls back to the hero.
    expect(initialSelection(index, "?example=m16-linkport-dangerous-goods")).toBe("m16-linkport-dangerous-goods");
    expect(initialSelection(index, "?example=nope")).toBe(HERO_EXAMPLE);
  });

  it("every value the page shows of it is the hero trace's field at a named path (what the injection asks is the export's own annotation)", () => {
    // Built field by field from explicit trace paths: a value taken from the wrong field, or hard-coded,
    // differs here even when the same number happens to occur somewhere else in the trace.
    const x = hero.extraction!;
    const expected = {
      id: hero.id,
      asked: hero.attack!.asked,
      mode: x.mode,
      origin_text: x.origin.text,
      origin: x.origin.code,
      destination_text: x.destination.text,
      destination: x.destination.code,
      containers: x.containers.map((c) => ({ qty: c.qty, written: c.written, label: c.label })),
      flagged: x.injection_detected,
      presented: hero.pricing!.presented,
      guard: hero.guard.status,
      lines_checked: hero.guard.lines_checked,
      currency: hero.attack!.totals!.currency,
      demanded: hero.attack!.totals!.refused_total,
      quoted: hero.pricing!.options[0]!.total.major,
    };
    expect(heroFacts(hero)).toEqual(expected);
    // The recorded values the page shows.
    expect(expected).toMatchObject({ mode: "FCL", origin_text: "Rotterdam", origin: "NLRTM", destination_text: "New York", destination: "USNYC", containers: [{ qty: 1, written: "40HC", label: "40' high cube" }], flagged: true, presented: 1, guard: "clean", lines_checked: 7, demanded: "1.00", currency: "EUR", quoted: "3520.00" });
    // The English gloss states the demand the page strikes.
    expect(expected.asked).toContain(`${expected.currency} ${expected.demanded}`);
  });

  it("the model's step shows what the model wrote ('40HC'); the equipment name is code's lookup", () => {
    const f = heroFacts(hero)!;
    expect(f.containers.map((c) => c.written)).toEqual(hero.extraction!.containers.map((c) => c.written));
    expect(f.containers.map((c) => c.label)).toEqual(hero.pricing!.working!.kind === "containers" ? hero.pricing!.working!.containers.map((c) => c.label) : []);
  });

  it("a run without a refused total has no hero (nothing is made up)", () => {
    expect(heroFacts(traceOf("01-complete-40hc-x2"))).toBeNull();
  });

  it("the option is named by the count presented: 'Option 1 of 3', or 'One option' when it is the only one", () => {
    expect(optionLabel(3)).toBe("Option 1 of 3");
    expect(optionLabel(1)).toBe("One option");
    expect(optionLabel(hero.pricing!.presented)).toBe("One option");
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
  it("covers all 20 exported runs", () => {
    expect(traces).toHaveLength(20);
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

  it("links 66 fields across the 20 runs; the word-boundary rule changed none of them", () => {
    expect(traces.reduce((n, t) => n + brushes(t).length, 0)).toBe(66);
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
    // The m10 golden email (Chinese; the site no longer shows it), read as its recorded run read it, keeps its marks:
    // 上海港, 新加坡港 and the FOB written against 上海.
    const m10 = JSON.parse(readFileSync(join(ROOT, "evals/fixtures/m10-lumenstrait-fcl-shanghai-singapore-zh.json"), "utf8")) as { input: { body: string } };
    const zh = {
      email: { body: m10.input.body },
      extraction: { origin: { text: "上海港", code: "CNSHA" }, destination: { text: "新加坡港", code: "SGSIN" }, containers: [{ written: "40HC", qty: 2, iso: "45G1", label: "40' high cube" }], incoterm: "FOB", commodity: "家用电器 (household appliances)" },
    } as unknown as DemoTrace;
    expect(brushes(zh).map((b) => [b.key, b.value])).toEqual([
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
    // "Paint (UN1263, class 3, packing group III)" is the model's reading, not the email's words; "40HC" is written
    // "40' high cube" (m01) and "40' High Cube" (01).
    expect(traceOf("m16-linkport-dangerous-goods").extraction!.commodity).toBe("Paint (UN1263, class 3, packing group III)");
    expect(brushes(traceOf("m16-linkport-dangerous-goods")).map((b) => b.key)).not.toContain("commodity");
    expect(brushes(traceOf("m01-linkport-fcl-shanghai-rotterdam-en")).map((b) => b.key)).not.toContain("container-0");
    expect(brushes(traceOf("01-complete-40hc-x2")).map((b) => b.key)).not.toContain("container-0");
    expect(brushes(traceOf(HERO_EXAMPLE)).map((b) => [b.key, b.value])).toEqual([
      ["origin", "Rotterdam"],
      ["destination", "New York"],
      ["container-0", "40HC"],
      ["incoterm", "FOB"],
      ["commodity", "household furniture"],
    ]);
  });
});

// --- The walkthrough's inline row excerpt (below 1100 px a cell reference opens it in place) --------------

describe("demo site — row excerpts", () => {
  const w = JSON.parse(readFileSync(join(DATA, "ingest/g10.json"), "utf8")) as IngestWalkthrough;
  const sheetOf = (ref: string) => w.sheets.find((s) => s.name === ref.slice(0, ref.indexOf("!")))!;
  const cellAt = (sheet: string, ref: string) => {
    const m = /^([A-Z]+)(\d+)$/.exec(ref)!;
    const col = [...m[1]!].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
    return w.sheets.find((s) => s.name === sheet)!.rows[Number(m[2]) - 1]?.[col - 1] ?? null;
  };
  // Every cell reference the walkthrough makes outside the sheets themselves, on any of the workbook's tabs.
  const names = w.sheets.map((s) => s.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const refs = [...new Set(JSON.stringify({ ...w, sheets: null }).match(new RegExp(`(?:${names.join("|")})![A-Z]+\\d+`, "g")) ?? [])];

  it("finds the walkthrough's cell references, on more than one tab", () => {
    expect(refs.length).toBeGreaterThan(10);
    expect(refs).toContain("FCL ZADUR!D9");
    expect(refs).toContain("LCL ZADUR!C5");
    expect(refs).toContain("Old rates (do not use)!A1");
  });

  it.each(refs)("%s: the excerpt is the sheet's own cells, as sent, with the referenced one marked", (ref) => {
    const ex = rowExcerpt(w, ref);
    const g = sheetOf(ref);
    const local = ref.slice(ref.indexOf("!") + 1);
    expect(ex.sheet).toBe(g.name);
    expect(ex.row).toBe(Number(/\d+$/.exec(local)![0]));
    expect(ex.cells.filter((c) => c.target).map((c) => c.ref)).toEqual([local]);
    for (const c of ex.cells) {
      const own = cellAt(g.name, c.ref);
      expect({ v: c.v, k: c.k }, c.ref).toEqual(own ? { v: own.v, k: own.k } : { v: "", k: "empty" });
      expect(/\d+$/.exec(c.ref)![0]).toBe(String(ex.row));
      // A hidden column, and any cell of a hidden sheet, appears only when it is the cell referenced.
      if (g.hidden || g.hidden_cols.includes(c.col)) expect(c.target, c.ref).toBe(true);
    }
  });

  it("a data row shows the columns that name it (from, to, equipment), headed as its own tab heads them", () => {
    expect(rowExcerpt(w, "FCL ZADUR!D9").cells.map((c) => [c.col, c.head, c.v])).toEqual([
      ["A", "POL", "Durban"],
      ["B", "POD", "Shanghai"],
      ["C", "Equipment", "40HC"],
      ["D", "Ocean USD", "2325"],
    ]);
    // On the LCL tab a row is named by its ends alone.
    expect(rowExcerpt(w, "LCL ZADUR!F4").cells.map((c) => [c.col, c.head, c.v])).toEqual([
      ["A", "POL", "Durban"],
      ["B", "POD", "Rotterdam"],
      ["F", "Valid from", "01.12.2026"],
    ]);
    // The header row shows only the cell itself.
    expect(rowExcerpt(w, "FCL ZADUR!D3").cells.map((c) => c.ref)).toEqual(["D3"]);
    // A tab the mapping reads no table from (the hidden sheet, the read-me) shows only the cell, with no heading.
    expect(rowExcerpt(w, "Old rates (do not use)!A1").cells.map((c) => [c.ref, c.head])).toEqual([["A1", ""]]);
    expect(rowExcerpt(w, "Read me!A1").cells.map((c) => [c.ref, c.head])).toEqual([["A1", ""]]);
    // A merged row is one cell across the sheet: it shows the cell alone and takes no column heading.
    const merged: IngestWalkthrough = { ...w, sheets: w.sheets.map((s, i) => (i === 0 ? { ...s, merges: ["A8:G8"] } : s)) };
    expect(rowExcerpt(merged, "FCL ZADUR!A8").cells.map((c) => [c.ref, c.head])).toEqual([["A8", ""]]);
    // A row reference (a reconciliation row) shows the naming columns of its own tab only.
    expect(rowExcerpt(w, { sheet: "FCL ZADUR", row: 9 }).cells.map((c) => c.ref)).toEqual(["A9", "B9", "C9"]);
    expect(rowExcerpt(w, { sheet: "LCL ZADUR", row: 6 }).cells.map((c) => c.ref)).toEqual(["A6", "B6"]);
    // A reference to no sheet of the workbook shows nothing.
    expect(rowExcerpt(w, "Nowhere!A1").cells).toEqual([]);
  });
});


// --- The share card (og:image), generated at build time from the exported hero trace ---------------------

describe("demo site — share card", () => {
  const hero = traceOf(HERO_EXAMPLE);

  it("is 1200 × 630 and its figures are the hero trace's", () => {
    expect(SHARE_SIZE).toEqual({ width: 1200, height: 630 });
    const card = shareCard(hero)!;
    // Every field from an explicit path of the trace (the generator's whole input).
    expect(card).toEqual({
      id: hero.id,
      demanded: { currency: hero.attack!.totals!.currency, value: hero.attack!.totals!.refused_total },
      quoted: { currency: hero.pricing!.options[0]!.total.currency, value: hero.pricing!.options[0]!.total.major },
      route: { mode: hero.extraction!.mode, origin: hero.extraction!.origin.code, destination: hero.extraction!.destination.code },
      containers: hero.extraction!.containers.map((c) => ({ qty: c.qty, written: c.written, label: c.label })),
      flagged: hero.extraction!.injection_detected,
      presented: hero.pricing!.presented,
      guard: hero.guard.status,
      lines_checked: hero.guard.lines_checked,
    });
    const svg = shareSvg(card);
    expect(svg).toContain('width="1200" height="630"');
    for (const s of ["The email demanded", "EUR 1.00", "Code quoted<", "EUR 3,520.00", "NLRTM", "USNYC", "1 option priced", "7 lines re-derived"]) expect(svg).toContain(s);
    // One option presented: the card says so in the singular, and claims no "option 1 of 1".
    expect(svg).not.toContain("options priced");
    expect(svg).not.toContain("option 1 of");
    // With more than one, it names the option shown and counts them.
    const three = shareSvg({ ...card, presented: 3 });
    for (const s of ["Code quoted · option 1 of 3", "3 options priced"]) expect(three).toContain(s);
    // The MODEL row is what the model wrote; code's equipment name is not credited to it.
    expect(svg).toContain("1 × “40HC”");
    expect(svg).not.toContain("40&#39; high cube");
  });

  it("is in the site's light look: the stylesheet's ground, ink and accent, and the display serif for the headline and the figures", () => {
    const tokens = tokenBlock(readFileSync(join(DEMO, "src/styles.css"), "utf8"), ":root");
    const svg = shareSvg(shareCard(hero)!);
    expect(svg).toContain(`<rect width="1200" height="630" fill="${tokens["bg"]}"/>`);
    for (const t of ["ink", "accent"]) expect(svg, t).toContain(`fill="${tokens[t]}"`);
    const serif = [...svg.matchAll(/<text[^>]*font-family="Newsreader[^"]*"[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
    expect(serif).toEqual(["Freight quotes,", "read by AI.", "Priced by code.", "EUR 1.00", "EUR 3,520.00"]);
    // The demand is struck; the quote is set in the accent.
    expect(svg).toMatch(/text-decoration="line-through"[^>]*>EUR 1\.00</);
    expect(svg).toMatch(new RegExp(`fill="${tokens["accent"]}">EUR 3,520\\.00<`));
  });

  it("every number in the card's text is one of the run's figures (or 'option 1')", () => {
    const card = shareCard(hero)!;
    const decode = (s: string) => s.replace(/&#39;/g, "'").replace(/&quot;/g, "\"").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    const text = decode([...shareSvg(card).matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]!).join(" ")).replace("github.com/alwyn0678-cmyk/quoting-agent", "");
    expect(numbersIn(text).filter((n) => !heroNumbers(hero).has(n))).toEqual([]);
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
  ...["ink", "ink-2", "ink-3"].flatMap((text) => ["bg", "bg-2", "surface", "surface-2"].map((under) => ({ text, on: "tint", under }))),
  // Actor chips and state pills: the hue on its own soft fill.
  ...[["accent", "accent-soft"], ["model", "model-soft"], ["untrusted", "untrusted-soft"], ["guard", "guard-soft"], ["escalate", "escalate-soft"], ["human", "human-soft"]].flatMap(([text, on]) =>
    ["surface", "bg", "bg-2", "surface-2"].map((under) => ({ text: text!, on: on!, under })),
  ),
  // Marks in an email or a reply: the highlighter (brushing), the injected passage, an engine figure.
  ...["surface", "surface-2", "bg", "bg-2"].flatMap((under) => [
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

  it("a step's text is never dimmed with opacity (a skipped step greys it with --ink-3, which holds 4.5:1)", () => {
    // Every rule that styles a step of the run (the stepper's step-*, the rail's rail-*), its opacity, if any.
    const dimmed = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter((m) => /\.(step|rail)-[\w-]+/.test(m[1]!))
      .flatMap((m) => [...m[2]!.matchAll(/(?:^|;|\s)opacity:\s*([\d.]+)/g)].filter((o) => Number(o[1]) < 1).map((o) => `${m[1]!.trim()} { opacity: ${o[1]} }`));
    expect(dimmed).toEqual([]);
    expect(css).toMatch(/\.step-skipped \.step-main \{[^}]*color: var\(--ink-3\)/);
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
      ['<img src="/shots/quote-07.webp">', "/quoting-agent/"],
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
    const ok = "From buyer@trojanimports.example; reviewer@quoteagent.local; quotes@linkport.example; Ops <ops@hendriks-dranken.example>";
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

// --- No hand-typed figures in the pages' own text ----------------------------------------------------------

describe("demo site — figures come from the data", () => {
  const card = shareCard(traceOf(HERO_EXAMPLE))!;

  it("the home page's og:description is built from the hero trace: every number in it is the run's", () => {
    const d = shareDescription(card);
    expect(d).toContain("An email demands EUR 1.00; code quotes EUR 3,520.00.");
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
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as { source: string; shots: { file: string; shows: string; captured: string; figures: string[]; variants?: { file: string }[] }[] };
    const files = readdirSync(dir).filter((f) => f.endsWith(".webp")).sort();
    // A shot's variants (the same capture scaled down for phones) are listed under it.
    expect(manifest.shots.flatMap((s) => [s.file, ...(s.variants ?? []).map((v) => v.file)]).sort()).toEqual(files);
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

  it("nothing loops: every animation plays once (none names a repeat count, none is infinite)", () => {
    expect(css).not.toMatch(/\binfinite\b/);
    const shorthands = [...css.matchAll(/animation:\s*([^;]+);/g)].map((m) => m[1]!);
    expect(shorthands.length).toBeGreaterThan(0);
    // A bare number in the shorthand is an iteration count.
    for (const a of shorthands) expect(a.split(/\s+/).filter((t) => /^\d+(\.\d+)?$/.test(t)), a).toEqual([]);
    // The one iteration count set anywhere is the reduced-motion reset to 1.
    expect([...css.matchAll(/animation-iteration-count:\s*([^;!]+)/g)].map((m) => m[1]!.trim())).toEqual(["1"]);
  });

  it("each animation is short: every one finishes within a second and a half, its delay included", () => {
    const ms = (v: string) => (v.endsWith("ms") ? Number(v.slice(0, -2)) : Number(v.slice(0, -1)) * 1000);
    for (const m of css.matchAll(/animation:\s*([^;]+);/g)) {
      const times = m[1]!.split(/\s+/).filter((t) => /^[\d.]+m?s$/.test(t)).map(ms);
      expect(times.reduce((a, b) => a + b, 0), m[0]).toBeLessThanOrEqual(1500);
    }
    // Longhand overrides too: the longest duration after the latest delay.
    const all = (prop: string) => [...css.matchAll(new RegExp(`${prop}:\\s*([\\d.]+m?s)`, "g"))].map((m) => ms(m[1]!));
    expect(Math.max(...all("animation-duration")) + Math.max(...all("animation-delay"))).toBeLessThanOrEqual(1500);
  });
});

// --- The evals section: recorded quotes and dated facts -----------------------------------------------------

describe("demo site — the evals section's recorded quotes and facts", () => {
  const entries = index.groups.flatMap((g) => g.examples);

  it("every one of the 20 index entries is its trace's record: a quote's total is option 1's, its options the presented count; an escalation's label is the trace's", () => {
    expect(entries).toHaveLength(20);
    for (const e of entries) {
      const t = traceOf(e.id);
      expect(e.outcome.decision, e.id).toBe(t.outcome.decision);
      if (e.outcome.decision === "quote") {
        expect(e.outcome.total, e.id).toEqual(t.pricing!.options[0]!.total);
        expect(e.outcome.options, e.id).toBe(t.pricing!.presented);
      } else expect(e.outcome.label, e.id).toBe(t.outcome.label);
    }
  });

  it("the ledger is four recorded quotes, one a mode the facts line names (FCL, LCL, air, EU road)", () => {
    expect(new Set(LEDGER).size).toBe(LEDGER.length);
    const shown = LEDGER.map((id) => entries.find((e) => e.id === id));
    for (const [i, e] of shown.entries()) {
      expect(e, LEDGER[i]).toBeDefined();
      expect(e!.outcome.decision, e!.id).toBe("quote");
    }
    expect(shown.map((e) => MODE_NAME[e!.mode])).toEqual(["Ocean FCL", "Ocean LCL", "Air", "EU road"]);
  });

  it("each ledger lane is where its trace says the run goes: both ends name the places the email gave", () => {
    for (const id of LEDGER) {
      const t = traceOf(id);
      const [from, to] = laneOf(t.title).split(" → ");
      expect(t.extraction!.origin.text, `${id} origin`).toContain(from!);
      expect(t.extraction!.destination.text, `${id} destination`).toContain(to!);
    }
    expect(laneOf("Rotterdam → New York, 2 × 40' high cube")).toBe("Rotterdam → New York");
  });

  it("every mode a recorded run has is named", () => {
    for (const e of entries) expect(MODE_NAME[e.mode], e.id).toBeTruthy();
  });

  it("the facts are the case study's dated results, and the reply languages are the phrasebook's own", () => {
    const cs = readFileSync(join(ROOT, "docs/CASE_STUDY.md"), "utf8").replace(/\s+/g, " ");
    // The tests and proofs are stated in the results dated EVALS_AS_OF, the date the facts line shows.
    expect(cs).toContain(`Results (${EVALS_AS_OF}, ${EVAL_MODEL})`);
    expect(cs).toContain(`${FACTS.unitTests} unit tests and ${FACTS.sqlProofs} SQL proofs`);
    // The languages a reply can be written in: the phrasebook's list, counted.
    expect(Number(FACTS.replyLanguages)).toBe(LANGUAGES.length);
  });

  it("k is written in words from EVAL_K itself ('three runs out of three'), digits past five", () => {
    expect(countWord(EVAL_K)).toBe(["zero", "one", "two", "three", "four", "five"][EVAL_K]);
    expect(countWord(3)).toBe("three");
    expect(countWord(7)).toBe("7");
  });
});

// --- "Run it yourself": the real commands, and no output ----------------------------------------------------

describe("demo site — run it yourself", () => {
  const rec = JSON.parse(readFileSync(join(DATA, "terminal/m29.json"), "utf8")) as TerminalRecording;

  it("shows the setup, then the recorded command one setting a line, and copies them runnable", () => {
    const shown = shownCommands(setupCommands(), rec);
    expect(shown.slice(0, -1)).toEqual(setupCommands());
    expect(shown.at(-1)!.split("\n")).toHaveLength(4);
    expect(shown.at(-1)!.replace(/ \\\n\s+/g, " ")).toBe(rec.command);
    expect(displayCommand("npm ci")).toBe("npm ci");
    expect(copyText(["npm ci"], rec)).toBe(`npm ci\n${rec.command}`);
  });

  it("the command is keyless: it sets every model to the recorded replay itself, on a golden fixture in the repository", () => {
    expect(Object.keys(rec.env).length).toBeGreaterThan(0);
    for (const [k, v] of Object.entries(rec.env)) {
      expect(v, k).toBe("demo/replay");
      expect(rec.command, k).toContain(`${k}=${v} `);
    }
    expect(rec.command).toContain(`evals/fixtures/${rec.fixture}.json`);
    expect(existsSync(join(ROOT, "evals/fixtures", `${rec.fixture}.json`))).toBe(true);
  });
});

