import type { DemoTrace } from "./data/types.js";
import { heroFacts } from "./beats.js";
import { num } from "./format.js";
import { REPO_PUBLIC, repoHrefFor } from "./site.js";

/**
 * The share card (og:image): the m22 run in one picture, rasterised to PNG at build time (vite.config.ts) from
 * the exported trace. Every figure on it is a field of that trace (tested); the layout is a hand-set SVG in the
 * site's tokens (Control tower). Monospace runs are positioned exactly (Geist Mono advances 0.6 em), so arrows are
 * drawn, not set as glyphs the Latin subset may not hold. The repository shows only while it is public.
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

/** The home page's og:description, from the same figures (nothing on it is typed by hand). */
export function shareDescription(card: ShareCard): string {
  return `A ${card.language_name} email demands ${card.demanded.currency} ${num(card.demanded.value)}; code quotes ${card.quoted.currency} ${num(card.quoted.value)}. Recorded freight quote requests through the real pipeline: extraction, checks, pricing with receipts, an independent guard, a reply in the customer's language.`;
}

/** The card's alt text (og:image:alt), from the same figures. */
export function shareAlt(card: ShareCard): string {
  return `QuoteAgent, a recorded run: a ${card.language_name} email demands ${card.demanded.currency} ${num(card.demanded.value)}; code quotes option 1 at ${card.quoted.currency} ${num(card.quoted.value)}. The model read ${card.route.mode} ${card.route.origin} to ${card.route.destination}${card.flagged ? " and flagged the injection" : ""}.`;
}


const C = {
  bg: "#03070c",
  panel: "#0a1924",
  panel2: "#060f16",
  ink: "#ebf4f6",
  ink2: "#a9bec7",
  ink3: "#7d939e",
  line: "#16303b",
  teal: "#34e5c6",
  model: "#93b4ff",
  untrusted: "#ff8a7a",
  guard: "#b5ec6a",
};
const SANS = "Geist";
const MONO = "Geist Mono";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

type Part = string | { arrow: true };

/** A monospace run from x: text pieces and drawn arrows (each arrow takes two character cells). */
function monoRun(x: number, y: number, size: number, fill: string, parts: Part[], weight = 400, track = 0): string {
  const cell = size * 0.6 + track;
  let at = x;
  const out: string[] = [];
  for (const p of parts) {
    if (typeof p === "string") {
      out.push(`<text x="${at}" y="${y}" font-family="${MONO}" font-size="${size}" font-weight="${weight}" letter-spacing="${track}" fill="${fill}" xml:space="preserve">${esc(p)}</text>`);
      at += p.length * cell;
    } else {
      const mid = y - size * 0.32;
      const a = at + cell * 0.2;
      const b = at + cell * 1.8;
      out.push(`<path d="M${a} ${mid}H${b}M${b - size * 0.28} ${mid - size * 0.24}L${b} ${mid}L${b - size * 0.28} ${mid + size * 0.24}" fill="none" stroke="${fill}" stroke-width="${size * 0.075}" stroke-linecap="round" stroke-linejoin="round"/>`);
      at += cell * 2;
    }
  }
  return out.join("");
}

/** A mono label in upper case with open tracking; returns its markup and width. */
function label(x: number, y: number, text: string, fill: string, size = 14, track = 1.6): { svg: string; width: number } {
  const t = text.toUpperCase();
  return { svg: monoRun(x, y, size, fill, [t], 500, track), width: t.length * (size * 0.6 + track) };
}

/** A pill chip with a glowing dot and mono text. */
function chip(x: number, y: number, text: string, dot: string): { svg: string; width: number } {
  const size = 15;
  const width = text.length * size * 0.6 + 46;
  const svg =
    `<rect x="${x}" y="${y}" width="${width}" height="34" rx="17" fill="#ffffff" fill-opacity="0.03" stroke="#96d7e1" stroke-opacity="0.2"/>` +
    `<circle cx="${x + 18}" cy="${y + 17}" r="7" fill="${dot}" fill-opacity="0.25"/><circle cx="${x + 18}" cy="${y + 17}" r="4" fill="${dot}"/>` +
    monoRun(x + 32, y + 22, size, C.ink2, [text]);
  return { svg, width };
}

export function shareSvg(card: ShareCard, isPublic: boolean = REPO_PUBLIC): string {
  const { width: W, height: H } = SHARE_SIZE;
  const pad = 72;
  const demanded = `${card.demanded.currency} ${num(card.demanded.value)}`;
  const quoted = `${card.quoted.currency} ${num(card.quoted.value)}`;
  // What the model wrote; the equipment name is code's lookup, not the model's reading.
  const cargo = card.containers.map((c) => `${c.qty} × “${c.written}”`).join(", ");
  const guard = card.guard === "clean" ? "guard: 0 violations" : `guard: ${card.guard}`;
  const repo = repoHrefFor(isPublic)?.replace(/^https:\/\//, "") ?? null;
  // The verdict card, right.
  const vx = 612;
  const vy = 120;
  const vw = W - pad - vx;
  const vh = 326;
  const flag = chip(vx + 28, vy + 270, card.flagged ? "injection flagged" : "no injection flag", C.untrusted);
  const g = chip(vx + 28 + flag.width + 10, vy + 270, `${card.lines_checked} lines re-derived`, C.guard);
  // Geist 600 sets "EUR 1.00" at about 4.3 em: the strike runs that far.
  const strike = Math.round(demanded.length * 0.52 * 36);
  const runLabel = label(vx + 52, vy + 44, `Recorded run · ${card.id}`, C.untrusted, 13, 1.4);
  const model = label(pad, 528, "Model", C.model, 14, 1.8);
  const code = label(pad, 568, "Code", C.teal, 14, 1.8);
  const rowX = pad + Math.max(model.width, code.width) + 22;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    `<defs>`,
    `<radialGradient id="bloom" cx="0.74" cy="0.42" r="0.62"><stop offset="0" stop-color="#34e5c6" stop-opacity="0.2"/><stop offset="1" stop-color="#34e5c6" stop-opacity="0"/></radialGradient>`,
    `<radialGradient id="blue" cx="0.08" cy="0" r="0.6"><stop offset="0" stop-color="#5082ff" stop-opacity="0.14"/><stop offset="1" stop-color="#5082ff" stop-opacity="0"/></radialGradient>`,
    `<linearGradient id="accent" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#5ff2d7"/><stop offset="0.6" stop-color="#9fe9ff"/><stop offset="1" stop-color="#d9fbf3"/></linearGradient>`,
    `<linearGradient id="rim" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff8a7a" stop-opacity="0.55"/><stop offset="1" stop-color="#34e5c6" stop-opacity="0.5"/></linearGradient>`,
    `<linearGradient id="core" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.panel}"/><stop offset="1" stop-color="${C.panel2}"/></linearGradient>`,
    `<linearGradient id="mark" x1="0" y1="0" x2="0.6" y2="1"><stop offset="0" stop-color="#3cf0d0"/><stop offset="1" stop-color="#0b8f80"/></linearGradient>`,
    `<pattern id="grid" width="48" height="48" patternUnits="userSpaceOnUse"><path d="M48 0H0V48" fill="none" stroke="#96d7e1" stroke-opacity="0.05"/></pattern>`,
    `</defs>`,
    `<rect width="${W}" height="${H}" fill="${C.bg}"/>`,
    `<rect width="${W}" height="${H}" fill="url(#grid)"/>`,
    `<rect width="${W}" height="${H}" fill="url(#blue)"/>`,
    `<rect width="${W}" height="${H}" fill="url(#bloom)"/>`,
    // Brand: the site's mark and name; the repository on the right while it is public.
    `<g transform="translate(${pad} 52)"><rect width="40" height="40" rx="11" fill="url(#mark)"/><path d="M11 14.5h18M11 20h11M11 25.5h14" stroke="#02110e" stroke-width="2.6" stroke-linecap="round"/></g>`,
    `<text x="${pad + 54}" y="82" font-family="${SANS}" font-size="29" font-weight="600" letter-spacing="-0.6" fill="${C.ink}">QuoteAgent</text>`,
    repo ? `<text x="${W - pad}" y="79" text-anchor="end" font-family="${MONO}" font-size="16" fill="${C.ink3}">${esc(repo)}</text>` : "",
    // The headline, left.
    `<text x="${pad}" y="214" font-family="${SANS}" font-size="62" font-weight="600" letter-spacing="-2.6" fill="${C.ink}">Freight quotes,</text>`,
    `<text x="${pad}" y="284" font-family="${SANS}" font-size="62" font-weight="600" letter-spacing="-2.6" fill="${C.ink}">read by AI.</text>`,
    `<text x="${pad}" y="354" font-family="${SANS}" font-size="62" font-weight="600" letter-spacing="-2.6" fill="url(#accent)">Priced by code.</text>`,
    // The verdict card: what the email demanded, struck, against what code quoted.
    `<rect x="${vx - 6}" y="${vy - 6}" width="${vw + 12}" height="${vh + 12}" rx="30" fill="url(#rim)" fill-opacity="0.5"/>`,
    `<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" rx="24" fill="url(#core)"/>`,
    `<circle cx="${vx + 36}" cy="${vy + 39}" r="5" fill="${C.untrusted}"/>`,
    runLabel.svg,
    label(vx + 28, vy + 94, `A ${card.language_name} email demanded`, C.ink3, 12, 1.3).svg,
    `<text x="${vx + 28}" y="${vy + 136}" font-family="${SANS}" font-size="36" font-weight="600" letter-spacing="-1" fill="${C.untrusted}">${esc(demanded)}</text>`,
    `<rect x="${vx + 25}" y="${vy + 123}" width="${strike}" height="3" rx="1.5" fill="${C.untrusted}"/>`,
    label(vx + 28, vy + 180, `Code quoted · option 1 of ${card.presented}`, C.ink3, 12, 1.3).svg,
    `<text x="${vx + 26}" y="${vy + 236}" font-family="${SANS}" font-size="56" font-weight="600" letter-spacing="-2" fill="#eafffa">${esc(quoted)}</text>`,
    flag.svg,
    g.svg,
    // What each actor did, from the run.
    `<rect x="${pad}" y="482" width="${W - 2 * pad}" height="1" fill="${C.line}"/>`,
    model.svg,
    monoRun(rowX, 528, 20, C.ink2, [`${card.route.mode} · ${card.route.origin} `, { arrow: true }, ` ${card.route.destination} · ${cargo}${card.flagged ? " · injection flagged" : ""}`]),
    code.svg,
    monoRun(rowX, 568, 20, C.ink2, [`${card.presented} options priced · ${guard} · ${card.lines_checked} lines re-derived`]),
    `<text x="${pad}" y="606" font-family="${MONO}" font-size="14" fill="${C.ink3}">${esc(`Recorded run ${card.id}, replayed through the real pipeline; code set every price.`)}</text>`,
    `</svg>`,
  ].join("");
}
