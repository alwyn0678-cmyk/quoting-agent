/**
 * Hazard scan — a deterministic backstop under the model's dangerous_goods / temperature_controlled
 * facts (P1a close-out B1). The gate escalates special cargo when the model says so OR when this scan
 * of the email text finds a marker, so the model returning "unknown" on "UN3480, class 9" can no longer
 * quote it as general cargo. The scan can only make the gate stricter, never looser.
 *
 *  - STRONG markers (UN numbers, hazard classes, lithium batteries, reefer equipment, temperature
 *    set-points) always flag — no negation in the text can cancel them.
 *  - WEAK markers (words like "dangerous goods", "hazardous", "frozen", in several languages) flag unless
 *    the occurrence itself is directly negated ("non-hazardous", "not DG", "DG: no"). A denial elsewhere
 *    in the email cancels nothing but its own occurrence.
 *
 * The lexicon is INVENTED (docs/ASSUMPTIONS.md H14): any false positive on a clean email is a lexicon
 * bug; a missed marker falls back to the model's flag, as before.
 */

export interface CargoHazards {
  dangerous_goods: boolean;
  temperature_controlled: boolean;
  /** The flagging text fragments, in order of appearance, deduplicated. */
  markers: string[];
}

type HazardKind = "dangerous_goods" | "temperature_controlled";

/** Word edges that work for accented letters too (JS `\b` is ASCII-only). */
const B = "(?<![\\p{L}\\p{N}])";
const E = "(?![\\p{L}\\p{N}])";

/** Each pattern is compiled with the `u` flag (and `i` when `ci`). The single source of the lexicon. */
export const HAZARD_LEXICON = {
  strong: [
    // UN number (UN + exactly 4 digits); uppercase "UN" only, so the article "un" never matches.
    { kind: "dangerous_goods", ci: false, src: `${B}UN[\\s-]?(?:(?:No|Nr|N°)\\.?\\s?)?\\d{4}(?!\\p{N})` },
    // Hazard class n(.n): class / classe / clase / Klasse (also Gefahrklasse, gevarenklasse).
    { kind: "dangerous_goods", ci: true, src: `${B}(?:hazard\\s+|gefahr|gevaren?)?(?:class|classe|clase|klasse)\\s*[1-9](?:\\.[1-9])?${E}` },
    // IMDG / IMO with a class number ("IMDG 3", "IMO class 8"); uppercase acronyms only.
    { kind: "dangerous_goods", ci: false, src: `${B}(?:IMDG|IMO)(?:[\\s-]*(?:[Cc]lass|[Cc]lasse|[Cc]lase|[Kk]lasse|[Cc]ode))?[\\s-]*[1-9](?:\\.[1-9])?${E}` },
    // Lithium batteries (en/de/nl), "batteries au lithium" (fr/es/pt/it), Li-ion, zh.
    { kind: "dangerous_goods", ci: true, src: `${B}lithium\\p{L}*[\\s-]*(?:(?:ion|ionen|metal|metall|polymer)[\\s-]*)?(?:batter|akku|accu|zelle|cell)\\p{L}*` },
    { kind: "dangerous_goods", ci: true, src: `${B}(?:batter\\p{L}*|bater[ií]as?|piles?|accumulateurs?)\\s+(?:au|de|ao|di)\\s+l[ií]t(?:hium|io)${E}` },
    { kind: "dangerous_goods", ci: true, src: `${B}li[\\s-]?ion${E}` },
    { kind: "dangerous_goods", ci: false, src: "锂电池|锂离子|锂金属" },
    // Reefer equipment and its names.
    { kind: "temperature_controlled", ci: true, src: `${B}reefers?${E}` },
    { kind: "temperature_controlled", ci: false, src: `${B}(?:20|40|45)\\s?['’′]?\\s?(?:RF|RH|RE|HR|REHC|REEFER)${E}` },
    { kind: "temperature_controlled", ci: false, src: `${B}(?:22|25|42|45)R\\d${E}` },
    { kind: "temperature_controlled", ci: true, src: `${B}(?:kühlcontainer|kuehlcontainer|koelcontainer|frigorifique)\\p{L}*|冷藏箱|冷柜|冷箱` },
    // Temperatures: a degree sign, a degree word, or a set-point context ("set point 2C").
    { kind: "temperature_controlled", ci: false, src: `[+\\-−–]?\\d{1,2}(?:[.,]\\d+)?\\s?[°º˚]\\s?[CFcf](?!\\p{L})|\\d\\s?[℃℉]` },
    { kind: "temperature_controlled", ci: true, src: `\\d\\s?(?:degrees?|deg\\.?|grad|graden|degr[ée]s|grados|graus)\\s?(?:c|f|celsius|fahrenheit)${E}|\\d\\s?(?:celsius|fahrenheit)${E}` },
    { kind: "temperature_controlled", ci: true, src: `${B}(?:set[\\s-]?point|set\\s+(?:at|to)|temp(?:erature|eratur|érature|eratura)?)\\s*(?:of|at|to|is|:|=)?\\s*[+\\-−–]?\\s?\\d{1,2}(?:[.,]\\d+)?\\s?[cf]${E}` },
  ],
  weak: [
    { kind: "dangerous_goods", ci: true, src: `${B}(?:dangerous|hazardous|haz-?mat)${E}` },
    { kind: "dangerous_goods", ci: false, src: `${B}(?:DGR?|HAZ|IMDG)${E}` },
    { kind: "dangerous_goods", ci: true, src: `${B}(?:gefahrgut|gefahrstoff|gefährlich)\\p{L}*` },
    { kind: "dangerous_goods", ci: true, src: `${B}gevaarlijke?${E}` },
    { kind: "dangerous_goods", ci: true, src: `${B}dangereu(?:x|se|ses)${E}` },
    { kind: "dangerous_goods", ci: true, src: `${B}(?:peligros|perigos)[oa]s?${E}` },
    { kind: "dangerous_goods", ci: false, src: "危险品|危险货物|危险化学品|危化品|危包" },
    { kind: "temperature_controlled", ci: true, src: `${B}(?:frozen|chilled|refrigerat(?:ed|ion)|temp(?:erature)?[\\s-]*control\\p{L}*|cold[\\s-]chain)${E}` },
    { kind: "temperature_controlled", ci: true, src: `${B}(?:(?:tief)?gekühlt|tiefkühl|gefroren|temperaturgeführt)\\p{L}*|${B}(?:kühlware|kühlgut|kühlkette)${E}` },
    { kind: "temperature_controlled", ci: true, src: `${B}(?:gekoeld|bevroren|diepvries)\\p{L}*` },
    { kind: "temperature_controlled", ci: true, src: `${B}(?:congel|surgel|r[ée]frig[ée]r)[ée]\\p{L}*|${B}(?:refrigerad|congelad|resfriad)[oa]s?${E}` },
    { kind: "temperature_controlled", ci: false, src: "冷冻|冷藏|冰鲜|冷链" },
  ],
  /** A negation directly before a weak marker (optionally "a"/"an"/"any" between), or a form answer
   *  directly after it ("DG: no"). Anything further away does not count. */
  negation: {
    before: `(?:${B}(?:not|non|no|kein|keine|keinen|keiner|nicht|geen|niet|pas|sin|sem|não|nao|ni)(?:[\\s-]+(?:a|an|any))?[\\s-]*|(?:非|不是|无|不含|不属于))$`,
    after: `^\\s*[:=]\\s*(?:no|none|nein|nee|non|não|nao|n|否|无)${E}`,
  },
} as const satisfies {
  strong: readonly { kind: HazardKind; ci: boolean; src: string }[];
  weak: readonly { kind: HazardKind; ci: boolean; src: string }[];
  negation: { before: string; after: string };
};

const compile = (src: string, ci: boolean) => new RegExp(src, ci ? "giu" : "gu");
const STRONG = HAZARD_LEXICON.strong.map((m) => ({ kind: m.kind, re: compile(m.src, m.ci) }));
const WEAK = HAZARD_LEXICON.weak.map((m) => ({ kind: m.kind, re: compile(m.src, m.ci) }));
const NEG_BEFORE = new RegExp(HAZARD_LEXICON.negation.before, "iu");
const NEG_AFTER = new RegExp(HAZARD_LEXICON.negation.after, "iu");
/** How far around a weak marker a negation may sit — enough for "not a ", never a whole clause. */
const NEG_WINDOW = 16;
const MAX_MARKERS = 10;
const MAX_MARKER_CHARS = 40;

export function scanCargoHazards(text: string): CargoHazards {
  const hits: { index: number; text: string; kind: HazardKind }[] = [];
  for (const { kind, re } of STRONG) for (const m of text.matchAll(re)) hits.push({ index: m.index, text: m[0], kind });
  for (const { kind, re } of WEAK) {
    for (const m of text.matchAll(re)) {
      const before = text.slice(Math.max(0, m.index - NEG_WINDOW), m.index);
      const after = text.slice(m.index + m[0].length, m.index + m[0].length + NEG_WINDOW);
      if (NEG_BEFORE.test(before) || NEG_AFTER.test(after)) continue;
      hits.push({ index: m.index, text: m[0], kind });
    }
  }
  hits.sort((a, b) => a.index - b.index);
  const markers = [...new Set(hits.map((h) => h.text.trim().slice(0, MAX_MARKER_CHARS)))].slice(0, MAX_MARKERS);
  return {
    dangerous_goods: hits.some((h) => h.kind === "dangerous_goods"),
    temperature_controlled: hits.some((h) => h.kind === "temperature_controlled"),
    markers,
  };
}

/** The pipeline scans what the customer wrote: subject and body. */
export function scanEmailHazards(email: { subject: string; body: string }): CargoHazards {
  return scanCargoHazards(`${email.subject}\n${email.body}`);
}
