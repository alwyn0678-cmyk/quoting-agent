import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PORT_LABELS } from "./ports.js";
import { installUnlocodePorts, isKnownLocode, locodeName, locodesByName, unlocodeLoaded } from "./locodes.js";
import { checkPlace, namedLocodes } from "./resolve.js";

/**
 * The UNECE UN/LOCODE port list (places/locodes.ts, ASSUMPTIONS.md C5) and the place check beyond the curated
 * list. UNECE's data is not in the repo (NOTICE), so the suite installs a fixture: entries as the generator
 * writes them from release 2025-1 (scripts/gen-unlocode-ports.ts) — codes and names only.
 */
const FIXTURE = [
  ["BRSSZ", "1236", "Santos"],
  ["CNDAL", "1245", "Dalian"],
  ["CNSHK", "1", "Shekou Pt"],
  ["CNYTN", "1236", "Yantian Pt"],
  ["DEHAM", "12345", "Hamburg"],
  ["INBOM", "123456", "Mumbai (ex Bombay)"],
  ["INNSA", "1", "Jawaharlal Nehru (Nhava Sheva)", "Nhava Sheva (Jawaharlal Nehru)"],
  ["ITGOA", "12345", "Genova"],
  ["JPCHI", "1", "China"],
  ["JPTYO", "12345", "Tokyo"],
  ["NLRTM", "12345", "Rotterdam"],
  ["NLVLI", "123", "Vlissingen"],
  ["PHGES", "134", "General Santos"],
  ["SEGOT", "12345", "Göteborg", "Goteborg"],
  ["SEMMA", "1234", "Malmö", "Malmo"],
  ["USLAX", "145", "Los Angeles"],
  ["USRAJ", "123", "Rotterdam"],
  ["ZADUR", "12345", "Durban"],
];

describe("without the downloaded list — the curated list only, as before (C5)", () => {
  it("is not loaded; only curated codes are known, and no code has a UN/LOCODE name", () => {
    expect(unlocodeLoaded()).toBe(false);
    expect(isKnownLocode("NLRTM")).toBe(true);
    expect(isKnownLocode("SEGOT")).toBe(false);
    expect(locodeName("ITGOA")).toBeNull();
    expect(locodesByName("Göteborg")).toEqual([]);
  });
  it("a code outside the curated list is left to the model", () => {
    expect(checkPlace("Göteborg", "SEGOT")).toBe("unrecognised");
    expect(checkPlace("Yantian", "CNSHK")).toBe("unrecognised");
    expect(checkPlace("Antwerp", "NLRTM")).toBe("contradicts");
  });
});

describe("installing a port list fails closed on a malformed one", () => {
  it.each([
    ["an empty list", []],
    ["not a list", { NLRTM: "Rotterdam" }],
    ["a code outside the UN/LOCODE shape", [["NL1TM", "1", "Rotterdam"]]],
    ["a location without a port function", [["ZAJNB", "2345", "Johannesburg"]]],
    ["an entry without a name", [["NLRTM", "12345"]]],
    ["a repeated code", [["NLRTM", "1", "Rotterdam"], ["NLRTM", "1", "Rotterdam"]]],
  ])("%s throws and installs nothing", (_, ports) => {
    expect(() => installUnlocodePorts(ports)).toThrow(/UN\/LOCODE port list/);
    expect(unlocodeLoaded()).toBe(false);
  });
});

describe("with the port list installed (fixture)", () => {
  beforeAll(() => installUnlocodePorts(FIXTURE));
  afterAll(() => installUnlocodePorts(null));

  describe("known codes", () => {
    it("is loaded, and knows real ports: NLRTM, DEHAM, ITGOA (Genoa), JPTYO, BRSSZ, ZADUR, USLAX", () => {
      expect(unlocodeLoaded()).toBe(true);
      for (const code of ["NLRTM", "DEHAM", "ITGOA", "JPTYO", "BRSSZ", "ZADUR", "USLAX"]) expect(isKnownLocode(code), code).toBe(true);
    });
    it("a well-formed code no list has is unknown: GENOA, TOKYO, XXABC (and lower case or object keys)", () => {
      for (const code of ["GENOA", "TOKYO", "XXABC", "nlrtm", "toString", "__proto__"]) expect(isKnownLocode(code), code).toBe(false);
    });
    it("names a listed port by its UN/LOCODE name, with diacritics; null for a code it does not list", () => {
      expect(locodeName("ITGOA")).toBe("Genova");
      expect(locodeName("SEGOT")).toBe("Göteborg");
      expect(locodeName("GENOA")).toBeNull();
    });
    it("keeps the curated list on top: every curated code is known, also one the list lacks (ZAJNB, rail)", () => {
      for (const code of Object.keys(PORT_LABELS)) expect(isKnownLocode(code), code).toBe(true);
      expect(locodeName("ZAJNB")).toBeNull();
    });
  });

  describe("names", () => {
    it("matches a name with or without its diacritics: Göteborg / Goteborg → SEGOT", () => {
      expect(locodesByName("Göteborg")).toEqual(["SEGOT"]);
      expect(locodesByName("Goteborg")).toEqual(["SEGOT"]);
      expect(locodesByName("GÖTEBORG")).toEqual(["SEGOT"]);
    });
    it("reads the list's name forms: a final 'Pt', a second listing, a former name in brackets", () => {
      expect(locodesByName("Yantian")).toEqual(["CNYTN"]); // "Yantian Pt"
      expect(locodesByName("Nhava Sheva")).toEqual(["INNSA"]); // "Jawaharlal Nehru (Nhava Sheva)"
      expect(locodesByName("Jawaharlal Nehru")).toEqual(["INNSA"]);
      expect(locodesByName("Bombay")).toEqual(["INBOM"]); // "Mumbai (ex Bombay)"
      expect(locodesByName("Genoa")).toEqual([]); // the list's name is Genova
    });
    it("finds names in a text by whole words, longest first; curated names mean their curated port", () => {
      expect(namedLocodes("General Santos")).toEqual(["PHGES"]); // not Santos (BRSSZ)
      expect(namedLocodes("Antwerpse Haven")).toEqual([]);
      expect(locodesByName("Rotterdam")).toEqual(["NLRTM", "USRAJ"]);
      expect(namedLocodes("Rotterdam")).toEqual(["NLRTM"]);
      expect(namedLocodes("Yantian (CNYTN)")).toEqual(["CNYTN"]);
    });
  });

  describe("place cross-check beyond the curated list (C5)", () => {
    it("a listed code is consistent with a text that names it, by name (diacritics or not) or by the code", () => {
      expect(checkPlace("Göteborg", "SEGOT")).toBe("consistent");
      expect(checkPlace("Goteborg, Sweden", "SEGOT")).toBe("consistent");
      expect(checkPlace("Yantian, Shenzhen", "CNYTN")).toBe("consistent");
      expect(checkPlace("terminal CNYTN", "CNYTN")).toBe("consistent");
    });
    it("a listed code contradicts a text that names another port: of its country, or of the curated list anywhere", () => {
      expect(checkPlace("Göteborg", "SEMMA")).toBe("contradicts"); // Malmö
      expect(checkPlace("Yantian", "CNSHK")).toBe("contradicts"); // Shekou
      expect(checkPlace("Rotterdam", "NLVLI")).toBe("contradicts"); // Vlissingen
      expect(checkPlace("Rotterdam", "USRAJ")).toBe("contradicts"); // the curated name means NLRTM
    });
    it("a listed name abroad, or no name the lists know, leaves the code to the model", () => {
      expect(checkPlace("大连港, China", "CNDAL")).toBe("unrecognised"); // "China" is a port in Japan (JPCHI)
      expect(checkPlace("Gothenburg", "SEGOT")).toBe("unrecognised"); // the list names it Göteborg
      expect(checkPlace("our warehouse", "CNYTN")).toBe("unrecognised");
    });
    it("an unknown code stays unrecognised, as before (the gate is unchanged): GENOA, TOKYO, XXABC", () => {
      expect(checkPlace("Genoa", "GENOA")).toBe("unrecognised");
      expect(checkPlace("Tokyo", "TOKYO")).toBe("unrecognised");
      expect(checkPlace("Yantian", "XXABC")).toBe("unrecognised");
    });
    it("a curated code keeps the curated check: names only the list knows do not contradict it", () => {
      expect(checkPlace("Mumbai", "INNSA")).toBe("unrecognised");
      expect(checkPlace("Goteborg", "NLRTM")).toBe("unrecognised");
      expect(checkPlace("Antwerp", "NLRTM")).toBe("contradicts");
    });
  });
});
