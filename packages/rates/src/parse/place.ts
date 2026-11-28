import { isKnownAirport } from "../../../core/src/places/airports.js";
import { isKnownLocode, unlocodeLoaded } from "../../../core/src/places/locodes.js";
import { PORT_LABELS } from "../../../core/src/places/ports.js";
import type { RateLineEnd } from "../../../core/src/tariff/model.js";
import type { PlaceTarget } from "../mapping.js";
import { fail, norm, ok, type Parsed } from "./result.js";

/**
 * Places (research M9, M16): a cell names a line end by a code as written (UN/LOCODE, a listed IATA
 * airport, a zone id), a declared alias, a declared port group, a two-letter country (sea) or a port's
 * canonical name in the core list — after the declared footnote markers are stripped. Comparison is
 * trimmed, single-spaced and case-folded, nothing more: "Tokio" is not "Tokyo" unless a person declared
 * the alias. An unknown place is INGEST_UNKNOWN_PLACE, never a nearest match.
 *
 * A port code as written must also be a port (ASSUMPTIONS.md C5): one of the curated list, or of the UNECE
 * UN/LOCODE list when it is installed (core places/locodes.ts), so "GENOA" or "TOKYO" — the right shape, never
 * a code — is INGEST_UNKNOWN_PLACE rather than a line no request can match. Without the list, a code outside
 * the curated list is accepted unverified: the caller raises INGEST_PLACE_UNVERIFIED for its cell. Aliases,
 * groups and countries are the mapping's declarations and are not checked here.
 */

export type PlaceKind = "port" | "airport" | "zone";

export interface PlaceContext {
  kind: PlaceKind;
  aliases: Readonly<Record<string, PlaceTarget>>;
  groups: Readonly<Record<string, readonly string[]>>;
  stripMarkers?: string;
  /** Zone ids of the tariff's zone tables (kind "zone"). */
  zones?: ReadonlySet<string>;
}

const LOCODE = /^[A-Z]{2}[A-Z2-9]{3}$/;
const PORT_NAMES: ReadonlyMap<string, string> = new Map(Object.entries(PORT_LABELS).map(([code, name]) => [norm(name), code]));

const unknown = (raw: string, why: string) => fail("INGEST_UNKNOWN_PLACE", `'${raw}' ${why}`);

/** A resolved place; `unverified` when it is a port code nothing installed could check (INGEST_PLACE_UNVERIFIED). */
export type PlaceParsed = Parsed<RateLineEnd> & { unverified?: true };

/** INGEST_PLACE_UNVERIFIED's message for the unverified codes of one cell. */
export function unverifiedPlaces(codes: readonly string[]): string {
  const list = codes.map((c) => `'${c}'`).join(", ");
  return `${list} ${codes.length > 1 ? "are not curated ports" : "is not a curated port"}, and no UN/LOCODE list is installed to check `
    + `${codes.length > 1 ? "them" : "it"}: run \`npm run data:unlocode\` to verify`;
}

/** A port code written in a cell, checked against the curated list and the installed UN/LOCODE list. */
function checkedPort(code: string): PlaceParsed {
  if (isKnownLocode(code)) return ok({ unlocode: code });
  if (unlocodeLoaded()) return unknown(code, "is not a port of the UN/LOCODE list or the curated list");
  return { ...ok({ unlocode: code }), unverified: true };
}

/** A code (or group/country target) as the line end of this kind, or null. */
function asEnd(code: PlaceTarget, ctx: PlaceContext): RateLineEnd | null {
  if (typeof code !== "string") {
    if (ctx.kind !== "port") return null;
    if ("group" in code) return Object.hasOwn(ctx.groups, code.group) ? { group: code.group } : null;
    return { country: code.country };
  }
  if (ctx.kind === "port") {
    if (LOCODE.test(code)) return { unlocode: code };
    if (Object.hasOwn(ctx.groups, code)) return { group: code };
    if (/^[A-Z]{2}$/.test(code)) return { country: code };
    return null;
  }
  if (ctx.kind === "airport") return /^[A-Z]{3}$/.test(code) && isKnownAirport(code) ? { iata: code } : null;
  return ctx.zones?.has(code) ? { zone: code } : null;
}

export function resolvePlace(text: string, ctx: PlaceContext): PlaceParsed {
  const stripped = (ctx.stripMarkers ? text.replace(new RegExp(ctx.stripMarkers, "gu"), "") : text).replace(/\s+/g, " ").trim();
  if (stripped === "") return unknown(text.trim(), "is blank");
  const key = norm(stripped);
  const alias = Object.entries(ctx.aliases).find(([k]) => norm(k) === key);
  if (alias) {
    const end = asEnd(alias[1], ctx);
    return end ? ok(end) : unknown(stripped, `is declared as ${JSON.stringify(alias[1])}, which is not a ${ctx.kind} of this tariff`);
  }
  const direct = asEnd(stripped, ctx);
  if (direct) return "unlocode" in direct ? checkedPort(direct.unlocode) : ok(direct);
  if (ctx.kind === "port" && PORT_NAMES.has(key)) return ok({ unlocode: PORT_NAMES.get(key)! });
  const hint = ctx.kind === "airport" && /^[A-Z]{3}$/.test(stripped) ? "is not a listed airport" : `is not a ${ctx.kind} code, a declared alias or a group`;
  return unknown(stripped, hint);
}
