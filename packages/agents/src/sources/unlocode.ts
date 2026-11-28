import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { installUnlocodePorts, unlocodeLoaded } from "../../../core/src/places/locodes.js";

/**
 * The local UN/LOCODE port list (ASSUMPTIONS.md C5). UNECE's data is not distributed with this project
 * (NOTICE): `npm run data:unlocode` downloads it under UNECE's terms and writes this gitignored file. Core
 * stays pure, so the file is read here and installed into core (places/locodes.ts); without it the place
 * checks know the curated list only.
 */
export const UNLOCODE_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "../../../core/src/places/unlocode-ports.json");

/**
 * Installs the port list in `file` when the file exists (true); false, and the curated list only, when it
 * does not. A file that exists but is not a port list fails closed: it throws and nothing is installed.
 */
export function loadUnlocodeFile(file: string): boolean {
  if (!existsSync(file)) return false;
  const data: unknown = JSON.parse(readFileSync(file, "utf8"));
  const ports = typeof data === "object" && data !== null && "ports" in data ? data.ports : undefined;
  if (!Array.isArray(ports)) throw new Error(`${file}: not a UN/LOCODE port list (no "ports" array); re-run npm run data:unlocode`);
  installUnlocodePorts(ports);
  return true;
}

let loaded = false;

/**
 * Before the first request of a process: the list at QUOTEAGENT_UNLOCODE ("off": none — the test suite) or
 * UNLOCODE_FILE. Returns whether a list is installed. A broken file throws on every call, never falls back.
 */
export function ensureLocalUnlocode(env: NodeJS.ProcessEnv = process.env): boolean {
  if (!loaded) {
    const file = env.QUOTEAGENT_UNLOCODE ?? UNLOCODE_FILE;
    if (file !== "off") loadUnlocodeFile(file);
    loaded = true;
  }
  return unlocodeLoaded();
}
