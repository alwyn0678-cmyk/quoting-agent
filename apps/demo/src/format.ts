import type { Amount } from "./data/types.js";

/**
 * Display formatting over the exporter's exact decimal strings — string arithmetic only, never a float,
 * so a figure on the page is the engine's figure. English grouping (the page is in English).
 */

const groupInt = (int: string) => int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** "1680000" → "1,680,000"; "4.32" with min 3 → "4.320". Pads only — never rounds. */
export function num(s: string, minFraction = 0): string {
  const neg = s.startsWith("-");
  const [int = "0", frac = ""] = (neg ? s.slice(1) : s).split(".");
  const f = frac.padEnd(minFraction, "0");
  return `${neg ? "-" : ""}${groupInt(int)}${f ? `.${f}` : ""}`;
}

/** "EUR 6,930.00" — the major string already carries the currency's minor digits. */
export function money(a: Amount): string {
  return `${a.currency} ${num(a.major)}`;
}

/** A price in major units as stored on the tariff ("2550" → "2,550.00"), padded to two places. */
export function unitPrice(major: string, currency: string): string {
  return `${currency} ${num(major, currency === "JPY" ? 0 : 2)}`;
}

/** Air weights sit on the 0.5 kg grid: always one decimal. */
export const kg = (s: string) => `${num(s, 1)} kg`;

/** Road weights as the engine states them: "1,400 kg", "1,140.48 kg" (never padded, never rounded). */
export const wholeKg = (s: string) => `${num(s)} kg`;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-11-04" → "4 Nov 2026" (no time zone involved). */
export function date(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? m} ${y}`;
}

const SERVICES: Record<string, string> = {
  PORT_TO_PORT: "Port to port",
  DOOR_TO_PORT: "Door to port",
  PORT_TO_DOOR: "Port to door",
  DOOR_TO_DOOR: "Door to door",
  UNKNOWN: "Not stated",
};
export const service = (s: string, mode: string) => (mode === "AIR" && s === "PORT_TO_PORT" ? "Airport to airport" : (SERVICES[s] ?? s));

export const yesNo = (b: boolean | null) => (b === null ? "Not stated" : b ? "Yes" : "No");

const FIELDS: Record<string, string> = {
  origin: "origin",
  destination: "destination",
  mode: "mode",
  service: "service",
  containers: "containers",
  pieces: "pieces",
  weight: "weight",
  volume: "volume",
  incoterm: "incoterm",
  ready_date: "ready date",
  stackable: "whether the goods can be stacked",
};
export const field = (f: string) => FIELDS[f] ?? f.replace(/_/g, " ");

/** "procurement@apexcoffee.example" from "Maria Jansen <procurement@apexcoffee.example>". */
export const senderName = (from: string) => from.replace(/\s*<[^>]*>\s*$/, "").trim() || from;
