import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { contrast, over, parseColor, tokenBlock } from "./contrast.js";

/**
 * The dashboard's design system (spec 2026-11-29 "Adaptive"): ONE semantic token set with a light value (warm paper)
 * and a dark value (warm graphite) in app/theme.css. Tested from the tokens themselves, never from screenshots.
 */
const APP = join(__dirname, "../../app");
const theme = readFileSync(join(APP, "theme.css"), "utf8");
const allCss = readdirSync(APP).filter((f) => f.endsWith(".css")).map((f) => readFileSync(join(APP, f), "utf8")).join("\n");

const light = tokenBlock(theme, ":root");
const dark = tokenBlock(theme, ':root[data-theme="dark"]');

const SURFACES = ["s-rail", "s-list", "s-main", "s-inset", "s-raised"];
const TEXT = ["t-1", "t-2", "t-3"];

/** Every text token on every ground it is set on. `under`: the opaque surface a translucent ground sits over. */
const PAIRS: { text: string; on: string; under?: string[] }[] = [
  // the three text steps (and the accent, danger and warning inks used as text) on every surface
  ...[...TEXT, "acc-text", "acc", "dng", "wrn"].flatMap((text) => SURFACES.map((on) => ({ text, on }))),
  // text on the hover wash and on the role tints (tags, banners, the selected quotation row)
  ...TEXT.flatMap((text) => ["s-hover", "acc-tint", "hl-row"].map((on) => ({ text, on, under: SURFACES }))),
  ...["acc-text", "acc"].map((text) => ({ text, on: "acc-tint", under: SURFACES })),
  ...["dng", "dng-text", "dng-body", "t-1", "t-3"].map((text) => ({ text, on: "dng-tint", under: SURFACES })),
  ...["wrn", "t-1", "t-2"].map((text) => ({ text, on: "wrn-tint", under: SURFACES })),
  // a brushed word in the email and its field row: ink on the highlighter
  ...["t-1", "t-2"].map((text) => ({ text, on: "hl", under: ["s-inset", "s-main", "s-raised"] })),
  // inverted: the accent fill, the primary (ink) button
  { text: "on-acc", on: "acc" },
  { text: "ink-btn-fg", on: "ink-btn" },
];

function lowPairs(tokens: Record<string, string>): string[] {
  const color = (name: string) => {
    const v = tokens[name];
    if (!v) throw new Error(`token --${name} is not defined`);
    return parseColor(v);
  };
  const low: string[] = [];
  for (const p of PAIRS) {
    for (const under of p.under ?? ["s-main"]) {
      const ground = over(color(p.on), color(under));
      const r = contrast(over(color(p.text), ground), ground);
      if (r < 4.5) low.push(`--${p.text} on --${p.on}${p.under ? ` over --${under}` : ""}: ${r.toFixed(2)}`);
    }
  }
  return low;
}

describe("dashboard design tokens", () => {
  it("contrast helpers: black on white is 21:1, a colour on itself 1:1, translucency composites over its ground", () => {
    expect(contrast(parseColor("#000"), parseColor("#ffffff"))).toBeCloseTo(21, 5);
    expect(contrast(parseColor("#0E6F5C"), parseColor("#0e6f5c"))).toBeCloseTo(1, 5);
    expect(over(parseColor("rgba(0,0,0,.5)"), parseColor("#ffffff"))).toEqual({ r: 127.5, g: 127.5, b: 127.5, a: 1 });
  });

  it("one semantic set: light and dark define exactly the same tokens", () => {
    expect(Object.keys(light).length).toBeGreaterThan(30);
    expect(Object.keys(dark).sort()).toEqual(Object.keys(light).filter((k) => !k.startsWith("f-") && k !== "ease").sort());
  });

  it("the system-dark fallback (no script) is the dark set, token for token", () => {
    const m = /@media \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme\]\)\s*\{([^}]*)\}/.exec(theme);
    expect(m).not.toBeNull();
    expect(tokenBlock(`:x{${m![1]}}`, ":x")).toEqual(dark);
  });

  it("every text pair is at least 4.5:1 (WCAG AA) in light", () => {
    expect(lowPairs(light)).toEqual([]);
  });

  it("every text pair is at least 4.5:1 (WCAG AA) in dark", () => {
    expect(lowPairs(dark)).toEqual([]);
  });

  // Non-text marks that carry meaning (WCAG 1.4.11, 3:1): the lane-coverage dots and rings — in the sheet, not offered,
  // dropped — on the card they sit in and on the page under the legend, in both themes.
  const ratesCss = readFileSync(join(APP, "rates.css"), "utf8");
  const MARKS = /^\.ri-(?:ll|legend) i\.(?:on|off|dropped)$/;
  const markRules = [...ratesCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map((m) => ({ sels: m[1]!.split(",").map((x) => x.trim()), body: m[2]! }))
    .filter((r) => r.sels.some((x) => MARKS.test(x)));
  function lowMarks(tokens: Record<string, string>): string[] {
    const low: string[] = [];
    for (const r of markRules) {
      for (const [, name] of r.body.matchAll(/var\(--([a-z0-9-]+)\)/g)) {
        for (const ground of ["s-raised", "s-main"]) {
          const g = over(parseColor(tokens[ground]!), parseColor(tokens["s-main"]!));
          const c = contrast(over(parseColor(tokens[name!]!), g), g);
          if (c < 3) low.push(`${r.sels.join(", ")}: --${name} on --${ground} ${c.toFixed(2)}`);
        }
      }
    }
    return low;
  }

  it("the lane-coverage marks reach 3:1 against their ground (non-text contrast) in light and dark", () => {
    expect(markRules.length).toBeGreaterThanOrEqual(3);
    expect(lowMarks(light)).toEqual([]);
    expect(lowMarks(dark)).toEqual([]);
  });

  // The Overview's chart marks (Stage 3): every series fill and the cap line reach 3:1 against the card and the page, in
  // both themes — quoted (teal), escalated (amber), run error (danger), other / in progress (the muted mark), the spend
  // columns, the reason and mode bars, the meter fill and the cap's rule.
  const overviewCss = readFileSync(join(APP, "overview.css"), "utf8");
  const CHART_MARK = /^\.mk-[a-z]+$/;
  const chartRules = [...overviewCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map((m) => ({ sels: m[1]!.split(",").map((x) => x.trim()), body: m[2]! }))
    .filter((r) => r.sels.some((x) => CHART_MARK.test(x)));
  // Every ground a mark is drawn on: the card and the page, the bar lists' track (--s-inset) and the meter's track
  // (--acc-tint, translucent in dark, over the card).
  const GROUNDS: { name: string; under: string }[] = [
    { name: "s-raised", under: "s-main" }, { name: "s-main", under: "s-main" }, { name: "s-inset", under: "s-raised" }, { name: "acc-tint", under: "s-raised" },
  ];
  function lowChartMarks(tokens: Record<string, string>): string[] {
    const low: string[] = [];
    for (const r of chartRules) {
      for (const [, name] of r.body.matchAll(/var\(--([a-z0-9-]+)\)/g)) {
        for (const ground of GROUNDS) {
          const g = over(parseColor(tokens[ground.name]!), over(parseColor(tokens[ground.under]!), parseColor(tokens["s-main"]!)));
          const c = contrast(over(parseColor(tokens[name!]!), g), g);
          if (c < 3) low.push(`${r.sels.join(", ")}: --${name} on --${ground.name} ${c.toFixed(2)}`);
        }
      }
    }
    return low;
  }

  it("the overview's chart marks reach 3:1 against every ground they sit on — card, page, bar track, meter track (non-text contrast) — in light and dark", () => {
    const marks = new Set(chartRules.flatMap((r) => r.sels.filter((x) => CHART_MARK.test(x))));
    for (const m of [".mk-q", ".mk-e", ".mk-x", ".mk-o", ".mk-s", ".mk-r", ".mk-m", ".mk-cap", ".mk-meter"]) expect(marks, m).toContain(m);
    expect(lowChartMarks(light)).toEqual([]);
    expect(lowChartMarks(dark)).toEqual([]);
    // the check has teeth: a mark the colour of a track fails on it
    expect(lowChartMarks({ ...light, "mark-q": light["s-inset"]! }).some((x) => x.includes("--mark-q on --s-inset"))).toBe(true);
    expect(lowChartMarks({ ...dark, "mark-q": "#2a3a35" }).some((x) => x.includes("--mark-q on --acc-tint"))).toBe(true);
  });

  it("chart tooltips keep a visible edge in forced colours (their shadow is dropped there)", () => {
    const block = overviewCss.slice(overviewCss.indexOf("@media (forced-colors: active)"));
    expect(block).toMatch(/\.cc-tip[^{]*\{[^}]*border:\s*1px solid CanvasText/);
  });

  it("the coverage rings are borders, so they survive forced colours (box-shadows are dropped there)", () => {
    for (const r of markRules.filter((x) => x.sels.some((y) => /\.(off|dropped)$/.test(y)))) {
      expect(r.body, r.sels.join(", ")).toMatch(/border(-color)?:/);
      expect(r.body, r.sels.join(", ")).not.toMatch(/box-shadow/);
    }
  });

  it("the decorative step is never a text colour", () => {
    expect(allCss).not.toMatch(/(?:^|[;{\s])color:\s*var\(--t-dec\)/m);
  });

  it("chart marks are never a text colour (values and labels wear the text inks)", () => {
    expect(allCss).not.toMatch(/(?:^|[;{\s])color:\s*var\(--mark-[a-z]+\)/m);
  });

  it("hairlines, no glass: nothing in the stylesheets blurs what is behind it", () => {
    expect(allCss).not.toMatch(/backdrop-filter/);
  });

  it("Geist for the UI, Newsreader Display only for titles and money totals, figures tabular", () => {
    expect(light["f-sans"]).toMatch(/var\(--font-geist\)/);
    expect(light["f-serif"]).toMatch(/var\(--font-display\)/);
    // every rule that sets the serif is a title or a total
    const serifRules = [...allCss.matchAll(/([^{}]+)\{[^{}]*var\(--f-serif\)[^{}]*\}/g)].map((m) => m[1]!.trim());
    expect(serifRules.length).toBeGreaterThan(0);
    for (const sel of serifRules) expect(sel, sel).toMatch(/title|total|\.tot\b|money|\bh1\b/i);
    expect(allCss).toMatch(/font-variant-numeric:\s*tabular-nums/);
  });

  it("forced colours: the selected quotation row, the selected list row and brushed words keep a visible border or outline", () => {
    const block = allCss.slice(allCss.indexOf("@media (forced-colors: active)"));
    expect(block.length).toBeGreaterThan(30);
    for (const sel of [/\.qrow\.sel[^{]*\{[^}]*(border|outline)/, /mark\.mk\.on[^{]*\{[^}]*outline/, /mark\.mk[ ,{][^}]*border-bottom/, /\.rl-row\.sel/]) expect(block).toMatch(sel);
  });

  it("the rate import report's classes are styled on the tokens (header, title, status notes)", () => {
    for (const c of [".dhdr", ".dsubj", ".sentinfo", ".sentinfo.real", ".sentinfo.sim", ".sentinfo .ic"]) expect(allCss, c).toContain(`${c} {`);
  });

  it("phones keep the run timeline for screen readers (visually hidden, never display: none) and the request's actions", () => {
    const phone = allCss.slice(allCss.indexOf("@media (max-width: 759px)", allCss.indexOf("Phones: the list, or the request")));
    expect(phone).not.toMatch(/\.run\s*\{\s*display:\s*none/);
    expect(phone).toMatch(/\.run\s*\{[^}]*clip:\s*rect\(0,\s*0,\s*0,\s*0\)/);
    expect(phone).toMatch(/\.rv-actions-m\s*\{[^}]*display:\s*flex/);
    // the sticky approve bar lives inside the approve form: the form itself must never be hidden on phones
    expect(phone).not.toMatch(/\.go\s*>\s*form[^{]*\{[^}]*display:\s*none/);
    expect(phone).toMatch(/\.mbar\s*\{[^}]*display:\s*block/);
  });

  it("one accent: the only hue tokens are the teal accent, danger, warning and the highlighter", () => {
    const hues = Object.keys(light).filter((k) => /^(acc|dng|wrn|hl|live|info|ok|brass|blue|purple)/.test(k)).map((k) => k.split("-")[0]);
    expect([...new Set(hues)].sort()).toEqual(["acc", "dng", "hl", "live", "wrn"]);
  });
});
