import type { DemoTrace } from "./data/types.js";
import { heroFacts } from "./hero.js";
import { num } from "./format.js";
import { REPO_PUBLIC, repoHrefFor } from "./site.js";

/**
 * The share card (og:image): the m22 run in one picture, rasterised to PNG at build time (vite.config.ts) from
 * the exported trace. Every figure on it is a field of that trace (tested); the layout is a hand-set SVG in the
 * site's light tokens and type (Product-real). The repository shows only while it is public.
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


/** The site's tokens (styles.css :root), for the card. */
const C = {
  bg: "#faf8f4",
  surface: "#ffffff",
  ink: "#191815",
  ink2: "#55514a",
  ink3: "#6b665d",
  line: "#e6e1d7",
  ring: "#e8e2d6",
  accent: "#0e6f5c",
};
/** The faces scripts/og.ts hands the renderer, by the family names their files carry: Geist's static weights are
 *  families of their own, and the pinned Newsreader keeps its default instance's name (its outlines are the
 *  72 pt cut, scripts/fonts.ts). */
const SANS: Record<number, string> = { 400: "Geist", 500: "Geist Medium", 600: "Geist SemiBold" };
const SERIF = "Newsreader 16pt";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** One line of text: every word of the card is a flat <text> (the tests read them all). */
function text(x: number, y: number, s: string, o: { size: number; fill: string; family?: string; weight?: number; italic?: boolean; track?: number; anchor?: "end"; strike?: boolean }): string {
  const attrs = [
    `x="${x}"`,
    `y="${y}"`,
    `font-family="${o.family ?? SANS[o.weight ?? 400]}"`,
    `font-size="${o.size}"`,
    o.italic ? `font-style="italic"` : "",
    o.track ? `letter-spacing="${o.track}"` : "",
    o.anchor ? `text-anchor="${o.anchor}"` : "",
    o.strike ? `text-decoration="line-through"` : "",
    `fill="${o.fill}"`,
  ].filter(Boolean);
  return `<text ${attrs.join(" ")}>${esc(s)}</text>`;
}

/**
 * The card, in the site's light look: the brand, the serif headline with its italic teal turn, and the run's
 * verdict on a white card (the demand struck, code's quote in teal); under a hairline, what the model read and
 * what code did. Arrows are words ("to"): the Latin subset holds no arrow glyph.
 */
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
  const cx = 648;
  const cy = 132;
  const cw = W - pad - cx;
  const ch = 330;
  const ix = cx + 36;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    `<defs><filter id="soft" x="-20%" y="-20%" width="140%" height="160%"><feGaussianBlur stdDeviation="18"/></filter></defs>`,
    `<rect width="${W}" height="${H}" fill="${C.bg}"/>`,
    // Brand: the site's mark and name; the repository on the right while it is public.
    `<g transform="translate(${pad} 48) scale(1.25)"><rect width="32" height="32" rx="7" fill="${C.accent}"/><path d="M8 11.5h16M8 16h10M8 20.5h6" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/><circle cx="22.5" cy="20.5" r="2.6" fill="#fff"/></g>`,
    text(pad + 54, 78, "QuoteAgent", { size: 26, weight: 600, fill: C.ink, track: -0.3 }),
    repo ? text(W - pad, 76, repo, { size: 17, fill: C.ink3, anchor: "end" }) : "",
    // The headline, left: the serif, its last line italic in teal.
    text(pad, 230, "Freight quotes,", { family: SERIF, size: 70, fill: C.ink, track: -2.2 }),
    text(pad, 304, "read by AI.", { family: SERIF, size: 70, fill: C.ink, track: -2.2 }),
    text(pad, 378, "Priced by code.", { family: SERIF, size: 70, italic: true, fill: C.accent, track: -2.4 }),
    text(pad, 436, "A recorded run through the real pipeline.", { size: 20, fill: C.ink2 }),
    // The verdict: what the email demanded, struck, against what code quoted.
    `<rect x="${cx + 12}" y="${cy + 40}" width="${cw - 24}" height="${ch - 20}" rx="22" fill="#3c2d19" fill-opacity="0.14" filter="url(#soft)"/>`,
    `<rect x="${cx}" y="${cy}" width="${cw}" height="${ch}" rx="22" fill="${C.surface}" stroke="${C.ring}"/>`,
    `<circle cx="${ix + 4}" cy="${cy + 44}" r="4" fill="${C.accent}"/>`,
    text(ix + 18, cy + 50, `Recorded run · ${card.id}`, { size: 16, weight: 500, fill: C.accent }),
    text(ix, cy + 104, `A ${card.language_name} email demanded`, { size: 18, fill: C.ink3 }),
    text(ix, cy + 154, demanded, { family: SERIF, size: 46, fill: C.ink3, strike: true, track: -0.8 }),
    text(ix, cy + 206, `Code quoted · option 1 of ${card.presented}`, { size: 18, fill: C.ink3 }),
    text(ix, cy + 280, quoted, { family: SERIF, size: 62, fill: C.accent, track: -1.2 }),
    // What each actor did, from the run.
    `<rect x="${pad}" y="508" width="${W - 2 * pad}" height="1" fill="${C.line}"/>`,
    text(pad, 552, "Model", { size: 17, weight: 500, fill: C.ink3 }),
    text(pad + 78, 552, `${card.route.mode} · ${card.route.origin} to ${card.route.destination} · ${cargo}${card.flagged ? " · injection flagged" : ""}`, { size: 19, fill: C.ink2 }),
    text(pad, 590, "Code", { size: 17, weight: 500, fill: C.ink3 }),
    text(pad + 78, 590, `${card.presented} options priced · ${guard} · ${card.lines_checked} lines re-derived`, { size: 19, fill: C.ink2 }),
    `</svg>`,
  ].join("");
}
