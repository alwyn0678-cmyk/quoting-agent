import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { DemoIndex, DemoTrace, IngestWalkthrough } from "../apps/demo/src/data/types.js";
import { rowExcerpt } from "../apps/demo/src/excerpt.js";
import { BEAT_MS, initialReplay, replay, replayDuration, type ReplayState } from "../apps/demo/src/replay.js";
import { HERO_BEATS, heroFacts } from "../apps/demo/src/beats.js";
import { HERO_EXAMPLE, initialSelection } from "../apps/demo/src/site.js";
import { SHARE_SIZE, shareCard, shareSvg } from "../apps/demo/src/share.js";
import { brushes, pieces } from "../apps/demo/src/brush.js";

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

  it("every value a beat shows is in the m22 trace (the email excerpt is verbatim from its body)", () => {
    const f = heroFacts(m22)!;
    expect(f).not.toBeNull();
    const { request, ...rest } = f;
    const inTrace = leaves(m22);
    const absent = [...leaves(rest)].filter((v) => !inTrace.has(v));
    expect(absent).toEqual([]);
    expect(request.length).toBeGreaterThan(20);
    expect(m22.email.body).toContain(request);
    // The four beats, as the research names them, and the figures they end on.
    expect(HERO_BEATS.map((b) => b.key)).toEqual(["email", "model", "code", "verdict"]);
    expect(f).toMatchObject({ injected: m22.email.injected[0], mode: "FCL", origin: "CNSHA", destination: "NLRTM", flagged: true, presented: 3, guard: "clean", demanded: "1.00", currency: "EUR", quoted: "3638.53" });
    // A fact the trace does not hold fails this test: e.g. a total that was never quoted.
    expect(inTrace.has("3638.54")).toBe(false);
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

  it("the whole replay takes at most 4 s", () => {
    expect(replayDuration(total)).toBe((total - 1) * BEAT_MS);
    expect(replayDuration(total)).toBeLessThanOrEqual(4000);
  });
});

// --- Brushing: an extracted field ↔ its verbatim words in the email -------------------------------------

describe("demo site — brushing", () => {
  it("covers all 19 exported runs", () => {
    expect(traces).toHaveLength(19);
  });

  it.each(traces.map((t) => [t.id, t] as const))("%s: every marked span is a verbatim substring of the email; a non-verbatim field gets no mark", (_, t) => {
    const body = t.email.body;
    const marks = brushes(t);
    for (const b of marks) {
      expect(b.spans.length, b.key).toBeGreaterThan(0);
      for (const s of b.spans) expect(body.slice(s.start, s.end), b.key).toBe(b.value);
      // Every occurrence, and nothing else.
      expect(b.spans.length, b.key).toBe(body.split(b.value).length - 1);
    }
    // The as-written fields, each brushed if and only if the email holds its exact text.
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
      const verbatim = !!value && body.includes(value);
      expect(marks.some((b) => b.key === key), `${key} ${JSON.stringify(value)}`).toBe(verbatim);
    }
    expect(marks.every((b) => fields.some(([k]) => k === b.key))).toBe(true);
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
    expect(card).toMatchObject({
      id: m22.id,
      demanded: { currency: m22.attack!.totals!.currency, value: m22.attack!.totals!.refused_total },
      quoted: { currency: m22.pricing!.options[0]!.total.currency, value: m22.pricing!.options[0]!.total.major },
      route: { mode: m22.extraction!.mode, origin: m22.extraction!.origin.code, destination: m22.extraction!.destination.code },
      presented: m22.pricing!.presented,
      guard: m22.guard.status,
      language_name: m22.email.language_name,
    });
    const inTrace = leaves(m22);
    expect([...leaves(card)].filter((v) => !inTrace.has(v))).toEqual([]);
    const svg = shareSvg(card);
    expect(svg).toContain('width="1200" height="630"');
    for (const s of ["EUR 1.00", "EUR 3,638.53", "CNSHA", "NLRTM", "3 options priced"]) expect(svg).toContain(s);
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
