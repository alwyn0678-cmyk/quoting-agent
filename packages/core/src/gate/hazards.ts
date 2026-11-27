/**
 * Hazard scan — a deterministic backstop under the model's dangerous_goods / temperature_controlled
 * facts (P1a close-out B1). The gate escalates special cargo when the model says so OR when this scan
 * of the email text finds a marker, so the model returning "unknown" on "UN3480, class 9" can no longer
 * quote it as general cargo. The scan can only make the gate stricter, never looser.
 *
 *  - STRONG markers (UN numbers, hazard classes, ADR, lithium batteries, reefer equipment, temperatures)
 *    always flag — no negation in the text can cancel them, except that a pure LABEL word used as a form
 *    field ("ADR: no", "Reefer: no", "Kühlcontainer: nein") is cancelled by a complete answer after it,
 *    and the compound "non-ADR" is not ADR.
 *    UN numbers, class numbers, lithium batteries and temperatures are never cancelled.
 *  - WEAK markers (words like "dangerous goods", "hazardous", "frozen", in several languages) flag unless
 *    the occurrence itself is directly negated ("non-hazardous", "not classified as DG", "DG: no"). A
 *    denial elsewhere in the email cancels nothing but its own occurrence.
 *  - A form answer is complete only on the label's own line: no/none/n/n/a/… then at most one
 *    punctuation mark and the end of that line ("DG: no." — not "N.W. 500 kg", not "DG:\nNo. of drums").
 *
 * The text is prepared first (scanText): invisible format characters (zero-width space, soft hyphen,
 * word joiner — Unicode Cf) are removed, then it is NFKC-normalised (full-width "ＵＮ３４８０" → "UN3480",
 * "：" → ":", "℃" → "°C"; the ordinal "º" becomes "o", so "3º C" is a floor while "4ºC" is a
 * temperature), Cyrillic/Greek letters that look Latin are mapped to Latin ("rеefer" with a Cyrillic е),
 * and an ambient storage ceiling ("store below 30°C") is blanked. Latin markers use ASCII-only word edges
 * so a neighbouring CJK character ("油漆UN1263") never hides them. Every quantifier is bounded: the scan
 * is linear in the email length.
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
/** Hyphen-like characters inside a character class: ASCII hyphen, U+2010–U+2015 (‐ ‑ ‒ – — ―), minus. */
const DASH = "\\-\\u2010-\\u2015\\u2212";
/** Between a label and its number: "UN No: 1263", "UN# 3480", "UN–3480", "Class: 9". */
const SEP = `[\\s:#.${DASH}]{0,3}`;
const NUM_CLASS = "[1-9](?:\\.[1-9])?";
const SIGN = `[+${DASH}]`;
const TEMP = "\\d{1,2}(?:[.,]\\d{1,2})?";
/** Nouns after "class N" that mean a customer tier, not a hazard class ("a class 1 shipper"). */
const NOT_HAZARD_CLASS = "(?!\\s{0,2}(?:shippers?|customers?|clients?|accounts?|carriers?|members?|partners?|suppliers?|vendors?|service|seats?|tickets?|passengers?|kunden?|clientes?|klanten?)(?![A-Za-z]))";
/** Left edge of a container code: a word edge, or a count glued on with "x" ("2x40RH", "1X40HR"). */
const CODE_EDGE = `(?:(?<=\\d\\s{0,2}[xX×]\\s{0,2})|${B})`;
/** A capitalised address label before a number range ("Room 12-14F", "Units 3-5C") — not a temperature. */
const NOT_ADDRESS = "(?<!(?:Rooms?|ROOMS?|Units?|UNITS?|Suites?|SUITES?|Floors?|FLOORS?|Flats?|FLATS?|Apt\\.?|APT\\.?|Blocks?|BLOCKS?|Levels?|LEVELS?|Bldg\\.?|BLDG\\.?|Buildings?|BUILDINGS?)\\s{1,2})";
/** "dangerous" / "hazardous" about something other than cargo ("dangerous to wait", "hazardous weather"). */
const NOT_CARGO_HAZARD = "(?!\\s{1,2}(?:to\\s{1,2}(?:wait|delay|assume|rely|ignore|guess|postpone|leave)|weather|roads?|driving|situations?)(?![A-Za-z]))";
/** The compound "non-ADR" ("non ADR", "Nicht-ADR", "niet-ADR") names goods outside ADR — a term, not a
 *  sentence negation, so it is the one prefix that keeps the strong ADR marker from flagging. */
const NOT_NON_ADR = `(?<!(?<![A-Za-z])(?:non|Non|NON|nicht|Nicht|NICHT|niet|Niet|NIET)[\\s${DASH}]?)`;
/** "frozen" said of prices ("rates are frozen until 31 Dec", "price frozen"), not cargo. */
const NOT_FROZEN_PRICE = `(?<!(?:rates?|prices?|pricing|tariffs?|costs?|fees?|budgets?)[\\s${DASH}]{1,2}(?:(?:are|is|remain|remains|stay|stays|were|was|will\\s{1,2}be|ha(?:ve|s)\\s{1,2}been|been|be)\\s{1,2})?)`;

/** Each pattern is compiled with the `u` flag (and `i` when `ci`). The single source of the lexicon. */
export const HAZARD_LEXICON = {
  strong: [
    // UN number: "UN" / "U.N." (also "ONU", fr/es/pt; title-case "Un 3480"; lower-case only glued,
    // "un3480"), an optional "No"/"Nr"/"n°"/"number"/"Nummer"/"número"/"编号"/"#"/":" between, exactly 4 digits.
    {
      kind: "dangerous_goods",
      ci: false,
      src: `${B}(?:UN|U\\.N\\.?|ONU|Un|un(?=\\d))${SEP}(?:(?:[Nn][Oo]|[Nn][Rr]|[Nn]°|[Nn]umber|[Nn]ummer|[Nn]um|[Nn][úu]mero|[Nn]uméro|编号)\\.?${SEP})?\\d{4}(?!\\d)`,
    },
    // Hazard class n(.n): class / classe / clase / Klasse (Gefahrklasse, Gefahrenklasse, gevarenklasse,
    // hazard class), "classe de danger" (fr), "clase de peligro/riesgo" (es), "classe de risco" (pt).
    {
      kind: "dangerous_goods",
      ci: true,
      src: `${B}(?:hazard\\s{1,2}|gefahr(?:en|gut)?|gevaren?)?(?:class|classe|clase|klasse)(?:\\s{1,2}d[eio]\\s{1,2}(?:danger|peligro|riesgo|risco|perigo|pericolo))?${SEP}${NUM_CLASS}${E}${NOT_HAZARD_CLASS}`,
    },
    // IMDG / IMO with a class number ("IMDG 3", "IMO class: 8"); uppercase acronyms only.
    { kind: "dangerous_goods", ci: false, src: `${B}(?:IMDG|IMO)${SEP}(?:(?:[Cc]lass|[Cc]lasse|[Cc]lase|[Kk]lasse|[Cc]ode)${SEP})?${NUM_CLASS}${E}` },
    // ADR, the European agreement on dangerous goods by road: "ADR", "ADR goods", "ADR-Gut", "ADR Klasse 3",
    // "marchandises ADR". The uppercase acronym only ("Adr." is the German "Adresse"). A form label too:
    // "ADR: no" / "ADR: nein" is answered, and "non-ADR" is not ADR (NOT_NON_ADR).
    { kind: "dangerous_goods", ci: false, label: true, src: `${NOT_NON_ADR}${B}ADR${E}` },
    // zh: 第9类, 9类危险品.
    { kind: "dangerous_goods", ci: false, src: `第\\s{0,2}${NUM_CLASS}\\s{0,2}类|${NUM_CLASS}\\s{0,2}类\\s{0,2}危` },
    // Lithium batteries (en/de/nl; also lithium iron phosphate), "batteries au lithium" (fr/es/pt/it),
    // Li-ion / lithium-ion, LiFePO4, LiPo batteries, zh. Cargo, not a field label: no form answer cancels
    // them ("Lithium batteries: N.W. 500 kg" is a weight).
    {
      kind: "dangerous_goods",
      ci: true,
      src: `${B}lithium\\p{L}{0,12}[\\s${DASH}]{0,3}(?:(?:ion|ionen|metal|metall|polymer|iron[\\s${DASH}]{0,3}phosphate|eisenphosphat)[\\s${DASH}]{0,3})?(?:batter|akku|accu|zelle|cell)\\p{L}{0,8}`,
    },
    { kind: "dangerous_goods", ci: true, src: `${B}(?:batter\\p{L}{0,4}|bater[ií]as?|piles?|accumulateurs?)\\s{1,3}(?:au|de|ao|di)\\s{1,3}l[ií]t(?:hium|io)${E}` },
    {
      kind: "dangerous_goods",
      ci: true,
      src:
        `${B}li[\\s${DASH}]?ion${E}|${B}lithium[\\s${DASH}]{0,2}ion(?:en)?${E}(?![\\s${DASH}]{0,3}(?:batter|akku|accu|zelle|cell))|${B}lifepo4${E}|` +
        `${B}li[\\s${DASH}]?po(?:ly(?:mer)?)?[\\s${DASH}]{0,3}(?:batter|akku|accu|zelle|cell|pack)\\p{L}{0,8}`,
    },
    { kind: "dangerous_goods", ci: false, src: "锂电池|锂离子|锂金属" },
    // Reefer equipment and its names.
    { kind: "temperature_controlled", ci: true, label: true, src: `${B}reefers?${E}` },
    { kind: "temperature_controlled", ci: false, src: `${CODE_EDGE}(?:20|40|45)\\s?['’′]?\\s?(?:RF|RH|RE|HR|RQ|REHC|REEFER)${E}` },
    { kind: "temperature_controlled", ci: false, src: `${CODE_EDGE}(?:22|25|42|45)R\\d${E}` },
    // Reefer container names. A bare 冷柜 / frigorífico is also a household freezer / fridge, so those
    // need container context ("40尺冷柜", "contenedor frigorífico").
    {
      kind: "temperature_controlled",
      ci: true,
      label: true,
      src:
        `${B}(?:k(?:ü|ue)hl|koel)[\\s${DASH}]?container\\p{L}{0,4}|${B}frigorifique\\p{L}{0,4}|` +
        `${B}(?:contenedor|contentor|cont[eê]iner|container|conteneur)(?:e?s)?\\s{1,3}frigor[ií]fic[oa]s?${E}|` +
        `冷藏箱|冷藏集装箱|冷箱|(?:20|40|45)\\s{0,2}(?:尺|英尺|['’′])?\\s{0,2}冷柜`,
    },
    // Temperatures: a degree sign (° or the ring "˚" after NFKC), a degree word ("5 degrees C"; a signed
    // value with a degree word: "-18 Grad", "minus 18 degrees"), a signed value ("-20C", "+4C"; "-18ºC"
    // reads "-18oC" after NFKC), an ordinal glued to C ("4ºC"), a range ("2-8C"), or a set-point context.
    { kind: "temperature_controlled", ci: false, src: `${B}${SIGN}?${TEMP}\\s?(?:°|\\s?\\u030A)\\s?[CFcf](?![A-Za-z])` },
    {
      kind: "temperature_controlled",
      ci: true,
      src:
        `\\d\\s?(?:degrees?|deg\\.?|grad|graden|degr[ée]s|grados|graus)\\s?(?:c|f|celsius|fahrenheit)${E}|\\d\\s?(?:celsius|fahrenheit)${E}|` +
        `${B}(?:${SIGN}\\s?|(?:minus|plus|moins|menos|mais)\\s{1,2})${TEMP}\\s?(?:degrees?|grad|graden|degr[ée]s|grados|graus)${E}`,
    },
    { kind: "temperature_controlled", ci: false, src: `${B}${SIGN}${TEMP}\\s?(?:[CFcf]|o\\s?[CF])${E}` },
    { kind: "temperature_controlled", ci: false, src: `${B}${TEMP}oC${E}` },
    { kind: "temperature_controlled", ci: false, src: `${NOT_ADDRESS}${B}${TEMP}\\s?(?:[${DASH}~]|[Tt][Oo])\\s?${SIGN}?${TEMP}\\s?(?:°\\s?)?[CFcf]${E}` },
    {
      kind: "temperature_controlled",
      ci: true,
      src: `${B}(?:set[\\s-]?point|set\\s(?:at|to)|keep\\s(?:it\\s)?at|kept\\sat|stor(?:e|ed|age)\\sat|maintain(?:ed)?\\sat|carr(?:y|ied)\\sat|temp\\.?|temperature|temperatur|température|temperatura)\\s{0,3}(?:of|at|to|is|:|=)?\\s{0,3}${SIGN}?\\s?${TEMP}\\s?(?:°\\s?)?[cf]${E}`,
    },
    // A set point is a temperature even without a unit ("set point -18", "setpoint +5").
    { kind: "temperature_controlled", ci: true, src: `${B}set[\\s-]?point\\s{0,3}(?:of|at|to|is|:|=)?\\s{0,3}${SIGN}?\\s?${TEMP}${E}` },
  ],
  weak: [
    { kind: "dangerous_goods", ci: true, src: `${B}(?:dangerous|hazardous|haz-?mat)${E}${NOT_CARGO_HAZARD}` },
    // "DG" / "HAZ" only where they label cargo ("DG cargo", "(DG)", "DG:", "DG货物", "cargo is DG.") —
    // never initials or a company name.
    {
      kind: "dangerous_goods",
      ci: true,
      src:
        `${B}(?:dgr?|haz)(?=\\s{0,2}(?:[:=)]|(?:cargo|goods|shipment|container|items?|class|declaration|ladung|ware|lading|carga|mercanc)(?![A-Za-z])|货|品))|` +
        `(?<=${B}(?:is|are)\\s{1,2})(?:dgr?|haz)${E}`,
    },
    { kind: "dangerous_goods", ci: false, src: `${B}IMDG${E}` },
    // Bare "IMO" only as a form field label ("IMO: yes"); "IMO: n/a" is answered below; "IMO: 9321483"
    // is a ship's 7-digit IMO number.
    { kind: "dangerous_goods", ci: false, src: `${B}IMO(?=\\s{0,2}[:=])(?!\\s{0,2}[:=]\\s{0,3}(?:[Nn][Oo]\\.?\\s{0,2})?\\d{7}(?!\\d))` },
    { kind: "dangerous_goods", ci: true, src: `${B}(?:gefahrg[uü]t|gefahrstoff|gefährlich)\\p{L}{0,8}` },
    { kind: "dangerous_goods", ci: true, src: `${B}gevaarlijke?${E}` },
    { kind: "dangerous_goods", ci: true, src: `${B}dangereu(?:x|se|ses)${E}` },
    { kind: "dangerous_goods", ci: true, src: `${B}(?:peligros|perigos)[oa]s?${E}` },
    { kind: "dangerous_goods", ci: false, src: "危险品|危险货物|危险化学品|危化品|危包" },
    { kind: "temperature_controlled", ci: true, src: `${B}${NOT_FROZEN_PRICE}frozen${E}` },
    // "refrigeration" alone ("requires refrigeration"), not the equipment ("refrigeration compressors").
    {
      kind: "temperature_controlled",
      ci: true,
      src:
        `${B}(?:chilled|refrigerated|temp(?:erature)?[\\s-]{0,3}control\\p{L}{0,6}|cold[\\s-]chain)${E}|` +
        `${B}refrigeration${E}(?!\\s{1,2}(?:equipment|compressors?|units?|parts?|spares?|systems?|machines?|machinery|plants?|appliances?|components?|technology|engineering|industry|products?)(?![A-Za-z]))`,
    },
    // de; not the appliances (Tiefkühltruhe, -schrank, -gerät).
    { kind: "temperature_controlled", ci: true, src: `${B}(?:(?:tief)?gekühlt|tiefkühl(?!truhe|schr[aä]nk|ger[aä]t)|gefroren|temperaturgeführt)\\p{L}{0,8}|${B}(?:kühlware|kühlgut|kühlkette)${E}` },
    { kind: "temperature_controlled", ci: true, src: `${B}(?:gekoeld|bevroren|diepvries)\\p{L}{0,8}` },
    { kind: "temperature_controlled", ci: true, src: `${B}(?:congel|surgel|r[ée]frig[ée]r)[ée]\\p{L}{0,4}|${B}(?:refrigerad|congelad|resfriad)[oa]s?${E}` },
    // zh; not 冷冻机 / 冷冻设备 (refrigerating machinery).
    { kind: "temperature_controlled", ci: false, src: "冷冻(?!机|设备)|冷藏|冰鲜|冷链" },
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
  /** An ambient storage CEILING of 30 °C / 86 °F or more ("store below 30°C", "max. 35 °C", "低于30°C")
   *  is general-cargo handling, not a set-point: blanked before scanning. A lower or signed ceiling
   *  ("below 8°C", "below -18°C") stays a temperature marker. */
  ambient:
    `${B}(?:below|under|not\\s(?:above|exceeding|over)|max(?:imum|\\.)?|up\\sto|unter|onder|beneden|sous|en\\sdessous\\sde|por\\sdebajo\\sde|abaixo\\sde|<|≤)\\s{0,3}` +
    "(?:[3-9]\\d(?:[.,]\\d{1,2})?\\s?(?:°|\\s?\\u030A)\\s?C|(?:8[6-9]|9\\d)(?:[.,]\\d{1,2})?\\s?(?:°|\\s?\\u030A)\\s?F)(?![A-Za-z])|(?:低于|不超过|不高于)\\s{0,2}[3-9]\\d\\s?°\\s?C",
} as const satisfies {
  /** `label`: a word that also serves as a form field label, so a complete answer after it cancels it. */
  strong: readonly { kind: HazardKind; ci: boolean; src: string; label?: boolean }[];
  weak: readonly { kind: HazardKind; ci: boolean; src: string }[];
  negation: { before: string; after: string };
  ambient: string;
};

const compile = (src: string, ci: boolean) => new RegExp(src, ci ? "giu" : "gu");
const STRONG = HAZARD_LEXICON.strong.map((m) => ({ kind: m.kind, re: compile(m.src, m.ci), label: "label" in m && m.label === true }));
const WEAK = HAZARD_LEXICON.weak.map((m) => ({ kind: m.kind, re: compile(m.src, m.ci) }));
const NEG_BEFORE = new RegExp(HAZARD_LEXICON.negation.before, "iu");
/** Sticky: tested at the marker's end on the full text, so "$" is the real end of the email. */
const NEG_AFTER = new RegExp(HAZARD_LEXICON.negation.after, "iuy");
const AMBIENT = compile(HAZARD_LEXICON.ambient, true);
/** How far back a negation may start — "not classified as " fits; a whole clause does not. */
const NEG_WINDOW = 28;
const MAX_MARKERS = 10;
const MAX_MARKER_CHARS = 40;

/** Cyrillic and Greek letters drawn like Latin ones, mapped to Latin for the scan only. */
const LOOKALIKES: Readonly<Record<string, string>> = {
  а: "a", е: "e", о: "o", р: "p", с: "c", у: "y", х: "x", і: "i", ј: "j", ѕ: "s", ԁ: "d", һ: "h", ӏ: "l", к: "k",
  А: "A", В: "B", Е: "E", К: "K", М: "M", Н: "H", О: "O", Р: "P", С: "C", Т: "T", У: "Y", Х: "X", І: "I", Ј: "J", Ѕ: "S",
  Α: "A", Β: "B", Ε: "E", Ζ: "Z", Η: "H", Ι: "I", Κ: "K", Μ: "M", Ν: "N", Ο: "O", Ρ: "P", Τ: "T", Υ: "Y", Χ: "X",
  α: "a", ο: "o", ι: "i", κ: "k", ν: "v", ρ: "p", υ: "u", χ: "x",
};
const LOOKALIKE = new RegExp(`[${Object.keys(LOOKALIKES).join("")}]`, "gu");

/** The text the lexicon runs on (see the module header). Same-length replacements except the Cf strip. */
function scanText(raw: string): string {
  return raw
    .replace(/\p{Cf}/gu, "")
    .normalize("NFKC")
    .replace(LOOKALIKE, (c) => LOOKALIKES[c] ?? c)
    .replace(AMBIENT, (m) => " ".repeat(m.length));
}

export function scanCargoHazards(raw: string): CargoHazards {
  const text = scanText(raw);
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
