import { isUnlocode } from "./places.js";
import { PORT_LABELS } from "./ports.js";

/**
 * The ports of the UNECE UN/LOCODE code list, when installed: every listed location whose function marks a
 * port, reduced by scripts/gen-unlocode-ports.ts (ASSUMPTIONS.md C5). UNECE's data is not distributed with
 * this project (NOTICE): `npm run data:unlocode` downloads it under UNECE's terms to a local, gitignored
 * file, which the agent installs at run time (packages/agents/src/sources/unlocode.ts). Without it, only
 * the curated list is known — the behaviour before the list existed. Read to check a code and the place text
 * it came from (places/resolve.ts); drafts keep the curated labels (ports.ts). The curated list stays on
 * top: its codes are known even where UNECE lists them without a port function (ZAJNB, CNZGZ), and its names
 * and aliases mean their curated port.
 */
let PORTS: ReadonlyMap<string, readonly string[]> | null = null;
let byName: ReadonlyMap<string, readonly string[]> | undefined;

/**
 * Installs the port list — the `ports` of the local file, `[code, function digits, name, other names…]` —
 * or, with null, removes it (the curated list only). A malformed list fails closed: it throws and nothing
 * is installed.
 */
export function installUnlocodePorts(ports: unknown): void {
  if (ports === null) {
    PORTS = null;
    byName = undefined;
    return;
  }
  if (!Array.isArray(ports) || ports.length === 0) throw new Error("UN/LOCODE port list: not a non-empty array");
  const map = new Map<string, readonly string[]>();
  for (const p of ports as unknown[]) {
    const entry = Array.isArray(p) && p.length >= 3 && p.every((f) => typeof f === "string" && f !== "") ? (p as string[]) : null;
    const [code, functions] = entry ?? [];
    if (!entry || !isUnlocode(code) || !/^1[2-7B]*$/.test(functions!) || map.has(code)) {
      throw new Error(`UN/LOCODE port list: malformed or repeated entry ${JSON.stringify(p).slice(0, 80)}`);
    }
    map.set(code, entry.slice(2));
  }
  PORTS = map;
  byName = undefined;
}

/** Whether the UNECE port list is installed (a later `doctor` reports it); false means the curated list only. */
export function unlocodeLoaded(): boolean {
  return PORTS !== null;
}

/** A place name folded for matching: no diacritics, lower case, words single-spaced ("Göteborg" → "goteborg"). */
export const foldName = (s: string): string =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Whether a code is a port of the UNECE list (when installed) or of the curated list ("ITGOA" is; "GENOA"
 *  and "TOKYO" are not). */
export function isKnownLocode(code: string): boolean {
  return (PORTS?.has(code) ?? false) || Object.hasOwn(PORT_LABELS, code);
}

/** A listed port's UN/LOCODE name, with its diacritics ("SEGOT" → "Göteborg", "ITGOA" → "Genova"); null for a
 *  code the list does not have, or when no list is installed. */
export function locodeName(code: string): string | null {
  return PORTS?.get(code)?.[0] ?? null;
}

/**
 * The names a listed name is written as: each name of a listing with an oblique stroke or "=" ("Mina
 * Khalifa/Abu Dhabi", "Itaguaí Pt = Sepetiba Pt / Itaguaí"), up to a comma or a spaced hyphen ("Andros Town,
 * Andros Island", "Husavik - høfn"), with and without a final "Pt" ("Yantian Pt"); and the other names it
 * gives in brackets ("Brugge (Bruges)", "Mumbai (ex Bombay)"), but not a description ("(oil terminal)"). A
 * name of fewer than three letters ("Os", "On") is not matched: it is a common word in a place text.
 */
function nameKeys(name: string): string[] {
  const others = [...name.matchAll(/\(([^)]*)\)/g)].map((m) => m[1]!.replace(/^ex /, "")).filter((n) => /^\p{Lu}[\p{L}\p{M} './-]*$/u.test(n));
  const parts = [name.replace(/\([^)]*\)/g, " "), ...others].flatMap((n) => n.split(/[/=]/)).map((n) => n.split(/,|\s-\s/)[0]!.trim());
  const keys = new Set<string>();
  for (const part of parts) {
    for (const variant of [part, part.replace(/\s+Pt$/, "")]) {
      const key = foldName(variant);
      if (key.length >= 3 && /\p{L}/u.test(key)) keys.add(key);
    }
  }
  return [...keys];
}

/** Folded name → the listed ports of that name, built on first use after an install. */
function nameIndex(): ReadonlyMap<string, readonly string[]> {
  if (byName) return byName;
  const index = new Map<string, string[]>();
  for (const [code, names] of PORTS ?? []) {
    for (const key of new Set(names.flatMap(nameKeys))) {
      const codes = index.get(key);
      if (codes) codes.push(code);
      else index.set(key, [code]);
    }
  }
  byName = index;
  return index;
}

/**
 * The listed ports a place name names, as a whole name ("Göteborg" or "Goteborg" → SEGOT; "Yantian" →
 * CNYTN; "Rotterdam" → NLRTM and USRAJ); [] for none. Finding names inside a longer text, and the curated
 * names on top of these, is places/resolve.ts's.
 */
export function locodesByName(name: string): readonly string[] {
  return nameIndex().get(foldName(name)) ?? [];
}
