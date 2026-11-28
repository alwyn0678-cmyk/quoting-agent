import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import { writePortsFile } from "./gen-unlocode-ports.js";

/**
 * Downloads the official UNECE UN/LOCODE release and writes the local port list (gitignored; never committed):
 *   npm run data:unlocode                     — shows UNECE's terms and asks you to accept them
 *   npm run data:unlocode -- --accept-terms   — non-interactive, once you have read them
 * UN/LOCODE is not distributed with this project (NOTICE; ASSUMPTIONS.md C5): you download it yourself,
 * under UNECE's terms. Without the file the place checks know the curated port list only.
 *
 * The download is untrusted data: it goes to a new temporary directory, its sha256 must be the pinned one of
 * the release, and only the three code-list CSVs are read out of the zip, in memory, into the same parser as
 * scripts/gen-unlocode-ports.ts (fail closed on anything outside the published layout). Nothing in it is
 * executed or written under its own name; the temporary directory is removed afterwards.
 */

/** The pinned release: UNECE's latest production release on https://unlocode.unece.org/publications/. */
export const RELEASE = {
  release: "2025-1",
  url: "https://opensource.unicc.org/un/unece/uncefact/vocab-locode/-/jobs/artifacts/2025-1/download?job=package-release",
  sha256: "ad409fc7149b10f98d61190c34d9daf78b78bb8b31464cc66de1a89d09b01b5d",
} as const;

export const CSV_ENTRIES = [1, 2, 3].map((n) => `release/csv/UNLOCODE CodeListPart${n}.csv`);

/** Bounds on untrusted input: the 2025-1 zip is 13.5 MB, its largest CSV 3.6 MB. */
const MAX_ZIP_BYTES = 64 * 1024 * 1024;
const MAX_ENTRY_BYTES = 32 * 1024 * 1024;

export const TERMS_NOTICE = `
UN/LOCODE — the United Nations Code for Trade and Transport Locations — is maintained by the United Nations
Economic Commission for Europe (UNECE). It is NOT distributed with QuoteAgent: this command downloads UNECE's
official release ${RELEASE.release} to this machine only, for the port checks, under UNECE's terms.

Read UNECE's terms before you accept them:
  - https://unlocode.unece.org/terms/ — the site's Terms and Conditions grant use of its materials for
    personal, non-commercial use, without any right to resell or redistribute them or create derivative
    works, subject to more specific restrictions for specific material;
  - the same site states: "All UN/CEFACT standards are free to use under CC By 4.0 license".
QuoteAgent's maintainers have not confirmed which of these covers the code list (docs/ASSUMPTIONS.md C5).
Making sure your use complies is your responsibility. Do not commit or redistribute the generated file.
`;

/** Whether the user accepts UNECE's terms: by --accept-terms, or by typing "accept" when there is a terminal to ask. */
export async function termsAccepted(args: readonly string[], ask: ((question: string) => Promise<string>) | null): Promise<boolean> {
  if (args.includes("--accept-terms")) return true;
  if (!ask) {
    console.error('No terminal to ask: after reading the terms, re-run with "npm run data:unlocode -- --accept-terms".');
    return false;
  }
  return (await ask('Type "accept" to accept UNECE\'s terms and download: ')).trim().toLowerCase() === "accept";
}

export const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/**
 * The named entries of a zip file, stored or deflated (the only methods read). Fails closed on anything else:
 * no end of central directory, an encrypted or oversized entry, a size that does not match, a missing name.
 */
export function readZipEntries(zip: Buffer, names: readonly string[]): Map<string, Buffer> {
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0 || zip.length - eocd < 22) throw new Error("not a zip file (no end of central directory)");
  const count = zip.readUInt16LE(eocd + 10);
  let at = zip.readUInt32LE(eocd + 16);
  const found = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error("zip: malformed central directory");
    const flags = zip.readUInt16LE(at + 8);
    const method = zip.readUInt16LE(at + 10);
    const compressed = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    if (!names.includes(name)) continue;
    if (found.has(name)) throw new Error(`zip: '${name}' twice`);
    if (flags & 1) throw new Error(`zip: '${name}' is encrypted`);
    if (size > MAX_ENTRY_BYTES || compressed > MAX_ENTRY_BYTES) throw new Error(`zip: '${name}' is larger than ${MAX_ENTRY_BYTES} bytes`);
    if (zip.readUInt32LE(local) !== 0x04034b50) throw new Error(`zip: '${name}' has no local header`);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(start, start + compressed);
    if (raw.length !== compressed) throw new Error(`zip: '${name}' is truncated`);
    let data: Buffer;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_BYTES });
    else throw new Error(`zip: '${name}' uses compression method ${method}`);
    if (data.length !== size) throw new Error(`zip: '${name}' is ${data.length} bytes, not ${size}`);
    found.set(name, data);
  }
  for (const n of names) if (!found.has(n)) throw new Error(`zip: no '${n}'`);
  return found;
}

/** The release zip, checked and reduced: its three CSVs (strict UTF-8) → the port-list file's inputs. */
export function csvTextsOf(zip: Buffer): string[] {
  const digest = sha256(zip);
  if (digest !== RELEASE.sha256) throw new Error(`the download's sha256 ${digest} is not release ${RELEASE.release}'s pinned ${RELEASE.sha256}: nothing written`);
  const entries = readZipEntries(zip, CSV_ENTRIES);
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  return CSV_ENTRIES.map((n) => utf8.decode(entries.get(n)!));
}

/** Downloads `url` into `file`, at most MAX_ZIP_BYTES, within two minutes. */
async function download(url: string, file: string): Promise<void> {
  const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(120_000) });
  if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status}`);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of res.body) {
    total += chunk.length;
    if (total > MAX_ZIP_BYTES) throw new Error(`download is larger than ${MAX_ZIP_BYTES} bytes`);
    chunks.push(chunk);
  }
  writeFileSync(file, Buffer.concat(chunks), { mode: 0o600 });
}

async function main(args: string[]): Promise<void> {
  const unknown = args.filter((a) => a !== "--accept-terms");
  if (unknown.length > 0) throw new Error(`unknown argument ${unknown.join(" ")} (usage: npm run data:unlocode [-- --accept-terms])`);
  console.log(TERMS_NOTICE);
  const rl = process.stdin.isTTY ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  const accepted = await termsAccepted(args, rl ? (q) => rl.question(q) : null).finally(() => rl?.close());
  if (!accepted) {
    console.error("UNECE's terms were not accepted: nothing was downloaded.");
    process.exitCode = 1;
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "quoteagent-unlocode-"));
  try {
    const zipFile = join(dir, "release.zip");
    console.log(`downloading UN/LOCODE ${RELEASE.release} from ${RELEASE.url}`);
    await download(RELEASE.url, zipFile);
    writePortsFile({ release: RELEASE.release, retrieved: new Date().toISOString().slice(0, 10) }, csvTextsOf(readFileSync(zipFile)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
