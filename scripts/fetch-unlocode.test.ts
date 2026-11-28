import { describe, it, expect } from "vitest";
import { deflateRawSync } from "node:zlib";
import { CSV_ENTRIES, RELEASE, TERMS_NOTICE, csvTextsOf, readZipEntries, sha256, termsAccepted } from "./fetch-unlocode.js";

/** The UN/LOCODE download (scripts/fetch-unlocode.ts; ASSUMPTIONS.md C5): terms first, then a pinned, checked release. Hermetic: no network. */

/** A zip file of the given entries, stored (method 0) or deflated (8), as a zip writer lays it out. */
function zipOf(entries: readonly { name: string; data: string; method?: 0 | 8 }[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const data = Buffer.from(e.data);
    const body = e.method === 8 ? deflateRawSync(data) : data;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(e.method ?? 0, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(e.method ?? 0, 10);
    dir.writeUInt32LE(body.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    central.push(dir, name);
    offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

describe("fetch-unlocode — UNECE's terms, then a pinned release", () => {
  it("pins UNECE release 2025-1 by sha256 and reads its three code-list CSVs", () => {
    expect(RELEASE.release).toBe("2025-1");
    expect(RELEASE.url).toMatch(/^https:\/\/opensource\.unicc\.org\/un\/unece\/uncefact\/vocab-locode\/.*2025-1/);
    expect(RELEASE.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(CSV_ENTRIES).toEqual(["release/csv/UNLOCODE CodeListPart1.csv", "release/csv/UNLOCODE CodeListPart2.csv", "release/csv/UNLOCODE CodeListPart3.csv"]);
  });

  it("shows the terms and downloads only once they are accepted (flag, or 'accept' typed at a terminal)", async () => {
    expect(TERMS_NOTICE).toMatch(/NOT distributed with QuoteAgent/);
    expect(TERMS_NOTICE).toContain("https://unlocode.unece.org/terms/");
    expect(TERMS_NOTICE).toMatch(/non-commercial/);
    expect(await termsAccepted(["--accept-terms"], null)).toBe(true);
    expect(await termsAccepted([], async () => " Accept ")).toBe(true);
    expect(await termsAccepted([], async () => "yes please")).toBe(false);
    expect(await termsAccepted([], null)).toBe(false); // no terminal to ask, no flag
  });

  it("reads named zip entries, stored or deflated", () => {
    const zip = zipOf([{ name: "a.csv", data: "x,y\n" }, { name: "b.csv", data: "Göteborg\n".repeat(50), method: 8 }, { name: "other", data: "ignored" }]);
    const entries = readZipEntries(zip, ["a.csv", "b.csv"]);
    expect(entries.get("a.csv")!.toString()).toBe("x,y\n");
    expect(entries.get("b.csv")!.toString()).toBe("Göteborg\n".repeat(50));
  });

  it("fails closed on a file that is not the zip it should be", () => {
    expect(() => readZipEntries(Buffer.from("not a zip"), ["a.csv"])).toThrow(/not a zip/);
    expect(() => readZipEntries(zipOf([{ name: "a.csv", data: "x" }]), ["a.csv", "b.csv"])).toThrow(/no 'b.csv'/);
    expect(() => readZipEntries(zipOf([{ name: "a.csv", data: "x" }, { name: "a.csv", data: "y" }]), ["a.csv"])).toThrow(/twice/);
  });

  it("writes nothing from a download whose sha256 is not the release's", () => {
    const zip = zipOf(CSV_ENTRIES.map((name) => ({ name, data: ",NL,RTM,Rotterdam,Rotterdam,ZH,12345---,AF,0501,,5155N 00430E,\n" })));
    expect(sha256(zip)).not.toBe(RELEASE.sha256);
    expect(() => csvTextsOf(zip)).toThrow(/not release 2025-1's pinned/);
  });
});
