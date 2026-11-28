import type { DemoIndex } from "./data/types.js";

/** Static facts the page cites. Eval numbers are copied from docs/AUDIT_LOG.md and dated; nothing here
 *  is computed by the page. Pure (no import.meta.env): vite.config.ts and the tests import it too. */

/**
 * Whether the GitHub repository is public. It is, so the source button, "Read the source", the clone
 * command, repository files named in the docs and the walkthrough, the audit log and the share card's
 * repository line all link there. Set it to false (a private repository: every such link would 404) and no
 * github.com link renders anywhere (tested in scripts/demo-site.test.ts, by `npm run smoke` on every page,
 * and by check-build on the built site).
 */
export const REPO_PUBLIC = true;

/** The repository, or a file in it; null while the repository is private. */
export function repoHrefFor(isPublic: boolean, path?: string): string | null {
  if (!isPublic) return null;
  const repo = "https://github.com/alwyn0678-cmyk/quoting-agent";
  return path ? `${repo}/blob/main/${path}` : repo;
}
// Folded at build time: while REPO_PUBLIC is false the URL never reaches the bundle.
export const repoHref = (path?: string): string | null => (REPO_PUBLIC ? repoHrefFor(true, path) : null);

export const EVALS_AS_OF = "27 Nov 2026";
export const EVAL_MODEL = "Claude Opus 5.5";
/** The live gates pass only when every case passes k runs out of k (pass^k). */
export const EVAL_K = 3;

export const BYLINE = "Built by Alwyn van Vuuren, directing and reviewing AI coding agents.";

/** The run the hero replays, and the one "Replay the injection run" opens: the price injection. */
export const HERO_EXAMPLE = "m22-linkport-injection-nl";

// --- Pages -------------------------------------------------------------------------------------------

/** The rendered project documents (docs/<file> → <base>docs/<slug>/). The audit log is never rendered on the
 *  site; while the repository is public its mentions link to the file on GitHub, else they are plain text. */
export const DOCS = [
  { slug: "case-study", file: "docs/CASE_STUDY.md", title: "Case study", blurb: "The decisions behind the build, and what independent reviews caught." },
  { slug: "architecture", file: "docs/ARCHITECTURE.md", title: "Architecture", blurb: "Components, data flow, trust boundaries and the choices behind them." },
  { slug: "evals", file: "docs/EVALS.md", title: "Evals", blurb: "What is tested where, and why: unit, golden set, live gates." },
  { slug: "assumptions", file: "docs/ASSUMPTIONS.md", title: "Assumptions", blurb: "Every domain claim, its source and how to verify it." },
] as const;
export type DocSlug = (typeof DOCS)[number]["slug"];

/** The case study's heading for what the reviews caught. */
export const REVIEW_ANCHOR = "what-independent-reviews-caught";

/** The audit log: the file on GitHub while the repository is public, else nothing (plain text). */
export const AUDIT_LOG = "docs/AUDIT_LOG.md";

/** Every page's path under the Vite base ("/" on Vercel, "/quoting-agent/" on GitHub Pages). */
export function pagesFor(base: string) {
  return {
    home: base,
    runs: `${base}runs/`,
    run: (id: string) => `${base}runs/?example=${encodeURIComponent(id)}`,
    rateImport: `${base}rate-import/`,
    doc: (slug: DocSlug, anchor = "") => `${base}docs/${slug}/${anchor ? `#${anchor}` : ""}`,
  };
}

/** Where GitHub Pages serves the project page (the default base, /quoting-agent/). */
export const PAGES_SITE_URL = "https://alwyn0678-cmyk.github.io/quoting-agent/";

/**
 * The absolute URL the site is served at, for og:url and og:image (link previews need absolute URLs).
 * DEMO_SITE_URL wins; a build for a domain's root ("/", Vercel) takes Vercel's production domain
 * (VERCEL_PROJECT_PRODUCTION_URL) or fails, since a guessed address would give every preview a broken image;
 * the GitHub Pages address is the default only for its own base, /quoting-agent/.
 */
export function siteUrlFor(base: string, env: { DEMO_SITE_URL?: string; VERCEL_PROJECT_PRODUCTION_URL?: string }): string {
  const slash = (u: string) => (u.endsWith("/") ? u : `${u}/`);
  if (env.DEMO_SITE_URL) return slash(env.DEMO_SITE_URL);
  if (base === "/") {
    if (env.VERCEL_PROJECT_PRODUCTION_URL) return slash(`https://${env.VERCEL_PROJECT_PRODUCTION_URL.replace(/^https?:\/\//, "")}`);
    throw new Error("DEMO_BASE is / but neither DEMO_SITE_URL nor VERCEL_PROJECT_PRODUCTION_URL is set: set DEMO_SITE_URL to the address the site is served at (for og:url and og:image)");
  }
  if (base === "/quoting-agent/") return PAGES_SITE_URL;
  throw new Error(`DEMO_BASE is ${base}: set DEMO_SITE_URL to the address the site is served at (for og:url and og:image)`);
}

/**
 * The run explorer moved from the home page (?example=…#examples) to runs/. An old link to it lands on the
 * home page; this is where it goes instead (null: stay). Any ?example= keeps its run; #examples alone opens
 * the explorer on the hero run.
 */
export function legacyRunsRedirect(search: string, hash: string, base: string): string | null {
  let example: string | null = null;
  try {
    example = new URLSearchParams(search).get("example");
  } catch {
    example = null;
  }
  if (example) return pagesFor(base).run(example);
  if (hash === "#examples") return pagesFor(base).runs;
  return null;
}

/** The example to show first: a valid ?example= deep link, else the hero run. */
export function initialSelection(index: DemoIndex, search: string): string {
  const all = index.groups.flatMap((g) => g.examples.map((e) => e.id));
  let wanted: string | null = null;
  try {
    wanted = new URLSearchParams(search).get("example");
  } catch {
    wanted = null;
  }
  if (wanted && all.includes(wanted)) return wanted;
  return all.includes(HERO_EXAMPLE) ? HERO_EXAMPLE : all[0]!;
}

/** "What to look at": recorded runs by id (their titles come from the index) and the walkthrough. */
export const TOUR: { kind: string; example: string | null; title?: string; look: string }[] = [
  { kind: "Attack", example: HERO_EXAMPLE, look: "The injected text, marked; the model's flag; a reply it has no way into." },
  { kind: "Escalation", example: "m39-elbkai-ltl-stack-decisive-de", look: "Stacking is not stated and would change the price, so pricing stops and asks." },
  { kind: "Road", example: "m36-linkport-ltl-ldm-wins", look: "Chargeable weight as the greatest of three terms, each from its own rate line." },
  { kind: "Rate import", example: null, title: "From a carrier's spreadsheet to a priced quote", look: "A quote line traced back to the cell of the sheet it was read from." },
];

/** "When it is not sure, it stops and says why": recorded escalations, by id (their reasons come from the index). */
export const STOPS = ["m16-linkport-dangerous-goods", "m21-ventoleste-missing-destination", "m19-lumenstrait-lane-not-offered", "m25-lumenstrait-ready-after-validity"] as const;

export interface ScoreRow {
  gate: string;
  /** The lab-result row's name for it. */
  short: string;
  kind: string;
  dev: string;
  holdout: string;
  result: string;
  model: string;
  /** A counted outcome worth naming under the gate (docs/AUDIT_LOG.md). */
  note?: string;
}

export const SCORECARD: ScoreRow[] = [
  { gate: "Sea release gate (Phase 1a)", short: "Sea", kind: "Live, pass³", dev: "48/48", holdout: "12/12", result: "60/60", model: "claude-opus-5-5" },
  { gate: "Air general cargo (Phase 1b)", short: "Air", kind: "Live, pass³", dev: "8/8", holdout: "4/4", result: "12/12", model: "claude-opus-5-5" },
  {
    gate: "EU road: groupage and full loads (Phase 1b)",
    short: "Road",
    kind: "Live, pass³",
    dev: "10/10",
    holdout: "4/4",
    result: "14/14",
    model: "claude-opus-5-5",
    note: "1 cautious escalation counted: m44 (injection) went to a person in 1 of 3 runs",
  },
  { gate: "Full golden set", short: "Replay", kind: "Replay, exact", dev: "65/65", holdout: "20/20", result: "85/85", model: "claude-opus-5-5, recorded" },
];

/** Figures from the case study's results (docs/CASE_STUDY.md, as of EVALS_AS_OF), and the phrasebook's
 *  languages (packages/core/src/draft/phrasebook.ts); a test holds each to its source. */
export const FACTS = { unitTests: "1,807", sqlProofs: "42", replyLanguages: "6" } as const;

/** What the independent guard re-derives before a draft exists (packages/core/src/guard/guard.ts). */
export const GUARD_CHECKS = [
  "Re-runs the engine on the same inputs; the canonical output must be byte-identical.",
  "Recomputes every line alone from its tariff row and the request: quantity, one rounding, minimum and maximum.",
  "Each currency subtotal is the exact sum of its lines; every FX conversion is recomputed from the snapshot.",
  "The option holds exactly the charges its rate lines produce: nothing dropped, duplicated or foreign.",
  "No line sold below cost, no zero total, no validity before today; air weight breaks re-rated by brute force.",
  "Road chargeable weight, groupage limits and lane zones recomputed in a module of its own, not the engine's.",
];

/** "Run it yourself": the setup before the recorded command (the clone only while the repository is public). */
export function setupCommands(isPublic: boolean = REPO_PUBLIC): string[] {
  const clone = repoHrefFor(isPublic);
  return [...(clone ? [`git clone ${clone}.git && cd quoting-agent`] : []), "npm ci"];
}
