import { describe, it, expect } from "vitest";
import { doorKey, isRoadCountry, normalizePostcode, parseDoorKey, ROAD_COUNTRIES } from "./postcodes.js";

/** Road door ends (P1b road R1, design §1): a postcode is a string, normalised per country. */

describe("postcodes — per-country normalisation and format checks", () => {
  it.each([
    ["NL", "3011 AB", "3011AB"],
    ["NL", "3011ab", "3011AB"],
    ["NL", "5928", "5928"], // W18 writes the NL end as its four digits
    ["DE", "60311", "60311"],
    ["DE", "01067", "01067"], // the leading zero is kept (W15)
    ["BE", "1000", "1000"],
    ["AT", "1010", "1010"],
    ["DK", "2100", "2100"],
    ["FR", "75001", "75001"],
    ["IT", "00184", "00184"],
    ["ES", "28013", "28013"],
    ["PL", "00-001", "00-001"],
    ["PL", "00001", "00-001"],
  ])("%s '%s' → '%s'", (country, raw, want) => {
    expect(normalizePostcode(country, raw)).toBe(want);
  });

  it("a leading country code in the postcode itself is accepted ('DE-60311', 'NL 3011 AB', 'PL-00-001')", () => {
    expect(normalizePostcode("DE", "DE-60311")).toBe("60311");
    expect(normalizePostcode("NL", "NL 3011 AB")).toBe("3011AB");
    expect(normalizePostcode("PL", "PL-00-001")).toBe("00-001");
    expect(normalizePostcode("DE", "NL-60311")).toBeNull(); // another country's code is not stripped
  });

  it.each([
    ["NL", "0123 AB"], ["NL", "301 AB"], ["NL", "3011 A"], ["DE", "6031"], ["DE", "603111"], ["DE", "6O311"],
    ["BE", "100"], ["AT", "10100"], ["DK", "21000"], ["FR", "7500"], ["IT", "001840"], ["ES", "2801"],
    ["PL", "0-001"], ["PL", "00-0011"], ["DE", ""], ["DE", "   "],
  ])("%s '%s' is malformed → null", (country, raw) => {
    expect(normalizePostcode(country, raw)).toBeNull();
  });

  it("road countries are the nine in the design; any other country has no format → null", () => {
    expect([...ROAD_COUNTRIES].sort()).toEqual(["AT", "BE", "DE", "DK", "ES", "FR", "IT", "NL", "PL"]);
    expect(isRoadCountry("DE")).toBe(true);
    expect(isRoadCountry("CN")).toBe(false);
    expect(isRoadCountry("toString")).toBe(false);
    expect(normalizePostcode("CH", "8001")).toBeNull();
  });
});

describe("door keys — the canonical road end ('DE-60311')", () => {
  it("round-trips country and postcode as strings", () => {
    expect(doorKey({ country: "DE", postcode: "01067" })).toBe("DE-01067");
    expect(parseDoorKey("DE-01067")).toEqual({ country: "DE", postcode: "01067" });
    expect(parseDoorKey("PL-00-001")).toEqual({ country: "PL", postcode: "00-001" });
  });
  it("anything that is not a normalised road end is not a door key", () => {
    expect(parseDoorKey("NLRTM")).toBeNull();
    expect(parseDoorKey("DE-6031")).toBeNull();
    expect(parseDoorKey("NL-3011 AB")).toBeNull();
    expect(parseDoorKey("CH-8001")).toBeNull();
  });
});
