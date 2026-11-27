import { isKnownAirport } from "../../../core/src/places/airports.js";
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

export function resolvePlace(text: string, ctx: PlaceContext): Parsed<RateLineEnd> {
  const stripped = (ctx.stripMarkers ? text.replace(new RegExp(ctx.stripMarkers, "gu"), "") : text).replace(/\s+/g, " ").trim();
  if (stripped === "") return unknown(text.trim(), "is blank");
  const key = norm(stripped);
  const alias = Object.entries(ctx.aliases).find(([k]) => norm(k) === key);
  if (alias) {
    const end = asEnd(alias[1], ctx);
    return end ? ok(end) : unknown(stripped, `is declared as ${JSON.stringify(alias[1])}, which is not a ${ctx.kind} of this tariff`);
  }
  const direct = asEnd(stripped, ctx);
  if (direct) return ok(direct);
  if (ctx.kind === "port" && PORT_NAMES.has(key)) return ok({ unlocode: PORT_NAMES.get(key)! });
  const hint = ctx.kind === "airport" && /^[A-Z]{3}$/.test(stripped) ? "is not a listed airport" : `is not a ${ctx.kind} code, a declared alias or a group`;
  return unknown(stripped, hint);
}
