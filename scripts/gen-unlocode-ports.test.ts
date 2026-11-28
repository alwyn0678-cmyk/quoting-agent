import { describe, it, expect } from "vitest";
import { parseCsv, parseUnlocode, reducePorts, serialisePorts } from "./gen-unlocode-ports.js";

/**
 * The UN/LOCODE port-list generator (scripts/gen-unlocode-ports.ts; ASSUMPTIONS.md C5): the UNECE code-list
 * CSV reduced to its ports. The rows are real rows of the 2025-1 release, unless a test says otherwise.
 */
const ROWS = {
  andorraHeader: ",AD,,.ANDORRA,,,,,,,,",
  reference: "=,BE,,Antwerp = Antwerpen,Antwerp = Antwerpen,,,,2501,,,",
  andorraLaVella: ",AD,ALV,Andorra la Vella,Andorra la Vella,,--34-6--,AI,0601,,4230N 00131E,",
  rotterdam: ",NL,RTM,Rotterdam,Rotterdam,ZH,12345---,AF,0501,,5155N 00430E,",
  goteborg: ",SE,GOT,Göteborg,Goteborg,O,12345---,AA,1601,GSP,5743N 01158E,",
  nhavaSheva1: "#,IN,NSA,Jawaharlal Nehru (Nhava Sheva),Jawaharlal Nehru (Nhava Sheva),MH,1-------,AA,2501,,,",
  nhavaSheva2: ",IN,NSA,Nhava Sheva (Jawaharlal Nehru),Nhava Sheva (Jawaharlal Nehru),MH,1-------,AA,0002,,,",
  jebelAli: ",AE,JEA,Jebel Ali,Jebel Ali,,1-------,QQ,8103,,,",
  fishermanIslands: ",AU,FIS,Fisherman Islands,Fisherman Islands,QLD,123-----,UR,9701,,,",
  neom: ",SA,NEO,Neom,Neom,14,1234-67-,,2407,,2734N 03533E,",
  quangang: ',CN,QUG,"Quangang,Quanzhou","Quangang,Quanzhou",FJ,123--6--,,2307,,2508N 11855E,',
  aqabaDeleted: "X,JO,AQB,'Aqaba,'Aqaba,,1-3-----,AS,2501,,2931N 03500E,",
  bollberg: ",DE,9B0,Bollberg,Bollberg,TH,--3-----,RL,1007,,5053N 01148E,",
};
const reduce = (...rows: string[]) => reducePorts(parseUnlocode(rows.join("\n")));

describe("gen-unlocode-ports — the UNECE code list reduced to its ports", () => {
  it("reads CSV fields: quoted commas, doubled quotes, CRLF and LF line ends", () => {
    expect(parseCsv('a,"b,c",d\r\n"e ""f""",,g\n')).toEqual([["a", "b,c", "d"], ['e "f"', "", "g"]]);
    expect(() => parseCsv('a,"b')).toThrow(/unterminated/);
  });

  it("takes each port's code, function digits and name; a location without a port function is not taken", () => {
    expect(reduce(ROWS.rotterdam, ROWS.andorraLaVella, ROWS.bollberg)).toEqual([["NLRTM", "12345", "Rotterdam"]]);
  });

  it("keeps the name with and without diacritics, and every listing of a code (one port, merged functions)", () => {
    expect(reduce(ROWS.goteborg)).toEqual([["SEGOT", "12345", "Göteborg", "Goteborg"]]);
    expect(reduce(ROWS.nhavaSheva1, ROWS.nhavaSheva2)).toEqual([["INNSA", "1", "Jawaharlal Nehru (Nhava Sheva)", "Nhava Sheva (Jawaharlal Nehru)"]]);
    expect(reduce(ROWS.quangang)).toEqual([["CNQUG", "1236", "Quangang,Quanzhou"]]);
  });

  it("skips rows that are not locations: a country header and a reference entry", () => {
    expect(parseUnlocode([ROWS.andorraHeader, ROWS.reference, ROWS.rotterdam].join("\n"))).toHaveLength(1);
  });

  it("drops a code marked for deletion (X) and the statuses XX, RQ and RR; keeps QQ (Jebel Ali), UR and a blank status", () => {
    expect(reduce(ROWS.aqabaDeleted)).toEqual([]);
    for (const status of ["XX", "RQ", "RR"]) expect(reduce(ROWS.rotterdam.replace(",AF,", `,${status},`))).toEqual([]); // the statuses, on an edited row
    expect(reduce(ROWS.jebelAli, ROWS.fishermanIslands, ROWS.neom).map((p) => p[0])).toEqual(["AEJEA", "AUFIS", "SANEO"]);
  });

  it("fails closed on a file outside the published layout and value sets (edited rows)", () => {
    expect(() => parseUnlocode(",NL,RTM,Rotterdam")).toThrow(/12 fields/);
    expect(() => parseUnlocode(ROWS.rotterdam.replace(/^,/, "?,"))).toThrow(/change indicator/);
    expect(() => parseUnlocode(ROWS.rotterdam.replace(",NL,", ",nl,"))).toThrow(/country/);
    expect(() => parseUnlocode(ROWS.rotterdam.replace("12345---", "12345"))).toThrow(/function/);
    expect(() => reduce(ROWS.rotterdam.replace(",AF,", ",ZZ,"))).toThrow(/status 'ZZ'/);
    expect(() => reduce(ROWS.rotterdam.replace(",RTM,", ",RT1,"))).toThrow(/UN\/LOCODE shape/);
    expect(() => reduce(ROWS.rotterdam.replaceAll("Rotterdam", "Rotter<script>"))).toThrow(/plain text/);
  });

  it("serialises the release and rule, then one port per line, sorted by code; and parses back", () => {
    const ports = reduce(ROWS.rotterdam, ROWS.goteborg, ROWS.jebelAli);
    const text = serialisePorts({ release: "2025-1", retrieved: "2026-11-28" }, ports);
    expect(text).toContain('\n"ports": [\n["AEJEA","1","Jebel Ali"],\n["NLRTM","12345","Rotterdam"],\n["SEGOT","12345","Göteborg","Goteborg"]\n]\n}\n');
    expect(JSON.parse(text)).toMatchObject({ release: "2025-1", retrieved: "2026-11-28", ports });
  });
});
