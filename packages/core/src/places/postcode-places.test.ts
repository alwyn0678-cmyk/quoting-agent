import { describe, it, expect } from "vitest";
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { normalizePostcode } from "./postcodes.js";
import { PLACE_NAME, placeName } from "./postcode-places.js";

/** A road door's town, from public postcode data (GeoNames, CC BY 4.0; ASSUMPTIONS.md L69) — never from
 *  the email. Expectations are real GeoNames rows. */

const DATA = fileURLToPath(new URL("./postcode-places.json", import.meta.url));

describe("placeName — the town of a postcode, from GeoNames", () => {
  it("names real postcodes: NL 5928 → Venlo, DE 60311 → Frankfurt am Main, DE 01067 → Dresden (leading zero kept)", () => {
    expect(placeName("NL", "5928")).toBe("Venlo");
    expect(placeName("DE", "60311")).toBe("Frankfurt am Main");
    expect(placeName("DE", "01067")).toBe("Dresden");
    expect(placeName("DE", "1067")).toBeNull(); // the leading zero is part of the postcode
  });

  it("an NL postcode keys on its four digits, however it is written", () => {
    expect(placeName("NL", "5928NZ")).toBe("Venlo");
    expect(placeName("NL", "5928 nz")).toBe("Venlo");
  });

  it("AT and BE are covered too: a district or several localities reduce to the town", () => {
    expect(placeName("AT", "1010")).toBe("Wien");
    expect(placeName("AT", "4020")).toBe("Linz");
    expect(placeName("AT", "5020")).toBe("Salzburg");
    expect(placeName("BE", "2000")).toBe("Antwerpen");
  });

  it("an unknown postcode → null (a well-formed code the data does not list, an organisation's code, a malformed one)", () => {
    expect(placeName("DE", "00000")).toBeNull();
    expect(placeName("DE", "10875")).toBeNull(); // big-customer code (Daimler), not a place
    expect(placeName("NL", "0123")).toBeNull();
    expect(placeName("DE", "")).toBeNull();
  });

  it("a country the data does not cover → null", () => {
    expect(placeName("PL", "00-001")).toBeNull();
    expect(placeName("FR", "75001")).toBeNull();
    expect(placeName("CH", "8001")).toBeNull();
    expect(placeName("__proto__", "toString")).toBeNull();
    expect(placeName("DE", "__proto__")).toBeNull();
  });

  it("the committed data: NL, DE, AT and BE only; every key a canonical postcode (NL its four digits); every name plain text; under 400 KB", () => {
    const data = JSON.parse(readFileSync(DATA, "utf8")) as Record<string, Record<string, string>>;
    expect(Object.keys(data).sort()).toEqual(["AT", "BE", "DE", "NL"]);
    for (const [country, places] of Object.entries(data)) {
      for (const [postcode, place] of Object.entries(places)) {
        expect(normalizePostcode(country, postcode), `${country} ${postcode}`).toBe(postcode);
        if (country === "NL") expect(postcode).toMatch(/^\d{4}$/);
        expect(place, `${country} ${postcode}`).toMatch(PLACE_NAME);
        expect(place.normalize("NFC")).toBe(place);
      }
    }
    expect(statSync(DATA).size).toBeLessThan(400 * 1024);
  });
});
