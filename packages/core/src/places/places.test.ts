import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { isUnlocode, isIata, countryOf, laneEndScore, laneEndMatches } from "./places.js";
import { normalizeEquipment, EQUIPMENT, teuOf } from "./equipment.js";
import { checkPlace, namedAirports, namedPorts } from "./resolve.js";
import { AIRPORTS, airportNames, isKnownAirport } from "./airports.js";

describe("places — codes and lane-end matching", () => {
  it("validates UN/LOCODE (digits 2–9 only) and IATA codes", () => {
    expect(isUnlocode("NLRTM")).toBe(true);
    expect(isUnlocode("USNYC")).toBe(true);
    expect(isUnlocode("DE2AB")).toBe(true);
    expect(isUnlocode("NL1TM")).toBe(false);
    expect(isUnlocode("nlrtm")).toBe(false);
    expect(isIata("AMS")).toBe(true);
    expect(isIata("AMSX")).toBe(false);
  });
  it("derives the country from a UN/LOCODE", () => {
    expect(countryOf("NLRTM")).toBe("NL");
  });
  it("scores lane ends exact(3) > group(2) > country(1) > any(0); non-matches are null", () => {
    const groups = { NL_PORTS: ["NLRTM", "NLAMS"] };
    expect(laneEndScore({ unlocode: "NLRTM" }, "NLRTM", groups)).toBe(3);
    expect(laneEndScore({ group: "NL_PORTS" }, "NLRTM", groups)).toBe(2);
    expect(laneEndScore({ country: "NL" }, "NLRTM", groups)).toBe(1);
    expect(laneEndScore({ any: true }, "NLRTM", groups)).toBe(0);
    expect(laneEndScore({ unlocode: "BEANR" }, "NLRTM", groups)).toBeNull();
    expect(laneEndScore({ group: "NL_PORTS" }, "BEANR", groups)).toBeNull();
    expect(laneEndMatches({ group: "MISSING" }, "NLRTM", groups)).toBe(false);
  });
});

describe("equipment — ISO 6346 size/type with colloquial aliases", () => {
  it("maps what customers write to ISO codes", () => {
    for (const [raw, iso] of [
      ["40HC", "45G1"], ["40' HC", "45G1"], ["40hq", "45G1"], ["40 high cube", "45G1"],
      ["20GP", "22G1"], ["20DV", "22G1"], ["20ft", "22G1"], ["40GP", "42G1"], ["40'", "42G1"],
      ["45HC", "L5G1"], ["40RF", "45R1"], ["22G1", "22G1"],
    ] as const) {
      expect(normalizeEquipment(raw)).toBe(iso);
    }
    expect(normalizeEquipment("container")).toBeNull();
    expect(normalizeEquipment("40")).toBe("42G1");
  });
  it("knows TEU and equipment class", () => {
    expect(teuOf("22G1")).toBe(1);
    expect(teuOf("45G1")).toBe(2);
    expect(EQUIPMENT["45R1"].kind).toBe("reefer");
  });
});

describe("architecture — packages/core is pure (no SDKs, no I/O layers)", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const files: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith(".ts") && !p.endsWith(".test.ts")) files.push(p);
    }
  };
  walk(root);
  it("imports only relative core modules, zod and node:crypto", () => {
    const allowed = (spec: string) => spec.startsWith("./") || spec.startsWith("../") || spec === "zod" || spec === "node:crypto";
    const violations: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/from\s+["']([^"']+)["']/g)) {
        const spec = m[1]!;
        const escapesCore = spec.startsWith("../") && !join(dirname(f), spec).startsWith(root);
        if (!allowed(spec) || escapesCore) violations.push(`${f.slice(root.length)} → ${spec}`);
      }
    }
    expect(violations).toEqual([]);
  });
});

describe("place cross-check (architecture review #6)", () => {
  it("agrees when the text names the coded port, in any of the indexed languages", () => {
    expect(checkPlace("Rotterdam", "NLRTM")).toBe("consistent");
    expect(checkPlace("Roterdã", "NLRTM")).toBe("consistent");
    expect(checkPlace("上海港", "CNSHA")).toBe("consistent");
    expect(checkPlace("Port of Shanghai, China", "CNSHA")).toBe("consistent");
    expect(checkPlace("Rotterdam or Antwerp", "BEANR")).toBe("consistent");
  });
  it("contradicts a well-formed but wrong code", () => {
    expect(checkPlace("Antwerp", "NLRTM")).toBe("contradicts");
    expect(checkPlace("Hamburgo", "NLRTM")).toBe("contradicts");
  });
  it("defers to the model for places it cannot check", () => {
    expect(checkPlace("Yantian", "CNYTN")).toBe("unrecognised"); // code not in the index
    expect(checkPlace("our warehouse", "NLRTM")).toBe("unrecognised"); // no known name in the text
  });
  it("does not match a name inside another word", () => {
    expect(namedPorts("Antwerpse Haven")).toEqual([]);
  });
});

describe("review R1 — lane-end groups are own properties only", () => {
  it.each(["toString", "constructor", "__proto__"])("group '%s' that the tenant does not define never matches (and never throws)", (g) => {
    expect(laneEndScore({ group: g }, "NLRTM", {})).toBeNull();
    expect(laneEndMatches({ group: g }, "NLRTM", { NL_PORTS: ["NLRTM"] })).toBe(false);
  });
});

describe("airports (P1b air T1) — curated list, OurAirports-checked, multilingual names", () => {
  it("holds the major airports and hubs, each with a valid IATA code and country", () => {
    for (const code of ["AMS", "JFK", "SIN", "JNB", "LHR", "ORD", "FRA", "LAX", "NRT", "HKG", "DXB", "PVG", "LEJ", "LGG", "ANC"]) {
      expect(AIRPORTS[code]?.iata).toBe(code);
    }
    const all = Object.entries(AIRPORTS);
    expect(all.length).toBeGreaterThanOrEqual(40);
    for (const [code, a] of all) {
      expect(a.iata).toBe(code);
      expect(isIata(a.iata)).toBe(true);
      expect(a.country).toMatch(/^[A-Z]{2}$/);
    }
  });
  it("every airport can be named in Chinese as well as Latin script", () => {
    for (const code of Object.keys(AIRPORTS)) {
      const names = airportNames(code);
      expect(names.some((n) => /\p{Script=Han}/u.test(n)), code).toBe(true);
      expect(names.some((n) => /^[\p{Script=Latin}\s.'-]+$/u.test(n)), code).toBe(true);
    }
  });
  it("only listed codes are known", () => {
    expect(isKnownAirport("LHR")).toBe(true);
    expect(isKnownAirport("XYZ")).toBe(false);
    expect(isKnownAirport("toString")).toBe(false);
  });
});

describe("place cross-check covers airports (P1b air T1)", () => {
  it("agrees when the text names the coded airport, its city, or the code, in the six languages", () => {
    expect(checkPlace("London Heathrow", "LHR")).toBe("consistent");
    expect(checkPlace("Heathrow", "LHR")).toBe("consistent");
    expect(checkPlace("London Heathrow (LHR)", "LHR")).toBe("consistent");
    expect(checkPlace("Johannesburg (JNB)", "JNB")).toBe("consistent");
    expect(checkPlace("Londres", "LHR")).toBe("consistent");
    expect(checkPlace("Nueva York", "JFK")).toBe("consistent");
    expect(checkPlace("Tóquio", "NRT")).toBe("consistent");
    expect(checkPlace("Frankfurt am Main", "FRA")).toBe("consistent");
    expect(checkPlace("Schiphol", "AMS")).toBe("consistent");
    expect(checkPlace("伦敦希思罗机场", "LHR")).toBe("consistent");
    expect(checkPlace("上海浦东", "PVG")).toBe("consistent");
  });
  it("a city with several listed airports is consistent with each of them, unless the text names one", () => {
    expect(checkPlace("London", "LGW")).toBe("consistent");
    expect(checkPlace("Tokyo", "HND")).toBe("consistent");
    expect(checkPlace("London Heathrow", "LGW")).toBe("contradicts");
    expect(checkPlace("Tokyo Narita", "HND")).toBe("contradicts");
  });
  it("contradicts a well-formed but wrong airport code", () => {
    expect(checkPlace("Heathrow", "JFK")).toBe("contradicts");
    expect(checkPlace("Amsterdam", "FRA")).toBe("contradicts");
    expect(checkPlace("马德里", "DEL")).toBe("contradicts"); // 德里 (Delhi) inside 马德里 (Madrid) is not Delhi
  });
  it("defers to the model for places it cannot check", () => {
    expect(checkPlace("our warehouse", "AMS")).toBe("unrecognised");
    expect(checkPlace("Can you collect it", "CAN")).toBe("unrecognised"); // codes count only in capitals
    expect(checkPlace("Heathrow", "XYZ")).toBe("unrecognised"); // code not in the list
    expect(namedAirports("Amsterdamse bos")).toEqual([]);
  });
  it("seaport codes keep the port index (FCL/LCL unchanged)", () => {
    expect(checkPlace("Rotterdam", "NLRTM")).toBe("consistent");
    expect(checkPlace("London Heathrow", "NLRTM")).toBe("unrecognised");
  });
});

describe("airport lane ends (P1b air T3)", () => {
  it("an airport end matches its own IATA code only", () => {
    expect(laneEndScore({ iata: "AMS" }, "AMS", {})).toBe(3);
    expect(laneEndScore({ iata: "AMS" }, "JFK", {})).toBeNull();
    expect(laneEndScore({ iata: "AMS" }, "NLAMS", {})).toBeNull();
    expect(laneEndScore({ country: "NL" }, "AMS", {})).toBeNull(); // a country end never matches an airport code
  });
});

describe("review A — same-city airports and false code pick-ups (P1b air)", () => {
  it.each([
    ["London Stansted", "LHR"], ["Paris Orly", "CDG"], ["上海虹桥", "PVG"], ["北京大兴", "PEK"],
    ["Dubai DWC", "DXB"], ["Istanbul Sabiha Gokcen", "IST"], ["Milano Linate", "MXP"], ["Seoul Gimpo", "ICN"],
  ])("'%s' names another airport of the city than %s → contradicts", (raw, code) => {
    expect(checkPlace(raw, code)).toBe("contradicts");
  });
  it("the city's other airports are listed (OurAirports-checked) and consistent with their own names", () => {
    for (const [raw, code] of [["London Stansted", "STN"], ["Luton", "LTN"], ["Paris Orly", "ORY"], ["上海虹桥", "SHA"], ["北京大兴", "PKX"], ["Dubai DWC", "DWC"], ["Istanbul Sabiha Gökçen", "SAW"], ["Milano Linate", "LIN"], ["Seoul Gimpo", "GMP"]]) {
      expect(checkPlace(raw!, code!)).toBe("consistent");
    }
    expect(checkPlace("London", "STN")).toBe("consistent"); // the city alone still fits any of its airports
  });
  it("a capitalised word inside an all-caps phrase is not a code: 'CIUDAD DEL CABO' is Cape Town, not Delhi", () => {
    expect(namedAirports("CIUDAD DEL CABO")).toEqual(["CPT"]);
    expect(checkPlace("CIUDAD DEL CABO", "DEL")).toBe("contradicts");
    expect(checkPlace("PUERTO DEL REY", "DEL")).toBe("unrecognised");
  });
  it("a code before or after a name still counts", () => {
    expect(checkPlace("LONDON LHR", "LGW")).toBe("contradicts");
    expect(checkPlace("LHR LONDON", "LGW")).toBe("contradicts");
    expect(checkPlace("NEW YORK (JFK)", "EWR")).toBe("contradicts");
  });
  it("'Kanton' (a Swiss canton) is not Guangzhou", () => {
    expect(checkPlace("Kanton Zürich", "CAN")).toBe("contradicts");
    expect(namedAirports("Kanton Zürich")).toEqual(["ZRH"]);
  });
});

describe("final review L2 — Frankfurt-Hahn is not Frankfurt Main (P1b air)", () => {
  it("HHN is listed as OurAirports has it, and serves Frankfurt", () => {
    expect(AIRPORTS["HHN"]).toMatchObject({ iata: "HHN", name: "Frankfurt-Hahn Airport", city: "Frankfurt", country: "DE" });
    expect(isKnownAirport("HHN")).toBe(true);
  });
  it.each(["Frankfurt-Hahn", "Frankfurt Hahn", "FRANKFURT-HAHN", "Flughafen Hahn", "法兰克福哈恩机场"])("'%s' with code FRA contradicts", (raw) => {
    expect(checkPlace(raw, "FRA")).toBe("contradicts");
    expect(checkPlace(raw, "HHN")).toBe("consistent");
  });
  it("Frankfurt Main still names FRA alone; the city alone fits either airport", () => {
    expect(checkPlace("Frankfurt Main", "HHN")).toBe("contradicts");
    expect(checkPlace("Frankfurt am Main", "FRA")).toBe("consistent");
    expect(checkPlace("Frankfurt", "FRA")).toBe("consistent");
    expect(checkPlace("Frankfurt", "HHN")).toBe("consistent");
  });
});
