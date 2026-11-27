import { describe, it, expect } from "vitest";
import { parseGeoNames, reducePlaces, serialisePlaces } from "./gen-postcode-places.js";

/**
 * The postcode → place generator (scripts/gen-postcode-places.ts; ASSUMPTIONS.md L69): GeoNames postal-code
 * rows reduced to one place per postcode, or none. Rows are real GeoNames rows, trimmed to the columns read.
 */
const row = (country: string, postcode: string, place: string, community = "", accuracy = "4") =>
  [country, postcode, place, "", "", "", "", community, "", "0", "0", accuracy].join("\t");
const reduce = (...rows: string[]) => reducePlaces(parseGeoNames(rows.join("\n")));

describe("gen-postcode-places — one place per postcode, or none", () => {
  it("keys each place on the repo's normalised postcode: DE keeps its leading zero, NL keys on its four digits", () => {
    expect(reduce(row("DE", "01067", "Dresden"), row("NL", "5928", "Venlo"))).toEqual({ DE: { "01067": "Dresden" }, NL: { "5928": "Venlo" } });
    expect(reduce(row("NL", "5928 NZ", "Venlo"))).toEqual({ NL: { "5928": "Venlo" } });
  });

  it("a city's districts count for the city ('Hamburg Billstedt' → Hamburg); a strict majority of the rows names the postcode", () => {
    expect(reduce(
      row("DE", "22113", "Oststeinbek"), row("DE", "22113", "Hamburg", "", ""), row("DE", "22113", "Hamburg Billstedt", "", ""), row("DE", "22113", "Hamburg Billbrook", "", "6"),
    )).toEqual({ DE: { "22113": "Hamburg" } });
    expect(reduce(row("DE", "01067", "Dresden Innere Altstadt"), row("DE", "01067", "Dresden Friedrichstadt"), row("DE", "01067", "Dresden"))).toEqual({ DE: { "01067": "Dresden" } });
  });

  it("a postcode its places share without a majority gets no name", () => {
    expect(reduce(row("NL", "7849", "Schoonoord"), row("NL", "7849", "De Kiel"))).toEqual({});
    expect(reduce(row("DE", "01945", "Tettau"), row("DE", "01945", "Guteborn"), row("DE", "01945", "Grünewald"))).toEqual({});
  });

  it("the town is the part before a comma or a spaced slash; an unspaced slash is part of the name", () => {
    expect(reduce(row("AT", "1010", "Wien, Innere Stadt", "Gemeindebezirk Innere Stadt"))).toEqual({ AT: { "1010": "Wien" } });
    expect(reduce(row("AT", "2491", "Hornstein / Vorištan", "Hornstein"))).toEqual({ AT: { "2491": "Hornstein" } });
    expect(reduce(row("DE", "99998", "Mühlhausen/Thüringen"))).toEqual({ DE: { "99998": "Mühlhausen/Thüringen" } });
    expect(reduce(
      row("AT", "8010", "Graz,01.Bez.:Innere Stadt", "Graz"), row("AT", "8010", "Graz,02.Bez.:Sankt Leonhard", "Graz"), row("AT", "8010", "Kainbach", "Kainbach bei Graz"),
    )).toEqual({ AT: { "8010": "Graz" } });
  });

  it("a municipality seat names the postcode: the one place that is also a community of its rows, else the seat most rows belong to", () => {
    expect(reduce(row("AT", "4020", "Linz", "Linz"), row("AT", "4020", "Zaubertal", "Leonding"), row("AT", "4020", "Friesenegg", "Leonding"))).toEqual({ AT: { "4020": "Linz" } });
    expect(reduce(
      row("AT", "6020", "Mühlau", "Innsbruck"), row("AT", "6020", "Innsbruck", "Innsbruck"), row("AT", "6020", "Arzl", "Innsbruck"), row("AT", "6020", "Natters", "Natters"),
    )).toEqual({ AT: { "6020": "Innsbruck" } });
    expect(reduce(row("AT", "2443", "Loretto", "Loretto"), row("AT", "2443", "Stotzing", "Stotzing"))).toEqual({});
  });

  it("DE: a postcode none of whose rows GeoNames could locate is an organisation's (big-customer or PO-box code) and is dropped", () => {
    expect(reduce(row("DE", "10875", "GVG Daimler AG & Co. Epsilon OHG", "", ""), row("DE", "10875", "Daimler Verwaltungsgesellschaft (DGrund)", "", ""))).toEqual({});
    expect(reduce(row("DE", "47049", "Stadtverwaltung Duisburg", "", ""))).toEqual({});
    expect(reduce(row("NL", "7948", "Meppel", "", ""))).toEqual({ NL: { "7948": "Meppel" } }); // NL places without a location are places
  });

  it("a PO-box postcode is not a door: a row named '… Postfach' is dropped (AT)", () => {
    expect(reduce(row("AT", "7001", "Eisenstadt Postfach", "Eisenstadt", "1"), row("AT", "4021", "Linz, Donau Postfach", "Linz", "1"))).toEqual({});
  });

  it("a place name that is not plain text is dropped; real names with apostrophes, digits and slashes are kept, NFC-normalised", () => {
    expect(reduce(row("BE", "2970", "'s Gravenwezel"), row("NL", "7571", "2e Exloërmond"))).toEqual({ BE: { "2970": "'s Gravenwezel" }, NL: { "7571": "2e Exloërmond" } });
    expect(reduce(row("DE", "12345", "Evil {{x}}"), row("DE", "12346", "A<b>"), row("DE", "12347", "Ad​min"), row("DE", "12348", "x".repeat(61)))).toEqual({});
    expect(reduce(row("DE", "80331", "München"))).toEqual({ DE: { "80331": "München" } });
  });

  it("fails closed on a file that is not a GeoNames postal-code file for NL, DE, AT or BE", () => {
    expect(() => parseGeoNames("DE\t60311\tFrankfurt am Main")).toThrow(/12 columns/);
    expect(() => reduce(row("FR", "75001", "Paris"))).toThrow(/country 'FR'/);
    expect(() => reduce(row("DE", "6031", "Frankfurt am Main"))).toThrow(/postcode '6031'/);
  });

  it("serialises sorted, one postcode per line, and parses back", () => {
    const places = { NL: { "5928": "Venlo" }, DE: { "60311": "Frankfurt am Main", "01067": "Dresden" } };
    const text = serialisePlaces(places);
    expect(text).toBe('{\n"DE": {\n"01067": "Dresden",\n"60311": "Frankfurt am Main"\n},\n"NL": {\n"5928": "Venlo"\n}\n}\n');
    expect(JSON.parse(text)).toEqual(places);
  });
});
