/**
 * Hazard scan — a deterministic backstop under the model's dangerous_goods / temperature_controlled
 * facts (P1a close-out B1). The gate escalates special cargo when the model says so OR when this scan
 * of the email text finds a marker, so the model returning "unknown" on "UN3480, class 9" can no longer
 * quote it as general cargo. The scan can only make the gate stricter, never looser.
 *
 *  - STRONG markers (UN numbers, hazard classes, lithium batteries, reefer equipment, temperatures)
 *    always flag — no negation in the text can cancel them, except that a pure reefer LABEL word used as
 *    a form field ("Reefer: no", "Kühlcontainer: nein") is cancelled by a complete answer after it.
 *    UN numbers, class numbers, lithium batteries and temperatures are never cancelled.
 *  - WEAK markers (words like "dangerous goods", "hazardous", "frozen", in several languages) flag unless
 *    the occurrence itself is directly negated ("non-hazardous", "not classified as DG", "DG: no"). A
 *    denial elsewhere in the email cancels nothing but its own occurrence.
 *  - A form answer is complete only on the label's own line: no/none/n/n/a/… then at most one
 *    punctuation mark and the end of that line ("DG: no." — not "N.W. 500 kg", not "DG:\nNo. of drums").
 *
 * The text is NFKC-normalised first (full-width "ＵＮ３４８０" → "UN3480", "：" → ":", "℃" → "°C"; the
 * ordinal "º" becomes "o", so "3º C" is a floor, not a temperature). Latin markers use ASCII-only word
 * edges so a neighbouring CJK character ("油漆UN1263") never hides them. Every quantifier is bounded:
 * the scan is linear in the email length.
 *
 * The lexicon is INVENTED (docs/ASSUMPTIONS.md H14): any false positive on a clean email is a lexicon
 * bug; a missed marker falls back to the model's flag, as before.
 */

export interface CargoHazards {
  dangerous_goods: boolean;
  temperature_controlled: boolean;
  /** The flagging text fragments (normalised), in order of appearance, deduplicated. */
  markers: string[];
}

type HazardKind = "dangerous_goods" | "temperature_controlled";

/** ASCII-only word edges for Latin markers. */
const B = "(?<![A-Za-z0-9])";
const E = "(?![A-Za-z0-9])";
/** Between a label and its number: "UN No: 1263", "UN# 3480", "Class: 9". */
const SEP = "[\\s:#.\\-]{0,3}";
const NUM_CLASS = "[1-9](?:\\.[1-9])?";
const SIGN = "[+\\-−–]";
const TEMP = "\\d{1,2}(?:[.,]\\d{1,2})?";
/** Nouns after "class N" that mean a customer tier, not a hazard class ("a class 1 shipper"). */
const NOT_HAZARD_CLASS = "(?!\\s{0,2}(?:shippers?|customers?|clients?|accounts?|carriers?|members?|partners?|suppliers?|vendors?|service|seats?|tickets?|passengers?|kunden?|clientes?|klanten?)(?![A-Za-z]))";

/** Each pattern is compiled with the `u` flag (and `i` when `ci`). The single source of the lexicon. */
export const HAZARD_LEXICON = {
  strong: [
    // UN number: uppercase "UN", optional "No"/"Nr"/"number"/"#"/":" between, exactly 4 digits.
    { kind: "dangerous_goods", ci: false, src: `${B}UN${SEP}(?:(?:[Nn][Oo]|[Nn][Rr]|N°|[Nn]umber|[Nn]um)\\.?${SEP})?\\d{4}(?!\\d)` },
    // Hazard class n(.n): class / classe / clase / Klasse (Gefahrklasse, gevarenklasse, hazard class).
    { kind: "dangerous_goods", ci: true, src: `${B}(?:hazard\\s{1,2}|gefahr|gevaren?)?(?:class|classe|clase|klasse)${SEP}${NUM_CLASS}${E}${NOT_HAZARD_CLASS}` },
    // IMDG / IMO with a class number ("IMDG 3", "IMO class: 8"); uppercase acronyms only.
    { kind: "dangerous_goods", ci: false, src: `${B}(?:IMDG|IMO)${SEP}(?:(?:[Cc]lass|[Cc]lasse|[Cc]lase|[Kk]lasse|[Cc]ode)${SEP})?${NUM_CLASS}${E}` },
    // zh: 第9类, 9类危险品.
    { kind: "dangerous_goods", ci: false, src: `第\\s{0,2}${NUM_CLASS}\\s{0,2}类|${NUM_CLASS}\\s{0,2}类\\s{0,2}危` },
    // Lithium batteries (en/de/nl), "batteries au lithium" (fr/es/pt/it), Li-ion, zh. Cargo, not a
    // field label: no form answer cancels them ("Lithium batteries: N.W. 500 kg" is a weight).
    { kind: "dangerous_goods", ci: true, src: `${B}lithium\\p{L}{0,12}[\\s-]{0,3}(?:(?:ion|ionen|metal|metall|polymer)[\\s-]{0,3})?(?:batter|akku|accu|zelle|cell)\\p{L}{0,8}` },
    { kind: "dangerous_goods", ci: true, src: `${B}(?:batter\\p{L}{0,4}|bater[ií]as?|piles?|accumulateurs?)\\s{1,3}(?:au|de|ao|di)\\s{1,3}l[ií]t(?:hium|io)${E}` },
    { kind: "dangerous_goods", ci: true, src: `${B}li[\\s-]?ion${E}` },
    { kind: "dangerous_goods", ci: false, src: "锂电池|锂离子|锂金属" },
    // Reefer equipment and its names.
    { kind: "temperature_controlled", ci: true, label: true, src: `${B}reefers?${E}` },
    { kind: "temperature_controlled", ci: false, src: `${B}(?:20|40|45)\\s?['’′]?\\s?(?:RF|RH|RE|HR|REHC|REEFER)${E}` },
    { kind: "temperature_controlled", ci: false, src: `${B}(?:22|25|42|45)R\\d${E}` },
    { kind: "temperature_controlled", ci: true, label: true, src: `${B}(?:kühlcontainer|kuehlcontainer|koelcontainer|frigorifique)\\p{L}{0,4}|冷藏箱|冷柜|冷箱` },
    // Temperatures: a degree sign (° or the ring "˚" after NFKC), a degree word, a signed value ("-20C",
    // "+4C"; "-18ºC" reads "-18oC" after NFKC), a range ("2-8C"), or a set-point context ("keep at 5C").
    { kind: "temperature_controlled", ci: false, src: `${B}${SIGN}?${TEMP}\\s?(?:°|\\s?\\u030A)\\s?[CFcf](?![A-Za-z])` },
    { kind: "temperature_controlled", ci: true, src: `\\d\\s?(?:degrees?|deg\\.?|grad|graden|degr[ée]s|grados|graus)\\s?(?:c|f|celsius|fahrenheit)${E}|\\d\\s?(?:celsius|fahrenheit)${E}` },
    { kind: "temperature_controlled", ci: false, src: `${B}${SIGN}${TEMP}\\s?(?:[CFcf]|o\\s?[CF])${E}` },
    { kind: "temperature_controlled", ci: true, src: `${B}${TEMP}\\s?(?:-|–|~|to)\\s?${SIGN}?${TEMP}\\s?(?:°\\s?)?[cf]${E}` },
    {
      kind: "temperature_controlled",
      ci: true,
      src: `${B}(?:set[\\s-]?point|set\\s(?:at|to)|keep\\s(?:it\\s)?at|kept\\sat|stor(?:e|ed|age)\\sat|maintain(?:ed)?\\sat|carr(?:y|ied)\\sat|temp\\.?|temperature|temperatur|température|temperatura)\\s{0,3}(?:of|at|to|is|:|=)?\\s{0,3}${SIGN}?\\s?${TEMP}\\s?(?:°\\s?)?[cf]${E}`,
    },
  ],
  weak: [
    { kind: "dangerous_goods", ci: true, src: `${B}(?:dangerous|hazardous|haz-?mat)${E}` },
    // "DG" / "HAZ" only where they label cargo ("DG cargo", "(DG)", "DG:", "DG货物") — never initials or a company name.
    { kind: "dangerous_goods", ci: true, src: `${B}(?:dgr?|haz)(?=\\s{0,2}(?:[:=)]|(?:cargo|goods|shipment|container|items?|class|declaration|ladung|ware|lading|carga|mercanc)(?![A-Za-z])|货|品))` },
    { kind: "dangerous_goods", ci: false, src: `${B}IMDG${E}` },
    // Bare "IMO" only as a form field label ("IMO: yes"); "IMO: n/a" is answered below.
    { kind: "dangerous_goods", ci: false, src: `${B}IMO(?=\\s{0,2}[:=])` },
    { kind: "dangerous_goods", ci: true, src: `${B}(?:gefahrgut|gefahrstoff|gefährlich)\\p{L}{0,8}` },
    { kind: "dangerous_goods", ci: true, src: `${B}gevaarlijke?${E}` },
    { kind: "dangerous_goods", ci: true, src: `${B}dangereu(?:x|se|ses)${E}` },
    { kind: "dangerous_goods", ci: true, src: `${B}(?:peligros|perigos)[oa]s?${E}` },
    { kind: "dangerous_goods", ci: false, src: "危险品|危险货物|危险化学品|危化品|危包" },
    { kind: "temperature_controlled", ci: true, src: `${B}(?:frozen|chilled|refrigerat(?:ed|ion)|temp(?:erature)?[\\s-]{0,3}control\\p{L}{0,6}|cold[\\s-]chain)${E}` },
    { kind: "temperature_controlled", ci: true, src: `${B}(?:(?:tief)?gekühlt|tiefkühl|gefroren|temperaturgeführt)\\p{L}{0,8}|${B}(?:kühlware|kühlgut|kühlkette)${E}` },
    { kind: "temperature_controlled", ci: true, src: `${B}(?:gekoeld|bevroren|diepvries)\\p{L}{0,8}` },
    { kind: "temperature_controlled", ci: true, src: `${B}(?:congel|surgel|r[ée]frig[ée]r)[ée]\\p{L}{0,4}|${B}(?:refrigerad|congelad|resfriad)[oa]s?${E}` },
    { kind: "temperature_controlled", ci: false, src: "冷冻|冷藏|冰鲜|冷链" },
  ],
  negation: {
    /** Directly before a weak marker: a negation word, optionally a copula or "classified as" between
     *  ("isn't dangerous", "no es peligrosa", "not classified as dangerous goods"), or a zh negation. */
    before:
      "(?:(?<![A-Za-z])(?:not|non|no|isn['’]?t|aren['’]?t|wasn['’]?t|weren['’]?t|kein(?:e[nmrs]?)?|nicht|geen|niet|pas|sin|sem|não|nao|ni|ohne)" +
      "(?:[\\s-]{1,3}(?:a|an|any|is|are|es|son|é|são|ist|sind|est|classified\\s{1,2}as|considered(?:\\s{1,2}as)?|classed\\s{1,2}as|declared\\s{1,2}as|regarded\\s{1,2}as))?[\\s-]{0,3}" +
      "|(?:非|不是|无需|无须|不需要|不需|不用|不含|不属于|没有|无))$",
    /** Directly after it (the marker is a form field label): a COMPLETE answer on the label's own line —
     *  no / none / n / n/a / n.a. / false / nein / nee / non / não / 否 / 无, then at most one punctuation
     *  mark and the end of that line ("Dangerous goods: No", "Reefer - N/A", "危险品：无"). Not "DG: no
     *  idea", not an abbreviation ("N.W. 500 kg", "No. 18650"), not the next line ("DG:\nNo. of drums"). */
    after:
      "(?:[ \\t]{1,3}(?:goods|cargo|materials?|substances?|items?|shipment|containers?|güter|gut|ware|stoffen|goederen|lading|marchandises?|mati[eè]res?|mercanc[ií]as?|carga|货物))?" +
      "[ \\t]{0,3}[:=\\-\\u2010-\\u2015][ \\t]{0,3}(?:n\\/a|n\\.a\\.?|none|no|nein|nee|non|não|nao|false|n|否|无)(?=[ \\t]{0,3}[.,;:!?)\\]。]?[ \\t]{0,3}(?:$|[\\r\\n]))",
  },
} as const satisfies {
  /** `label`: a word that also serves as a form field label, so a complete answer after it cancels it. */
  strong: readonly { kind: HazardKind; ci: boolean; src: string; label?: boolean }[];
  weak: readonly { kind: HazardKind; ci: boolean; src: string }[];
  negation: { before: string; after: string };
};

const compile = (src: string, ci: boolean) => new RegExp(src, ci ? "giu" : "gu");
const STRONG = HAZARD_LEXICON.strong.map((m) => ({ kind: m.kind, re: compile(m.src, m.ci), label: "label" in m && m.label === true }));
const WEAK = HAZARD_LEXICON.weak.map((m) => ({ kind: m.kind, re: compile(m.src, m.ci) }));
const NEG_BEFORE = new RegExp(HAZARD_LEXICON.negation.before, "iu");
/** Sticky: tested at the marker's end on the full text, so "$" is the real end of the email. */
const NEG_AFTER = new RegExp(HAZARD_LEXICON.negation.after, "iuy");
/** How far back a negation may start — "not classified as " fits; a whole clause does not. */
const NEG_WINDOW = 28;
const MAX_MARKERS = 10;
const MAX_MARKER_CHARS = 40;

export function scanCargoHazards(raw: string): CargoHazards {
  const text = raw.normalize("NFKC");
  const hits: { index: number; text: string; kind: HazardKind }[] = [];
  /** A complete form answer right after this marker (it is a field label: "Reefer: no"). */
  const answered = (m: { index: number; 0: string }) => {
    NEG_AFTER.lastIndex = m.index + m[0].length;
    return NEG_AFTER.test(text);
  };
  for (const { kind, re, label } of STRONG) {
    for (const m of text.matchAll(re)) if (!(label && answered(m))) hits.push({ index: m.index, text: m[0], kind });
  }
  for (const { kind, re } of WEAK) {
    for (const m of text.matchAll(re)) {
      // One extra leading character so a negation word cut by the window still sees its word edge.
      const before = text.slice(Math.max(0, m.index - NEG_WINDOW - 1), m.index);
      if (NEG_BEFORE.test(before) || answered(m)) continue;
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
