import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The public demo site (apps/demo): pure logic and design tokens, tested without a browser. The site's own
 * render smoke test (apps/demo `npm run smoke`) and post-build check (`npm run build`) cover the rest.
 */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEMO = join(ROOT, "apps/demo");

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
