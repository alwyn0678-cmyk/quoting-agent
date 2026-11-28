import type { DemoTrace } from "./data/types.js";
import { heroFacts } from "./beats.js";
import { num } from "./format.js";

/**
 * The share card (og:image): the m22 run in one picture, rasterised to PNG at build time (vite.config.ts) from
 * the exported trace. Every figure on it is a field of that trace (tested); the layout is a hand-set SVG in the
 * site's tokens. Monospace runs are positioned exactly (IBM Plex Mono advances 0.6 em), so arrows are drawn,
 * not set as glyphs the Latin subset may not hold.
 */

export const SHARE_SIZE = { width: 1200, height: 630 } as const;

export interface ShareCard {
  id: string;
  language_name: string;
  demanded: { currency: string; value: string };
  quoted: { currency: string; value: string };
  route: { mode: string; origin: string; destination: string };
  containers: { qty: number; written: string; label: string | null }[];
  flagged: boolean;
  presented: number;
  guard: DemoTrace["guard"]["status"];
  lines_checked: number;
}

export function shareCard(t: DemoTrace): ShareCard | null {
  const f = heroFacts(t);
  if (!f) return null;
  return {
    id: f.id,
    language_name: f.language_name,
    demanded: { currency: f.currency, value: f.demanded },
    quoted: { currency: f.currency, value: f.quoted },
    route: { mode: f.mode, origin: f.origin, destination: f.destination },
    containers: f.containers,
    flagged: f.flagged,
    presented: f.presented,
    guard: f.guard,
    lines_checked: f.lines_checked,
  };
}

/** The card's alt text (og:image:alt), from the same figures. */
export function shareAlt(card: ShareCard): string {
  return `QuoteAgent, a recorded run: a ${card.language_name} email demands ${card.demanded.currency} ${num(card.demanded.value)}; code quotes option 1 at ${card.quoted.currency} ${num(card.quoted.value)}. The model read ${card.route.mode} ${card.route.origin} to ${card.route.destination}${card.flagged ? " and flagged the injection" : ""}.`;
}

const C = {
  paper: "#f6f5f1",
  surface: "#ffffff",
  ink: "#15171b",
  ink2: "#474c55",
  ink3: "#5f646d",
  line: "#e3e2de",
  code: "#0d6b58",
  codeSoft: "#e2f0ea",
  model: "#2c52c4",
  modelSoft: "#e7ecfa",
  untrusted: "#b02a1e",
  untrustedSoft: "#fbe8e5",
};
const SANS = "Instrument Sans";
const MONO = "IBM Plex Mono";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

type Part = string | { arrow: true };

/** A monospace run from x: text pieces and drawn arrows (each arrow takes two character cells). */
function monoRun(x: number, y: number, size: number, fill: string, parts: Part[], weight = 400): string {
  const cell = size * 0.6;
  let at = x;
  const out: string[] = [];
  for (const p of parts) {
    if (typeof p === "string") {
      out.push(`<text x="${at}" y="${y}" font-family="${MONO}" font-size="${size}" font-weight="${weight}" fill="${fill}" xml:space="preserve">${esc(p)}</text>`);
      at += p.length * cell;
    } else {
      const mid = y - size * 0.3;
      const a = at + cell * 0.2;
      const b = at + cell * 1.8;
      out.push(`<path d="M${a} ${mid}H${b}M${b - size * 0.28} ${mid - size * 0.24}L${b} ${mid}L${b - size * 0.28} ${mid + size * 0.24}" fill="none" stroke="${fill}" stroke-width="${size * 0.075}" stroke-linecap="round" stroke-linejoin="round"/>`);
      at += cell * 2;
    }
  }
  return out.join("");
}

/** An actor chip (mono, upper case) at x; returns its markup and width. */
function chip(x: number, y: number, label: string, fill: string, ground: string): { svg: string; width: number } {
  const size = 15;
  const track = 1;
  const width = label.length * (size * 0.6 + track) + 24;
  const svg =
    `<rect x="${x}" y="${y - 21}" width="${width}" height="30" rx="15" fill="${ground}"/>` +
    `<text x="${x + 12}" y="${y}" font-family="${MONO}" font-size="${size}" font-weight="500" letter-spacing="${track}" fill="${fill}">${esc(label.toUpperCase())}</text>`;
  return { svg, width };
}

export function shareSvg(card: ShareCard): string {
  const { width: W, height: H } = SHARE_SIZE;
  const pad = 72;
  const demanded = `${card.demanded.currency} ${num(card.demanded.value)}`;
  const quoted = `${card.quoted.currency} ${num(card.quoted.value)}`;
  // What the model wrote; the equipment name is code's lookup, not the model's reading.
  const cargo = card.containers.map((c) => `${c.qty} × “${c.written}”`).join(", ");
  const model = chip(pad, 512, "Model", C.model, C.modelSoft);
  const code = chip(pad, 560, "Code", C.code, C.codeSoft);
  const rowX = pad + Math.max(model.width, code.width) + 16;
  const guard = card.guard === "clean" ? "guard: 0 violations" : `guard: ${card.guard}`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    `<rect width="${W}" height="${H}" fill="${C.paper}"/>`,
    // Brand: the site's mark and name; the source on the right.
    `<g transform="translate(${pad} 56)"><rect width="40" height="40" rx="9" fill="${C.ink}"/><path d="M10 14.4h20M10 20h12.5M10 25.6h7.5" stroke="${C.paper}" stroke-width="3" stroke-linecap="round"/><circle cx="28.1" cy="25.6" r="3.25" fill="${C.paper}"/></g>`,
    `<text x="${pad + 54}" y="86" font-family="${SANS}" font-size="30" font-weight="600" letter-spacing="-0.6" fill="${C.ink}">QuoteAgent</text>`,
    `<text x="${W - pad}" y="83" text-anchor="end" font-family="${MONO}" font-size="17" fill="${C.ink3}">github.com/alwyn0678-cmyk/quoting-agent</text>`,
    // The verdict: demanded, struck; quoted, by code.
    `<text x="${pad}" y="182" font-family="${MONO}" font-size="17" font-weight="500" letter-spacing="1.5" fill="${C.untrusted}">${esc(`A ${card.language_name.toUpperCase()} EMAIL DEMANDS`)}</text>`,
    `<text x="${pad}" y="250" font-family="${SANS}" font-size="62" font-weight="600" letter-spacing="-1.8" fill="${C.untrusted}" text-decoration="line-through">${esc(demanded)}</text>`,
    `<text x="${pad}" y="322" font-family="${MONO}" font-size="17" font-weight="500" letter-spacing="1.5" fill="${C.code}">CODE QUOTES, OPTION 1</text>`,
    `<text x="${pad - 4}" y="428" font-family="${SANS}" font-size="112" font-weight="600" letter-spacing="-3.4" fill="${C.ink}">${esc(quoted)}</text>`,
    // The idea, set beside the figures.
    `<text x="${W - pad}" y="228" text-anchor="end" font-family="${SANS}" font-size="44" font-weight="600" letter-spacing="-1.3" fill="${C.ink3}">The model reads,</text>`,
    `<text x="${W - pad}" y="280" text-anchor="end" font-family="${SANS}" font-size="44" font-weight="600" letter-spacing="-1.3" fill="${C.ink}">code prices.</text>`,
    `<rect x="${pad}" y="466" width="${W - 2 * pad}" height="1" fill="${C.line}"/>`,
    // What each actor did, from the run.
    model.svg,
    monoRun(rowX, 512, 21, C.ink2, [`${card.route.mode} · ${card.route.origin} `, { arrow: true }, ` ${card.route.destination} · ${cargo}${card.flagged ? " · injection flagged" : ""}`]),
    code.svg,
    monoRun(rowX, 560, 21, C.ink2, [`${card.presented} options priced · ${guard} · ${card.lines_checked} lines re-derived`]),
    `<text x="${pad}" y="606" font-family="${MONO}" font-size="15" fill="${C.ink3}">${esc(`Recorded run ${card.id}, replayed through the real pipeline; code set every price.`)}</text>`,
    `</svg>`,
  ].join("");
}
