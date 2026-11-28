import { afterEach, describe, expect, it } from "vitest";
import { installUnlocodePorts } from "../../../core/src/places/locodes.js";
import { parseDecimal, parseMoney, parsePercent, statesAmount, type NumberLocale } from "./number.js";
import { currencyIn, pickCurrency } from "./currency.js";
import { parseDate } from "./date.js";
import { bandsFromUpperBounds, parseRange, sharedEndpoints } from "./range.js";
import { resolvePlace, unverifiedPlaces, type PlaceContext } from "./place.js";
import { parseEquipment } from "./equipment.js";
import { splitCell } from "./split.js";
import { valueState } from "./token.js";

/** P2a A3: the pure parsers. Every example is the research's (docs/research/rate-sheet-ingestion.md);
 *  nothing is guessed — the locale, the date order, the tokens and the aliases are declared. */

const EN: NumberLocale = { decimal: ".", thousands: ",", strip: [] };
const DE: NumberLocale = { decimal: ",", thousands: ".", strip: [] };
const val = <T>(r: { ok: true; value: T } | { ok: false; code: string }) => (r.ok ? r.value : `ERR ${r.code}`);

describe("money and decimals in a declared locale (M4, M5)", () => {
  it("'USD 10,000' (ONE-FAK), '1.850,00' (G11), '0,55' (UZ-GCR), '30,57' (WGR)", () => {
    expect(val(parseMoney("USD 10,000", { ...EN, three_digit_group: "thousands" }))).toEqual({ amount: "10000", currency: "USD" });
    expect(val(parseMoney("1.850,00", DE))).toEqual({ amount: "1850.00", currency: null });
    expect(val(parseDecimal("0,55", DE))).toBe("0.55");
    expect(val(parseDecimal("30,57", DE))).toBe("30.57");
  });
  it("the confusable pair is never read the other locale's way: '1.850,00' is not English; '2,950' reads as declared", () => {
    expect(val(parseDecimal("1.850,00", EN))).toBe("ERR INGEST_UNPARSEABLE_CELL");
    expect(val(parseDecimal("2,950", { ...EN, three_digit_group: "thousands" }))).toBe("2950");
    expect(val(parseDecimal("2,950", { ...DE, three_digit_group: "decimal" }))).toBe("2.950");
  });
  it("a currency may lead or trail, as a code or €/£; unsupported codes and leftovers are unparseable", () => {
    expect(val(parseMoney("2.950,00 EUR", DE))).toEqual({ amount: "2950.00", currency: "EUR" });
    expect(val(parseMoney("€ 30,57", DE))).toEqual({ amount: "30.57", currency: "EUR" });
    expect(val(parseMoney("AUD 65", EN))).toBe("ERR INGEST_UNPARSEABLE_CELL");
    expect(val(parseMoney("65 USD/cbm", EN))).toBe("ERR INGEST_UNPARSEABLE_CELL");
    expect(val(parseMoney("USD -10", EN))).toBe("ERR INGEST_UNPARSEABLE_CELL");
  });
  it("declared strip tokens go, space thousands (incl. no-break space) read, bad grouping does not", () => {
    expect(val(parseDecimal("12 500,00", { decimal: ",", thousands: " ", strip: [] }))).toBe("12500.00");
    expect(val(parseDecimal("12 500", { decimal: ",", thousands: " ", strip: [] }))).toBe("12500");
    expect(val(parseDecimal("EUR 12", { ...EN, strip: ["EUR"] }))).toBe("12");
    expect(val(parseDecimal("10,00", EN))).toBe("ERR INGEST_UNPARSEABLE_CELL");
    expect(val(parseDecimal("", EN))).toBe("ERR INGEST_UNPARSEABLE_CELL");
  });
  it("a stored number ignores the locale; float noise beyond Excel's 15 digits is dropped; > 8 decimals is refused", () => {
    expect(val(parseDecimal("30.57", DE, "number"))).toBe("30.57");
    expect(val(parseDecimal("30.570000000000001", DE, "number"))).toBe("30.57");
    expect(val(parseDecimal("2950", DE, "number"))).toBe("2950");
    expect(val(parseDecimal("0.123456789", EN, "number"))).toBe("ERR INGEST_UNPARSEABLE_CELL");
    expect(val(parseDecimal("1e+21", EN, "number"))).toBe("ERR INGEST_UNPARSEABLE_CELL");
  });
  it("a note states an amount when a currency or a percentage sits next to a number", () => {
    expect(statesAmount("*** ab 15.01. GRI USD 300/TEU – nicht enthalten ***")).toBe(true);
    expect(statesAmount("Dieselzuschlag aktuell bei 9%")).toBe(true);
    expect(statesAmount("je Palette 25 kg zusätzliches Gewicht")).toBe(false);
    expect(statesAmount("zzgl. Dieselzuschlag gemäß Floater")).toBe(false);
  });
});

describe("currency: found in text, and the cell > column > header > default precedence", () => {
  it("'Währung: USD' (G03), 'rates in EUR' (UZ), 'THC ZAR' (G10); none or two is not a currency", () => {
    expect(val(currencyIn("Währung: USD"))).toBe("USD");
    expect(val(currencyIn("rates in EUR"))).toBe("EUR");
    expect(val(currencyIn("THC ZAR"))).toBe("ZAR");
    expect(val(currencyIn("Port of loading"))).toBe("ERR INGEST_CURRENCY_MISSING");
    expect(val(currencyIn("USD or EUR"))).toBe("ERR INGEST_CURRENCY_CONFLICT");
  });
  it("the most specific source decides; specific sources that disagree are a conflict; the default only fills in", () => {
    expect(val(pickCurrency({ cell: "USD", header: "USD", default: "EUR" }))).toEqual({ currency: "USD", from: "cell" });
    expect(val(pickCurrency({ header: "ZAR", default: "USD" }))).toEqual({ currency: "ZAR", from: "header" });
    expect(val(pickCurrency({ default: "EUR" }))).toEqual({ currency: "EUR", from: "default" });
    expect(val(pickCurrency({ cell: "USD", column: "EUR" }))).toBe("ERR INGEST_CURRENCY_CONFLICT");
    expect(val(pickCurrency({}))).toBe("ERR INGEST_CURRENCY_MISSING");
  });
});

describe("dates: declared orders and Excel serials; an undeclared order is never guessed (M8)", () => {
  it("'31.12.2022' and '31.01.2027' as DMY, Excel serial 44562 (RIEGE) as 2022-01-01, a date-typed cell as stored", () => {
    expect(val(parseDate("31.12.2022", ["DMY", "excel_serial"]))).toBe("2022-12-31");
    expect(val(parseDate("31.01.2027", ["DMY"]))).toBe("2027-01-31");
    expect(val(parseDate("44562", ["DMY", "excel_serial"], "number"))).toBe("2022-01-01");
    expect(val(parseDate("2027-01-31", [], "date"))).toBe("2027-01-31");
  });
  it("'01/12/2026' needs a declared order (G06): undeclared is INGEST_DATE_ORDER_UNDECLARED, MDY reads 12 January", () => {
    expect(val(parseDate("01/12/2026", []))).toBe("ERR INGEST_DATE_ORDER_UNDECLARED");
    expect(val(parseDate("01/12/2026", ["excel_serial"]))).toBe("ERR INGEST_DATE_ORDER_UNDECLARED");
    expect(val(parseDate("01/12/2026", ["MDY"]))).toBe("2026-01-12");
    expect(val(parseDate("44562", ["DMY"], "number"))).toBe("ERR INGEST_DATE_ORDER_UNDECLARED");
  });
  it("month names need no order: '01-Dec-2026' (G02), '1st January 2026' (ONE-FAK); ISO is always read", () => {
    expect(val(parseDate("01-Dec-2026", []))).toBe("2026-12-01");
    expect(val(parseDate("1st January 2026", []))).toBe("2026-01-01");
    expect(val(parseDate("2026-12-01", []))).toBe("2026-12-01");
  });
  it("not a real date, a two-digit year, a serial outside 2000–2099 (123456789 too — never a RangeError) or with a time part is unparseable", () => {
    const bad = [
      ["31.02.2027", undefined], ["31.12.26", undefined], ["2950", "number"], ["46388.5", "number"],
      ["valid till Until Further Notice", undefined],
      ["123456789", "number"], ["123456789", undefined], ["99999999999999999999", "number"], ["36525", "number"], ["73051", "number"],
    ] as const;
    for (const [t, typed] of bad) {
      expect(val(parseDate(t, ["DMY", "excel_serial"], typed))).toBe("ERR INGEST_UNPARSEABLE_CELL");
    }
    const edges = [val(parseDate("36526", ["excel_serial"], "number")), val(parseDate("73050", ["excel_serial"], "number"))];
    expect(edges).toEqual(["2000-01-01", "2099-12-31"]);
  });
});

describe("ranges and bands (M11, M15)", () => {
  it("'45-99' (UZ), '+ 45 kg' (UZ), 'bis 50' (WGR), '1000+' (G06), '20-25CBM' (VGL)", () => {
    expect(val(parseRange("45-99", EN))).toEqual({ from: "45", to: "99" });
    expect(val(parseRange("45–99 kg", EN))).toEqual({ from: "45", to: "99" });
    expect(val(parseRange("+ 45 kg", EN))).toEqual({ from: "45", to: null });
    expect(val(parseRange("bis 50", EN))).toEqual({ from: null, to: "50" });
    expect(val(parseRange("1000+", EN))).toEqual({ from: "1000", to: null });
    expect(val(parseRange("20-25CBM", EN))).toEqual({ from: "20", to: "25" });
    expect(val(parseRange("bis 1.000 kg", { ...DE, three_digit_group: "thousands" }))).toEqual({ from: null, to: "1000" });
  });
  it("a bare number is read only as the caller declares (an upper bound in a 'bis kg' column); reversed or wordy text is not a range", () => {
    expect(val(parseRange("30", EN, "upto"))).toEqual({ from: null, to: "30" });
    expect(val(parseRange("30", EN))).toBe("ERR INGEST_UNPARSEABLE_CELL");
    expect(val(parseRange("99-45", EN))).toBe("ERR INGEST_UNPARSEABLE_CELL");
    expect(val(parseRange("Zone 1", EN))).toBe("ERR INGEST_UNPARSEABLE_CELL");
  });
  it("ranges sharing an endpoint are named: VGL '20-25CBM' then '25-30CBM'; adjoining ranges are fine", () => {
    const vgl = [{ from: "20", to: "25" }, { from: "25", to: "30" }];
    expect(sharedEndpoints(vgl)).toEqual([[0, 1]]);
    expect(sharedEndpoints([{ from: "45", to: "99" }, { from: "100", to: "299" }, { from: "300", to: null }])).toEqual([]);
  });
  it("upper bounds only (WGR, G07 'bis kg') become contiguous whole-kg bands from 0", () => {
    expect(val(bandsFromUpperBounds(["30", "50", "75", "100"]))).toEqual([
      { from: "0", to: "30" }, { from: "31", to: "50" }, { from: "51", to: "75" }, { from: "76", to: "100" },
    ]);
    expect(val(bandsFromUpperBounds(["50", "50"]))).toBe("ERR INGEST_UNPARSEABLE_CELL");
    expect(val(bandsFromUpperBounds(["30", "50.5"]))).toBe("ERR INGEST_UNPARSEABLE_CELL");
  });
});

describe("places: LOCODE, IATA, alias, group, zone — no fuzzy match (M9, M16)", () => {
  const port: PlaceContext = {
    kind: "port", stripMarkers: "[*†]|\\(\\d+\\)",
    aliases: { "China Main Ports": { group: "CN_MAIN" }, "Hamburg Hafen": "DEHAM", "Ekaterenburg": "SVX" },
    groups: { CN_MAIN: ["CNSHA", "CNNGB", "CNSZX"] },
  };
  it("a LOCODE as written, a declared alias, a port's canonical name, a group with its footnote marker stripped", () => {
    expect(val(resolvePlace("CNSHA", port))).toEqual({ unlocode: "CNSHA" });
    expect(val(resolvePlace(" hamburg  hafen ", port))).toEqual({ unlocode: "DEHAM" });
    expect(val(resolvePlace("Ningbo*", port))).toEqual({ unlocode: "CNNGB" });
    expect(val(resolvePlace("China Main Ports (1)", port))).toEqual({ group: "CN_MAIN" });
    expect(val(resolvePlace("CN", port))).toEqual({ country: "CN" });
  });
  it("a typo, a lower-case code, an alias to a code of the wrong kind or an undeclared group is INGEST_UNKNOWN_PLACE", () => {
    for (const t of ["Hamburgg", "cnsha", "Ekaterenburg", "Tokio", ""]) expect(val(resolvePlace(t, port))).toBe("ERR INGEST_UNKNOWN_PLACE");
    expect(val(resolvePlace("Asia", { ...port, aliases: { Asia: { group: "ASIA" } } }))).toBe("ERR INGEST_UNKNOWN_PLACE");
  });
  it("airports: a listed IATA code; an unlisted code cannot be quoted and is unknown; a city alias must be declared", () => {
    const air: PlaceContext = { kind: "airport", aliases: { Tokio: "NRT" }, groups: {} };
    expect(val(resolvePlace("LHR", air))).toEqual({ iata: "LHR" });
    expect(val(resolvePlace("Tokio", air))).toEqual({ iata: "NRT" });
    expect(val(resolvePlace("VKO", air))).toBe("ERR INGEST_UNKNOWN_PLACE");
    expect(val(resolvePlace("CNSHA", air))).toBe("ERR INGEST_UNKNOWN_PLACE");
  });
  it("zones: a zone id of the tariff's zone tables, or an alias to one", () => {
    const zone: PlaceContext = { kind: "zone", aliases: { "Zone 1": "EK-DE-1" }, groups: {}, zones: new Set(["EK-DE-1", "EK-HH"]) };
    expect(val(resolvePlace("EK-HH", zone))).toEqual({ zone: "EK-HH" });
    expect(val(resolvePlace("Zone 1", zone))).toEqual({ zone: "EK-DE-1" });
    expect(val(resolvePlace("Zone 9", zone))).toBe("ERR INGEST_UNKNOWN_PLACE");
  });
});

describe("a port code as written is checked against the curated and the UN/LOCODE lists (C5)", () => {
  const port: PlaceContext = { kind: "port", aliases: { "Hamburg Hafen": "DEHAM" }, groups: { CN_MAIN: ["CNSHA", "CNNGB"] } };
  /** Codes and names as scripts/gen-unlocode-ports.ts writes them; the suite never reads the downloaded list. */
  const LIST = [["SEGOT", "12345", "Göteborg"], ["ITGOA", "12345", "Genova"], ["JPTYO", "12345", "Tokyo"]];
  const seen = (r: ReturnType<typeof resolvePlace>) => (r.ok ? [r.value, r.unverified ?? false] : `ERR ${r.code}`);
  afterEach(() => installUnlocodePorts(null));

  it("with the list installed: a listed or curated code is accepted; a code-shaped word in neither is INGEST_UNKNOWN_PLACE", () => {
    installUnlocodePorts(LIST);
    expect(seen(resolvePlace("SEGOT", port))).toEqual([{ unlocode: "SEGOT" }, false]);
    expect(seen(resolvePlace("CNSHA", port))).toEqual([{ unlocode: "CNSHA" }, false]); // curated, not in this list
    for (const t of ["GENOA", "TOKYO"]) {
      const r = resolvePlace(t, port);
      expect(seen(r)).toBe("ERR INGEST_UNKNOWN_PLACE");
      expect(!r.ok && r.message).toMatch(new RegExp(`'${t}' is not a port of the UN/LOCODE list`));
    }
  });
  it("without the list: a curated code is accepted; any other is accepted unverified (INGEST_PLACE_UNVERIFIED), never rejected", () => {
    expect(seen(resolvePlace("CNSHA", port))).toEqual([{ unlocode: "CNSHA" }, false]);
    expect(seen(resolvePlace("SEGOT", port))).toEqual([{ unlocode: "SEGOT" }, true]);
    expect(seen(resolvePlace("GENOA", port))).toEqual([{ unlocode: "GENOA" }, true]);
    expect(unverifiedPlaces(["SEGOT"])).toMatch(/'SEGOT' is not a curated port.*run `npm run data:unlocode` to verify/);
    expect(unverifiedPlaces(["SEGOT", "GENOA"])).toMatch(/^'SEGOT', 'GENOA' are not curated ports/);
  });
  it("aliases, groups, countries and curated names resolve as before in both modes", () => {
    for (const install of [() => installUnlocodePorts(LIST), () => installUnlocodePorts(null)]) {
      install();
      expect(seen(resolvePlace("Hamburg Hafen", port))).toEqual([{ unlocode: "DEHAM" }, false]);
      expect(seen(resolvePlace("CN_MAIN", port))).toEqual([{ group: "CN_MAIN" }, false]);
      expect(seen(resolvePlace("CN", port))).toEqual([{ country: "CN" }, false]);
      expect(seen(resolvePlace("Ningbo", port))).toEqual([{ unlocode: "CNNGB" }, false]);
    }
  });
});

describe("equipment synonyms → ISO 6346 via the core table", () => {
  it("carrier spellings: '20DRY', '40HDRY' (G02), \"40' HC\", '40 HC Reefer', '40FT' (XEN-VAL)", () => {
    const spellings = ["20DRY", "40HDRY", "40' HC", "40 HC Reefer", "40FT", "45G1"];
    expect(spellings.map((t) => val(parseEquipment(t)))).toEqual(["22G1", "45G1", "45G1", "45R1", "42G1", "45G1"]);
  });
  it("text that names no specific type is unparseable", () => {
    expect(val(parseEquipment("container"))).toBe("ERR INGEST_UNPARSEABLE_CELL");
  });
});

describe("split: several values in one cell (M10)", () => {
  it("'LHR/LGW', 'DME / VKO' → one value each; an empty part or a repeat is unparseable", () => {
    expect(val(splitCell("LHR/LGW", "/"))).toEqual(["LHR", "LGW"]);
    expect(val(splitCell("DME / VKO", "/"))).toEqual(["DME", "VKO"]);
    expect(val(splitCell("AMS", "/"))).toEqual(["AMS"]);
    expect(val(splitCell("LHR/", "/"))).toBe("ERR INGEST_UNPARSEABLE_CELL");
    expect(val(splitCell("LHR/LHR", "/"))).toBe("ERR INGEST_UNPARSEABLE_CELL");
  });
});

describe("tokens → value states (D3, M6, M7)", () => {
  const tokens = {
    "incl.": "INCLUDED", "inkl.": "INCLUDED", "n/a": "NOT_OFFERED", "auf Anfrage": "ON_REQUEST", "sob consulta": "ON_REQUEST",
    "subject to": "SUBJECT_TO", "at cost": "SUBJECT_TO",
  } as const;
  it("declared tokens match trimmed and case-insensitively; anything else is a number to parse", () => {
    const texts = ["incl.", " INKL. ", "auf  anfrage", "Sob consulta", "at cost", "n/a", "2950"];
    expect(texts.map((t) => valueState(t, tokens, "not_offered"))).toEqual([
      { state: "INCLUDED" }, { state: "INCLUDED" }, { state: "ON_REQUEST" }, { state: "ON_REQUEST" }, { state: "SUBJECT_TO" },
      { state: "NOT_OFFERED" }, { state: "NUMBER", text: "2950" },
    ]);
  });
  it("blank is NOT_OFFERED (research O1) unless the column declares zero, which beats a blank token", () => {
    expect(valueState("  ", {}, "not_offered")).toEqual({ state: "NOT_OFFERED" });
    expect(valueState("", { "": "INCLUDED" }, "not_offered")).toEqual({ state: "INCLUDED" });
    expect(valueState("", { "": "INCLUDED" }, "zero")).toEqual({ state: "NUMBER", text: "0" });
  });
});

describe("P2a C1a: header bands, percentages and the mapping's own equipment spellings", () => {
  it("G08's band headers read as written, en dash and all: '1–100', '101–200', '502–1000', '1001–2500'", () => {
    expect(["1–100", "101–200", "201–500", "502–1000", "1001–2500"].map((h) => val(parseRange(h, DE)))).toEqual([
      { from: "1", to: "100" }, { from: "101", to: "200" }, { from: "201", to: "500" }, { from: "502", to: "1000" },
      { from: "1001", to: "2500" },
    ]);
  });
  it("a percentage as written becomes its fraction, exactly: 'Maut %' 8,2 → 0.082; a stored number is refused (Excel keeps 8,2 % as 0.082)", () => {
    expect(["8,2", "8,2 %", "12%", "0"].map((t) => val(parsePercent(t, DE)))).toEqual(["0.082", "0.082", "0.12", "0"]);
    expect(val(parsePercent("8.2", DE))).toBe("ERR INGEST_UNPARSEABLE_CELL");
    expect(val(parsePercent("8.2", DE, "number"))).toBe("ERR INGEST_UNPARSEABLE_CELL");
  });
  it("mapping aliases win and compare compacted: '20DRY', '40HDRY', '40FT' (XEN-VAL), and a layout's own '40' meaning high cube", () => {
    const aliases = { "20DRY": "22G1", "40 HDRY": "45G1", "40FT": "42G1", "40": "45G1" };
    expect(["20dry", "40HDRY", "40 ft", "40"].map((t) => val(parseEquipment(t, aliases)))).toEqual(["22G1", "45G1", "42G1", "45G1"]);
    expect(val(parseEquipment("40"))).toBe("42G1");
    expect(val(parseEquipment("40XX", aliases))).toBe("ERR INGEST_UNPARSEABLE_CELL");
  });
});

describe("a lone separator before exactly three digits is ambiguous unless the mapping declares it (P2a review)", () => {
  const DE_T: NumberLocale = { ...DE, three_digit_group: "thousands" };
  const DE_D: NumberLocale = { ...DE, three_digit_group: "decimal" };
  const EN_T: NumberLocale = { ...EN, three_digit_group: "thousands" };
  const EN_D: NumberLocale = { ...EN, three_digit_group: "decimal" };
  const AMBIGUOUS = "ERR INGEST_NUMBER_AMBIGUOUS";

  it("'2,950' and '1.850' read two ways (2.950 or 2950; 1.85 or 1850): undeclared, each is INGEST_NUMBER_AMBIGUOUS in de and en", () => {
    for (const t of ["2,950", "1.850", "0,550", "12.500"]) for (const l of [DE, EN]) expect(val(parseDecimal(t, l))).toBe(AMBIGUOUS);
    const r = parseDecimal("2,950", DE);
    expect(r.ok ? "" : r.message).toMatch(/'2,950' reads as 2\.950 or as 2950/);
  });
  it("unambiguous forms are unaffected: '1.850,00', '2,950.00', '0,55', '1.234.567', '2950', and a stored number", () => {
    const grouped = [val(parseDecimal("1.850,00", DE)), val(parseDecimal("2,950.00", EN)), val(parseDecimal("0,55", DE))];
    expect(grouped).toEqual(["1850.00", "2950.00", "0.55"]);
    const many = [val(parseDecimal("1.234.567", DE)), val(parseDecimal("1,234,567", EN)), val(parseDecimal("2950", DE))];
    expect(many).toEqual(["1234567", "1234567", "2950"]);
    expect([val(parseDecimal("2950", DE, "number")), val(parseDecimal("1.85", EN, "number"))]).toEqual(["2950", "1.85"]);
  });
  it("the declaration reads the separator only in its declared locale role; a separator in the other role stays ambiguous", () => {
    expect([val(parseDecimal("1.850", DE_T)), val(parseDecimal("2,950", DE_T))]).toEqual(["1850", AMBIGUOUS]);
    expect([val(parseDecimal("2,950", DE_D)), val(parseDecimal("1.850", DE_D))]).toEqual(["2.950", AMBIGUOUS]);
    expect([val(parseDecimal("2,950", EN_T)), val(parseDecimal("1.850", EN_T))]).toEqual(["2950", AMBIGUOUS]);
    expect([val(parseDecimal("1.850", EN_D)), val(parseDecimal("2,950", EN_D))]).toEqual(["1.850", AMBIGUOUS]);
  });
  it("money, percentages and ranges carry the code, not a generic unparseable", () => {
    expect(val(parseMoney("USD 2,950", EN))).toBe(AMBIGUOUS);
    expect(val(parseMoney("USD 2,950", EN_T))).toEqual({ amount: "2950", currency: "USD" });
    expect(val(parsePercent("8,250 %", DE))).toBe(AMBIGUOUS);
    expect(val(parseRange("bis 1.000 kg", DE))).toBe(AMBIGUOUS);
    expect(val(parseRange("1.000-1.999", DE))).toBe(AMBIGUOUS);
  });
});
