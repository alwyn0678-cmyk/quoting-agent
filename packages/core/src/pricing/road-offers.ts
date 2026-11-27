import type { Dec } from "../money/dec.js";
import {
  groupageLoad, pieceOverGauge, truckLoad, type Gauge, type GroupageLimits, type RoadQuantities, type TruckCapacity,
} from "../modes/road.js";
import type { Quantities } from "../modes/modes.js";
import type { NormalizedCargo, NormalizedPiece } from "../request/normalize.js";
import type { RateLine } from "../tariff/model.js";

/**
 * Whether a road rate line can carry this cargo (P1b road; review A H1, M1, M2), before any charge is
 * rated: every piece within the line's gauge, then — LTL — the groupage limits on both stackability
 * branches (with the line's chargeable weight as the offer's quantities), or — FTL — one truck's
 * payload and loading metres. A line that cannot is refused with the facts the escalation states.
 */

export type RoadRefusal =
  | { reason: "stackability_decisive"; detail: string }
  | { reason: "gauge"; mode: string; piece: NormalizedPiece; gauge: Gauge }
  | { reason: "groupage_limit"; road: RoadQuantities; limits: GroupageLimits }
  | { reason: "truck_capacity"; gross_kg: Dec; ldm: Dec | null; truck: TruckCapacity };

export type RoadOffer = { kind: "carried"; quantities: Quantities } | { kind: "refused"; refusal: RoadRefusal };

const ask = (what: string, stacked: string, notStacked: string): RoadRefusal => ({
  reason: "stackability_decisive",
  detail: `whether the goods can be stacked ${what} (${stacked} stacked, ${notStacked} not)`,
});

/** `base`: the mode module's quantities for the request (no chargeable weight). */
export function roadOffer(cargo: NormalizedCargo, base: Quantities, line: RateLine): RoadOffer {
  const piece = line.gauge ? pieceOverGauge(cargo, line.gauge) : null;
  if (piece && line.gauge) return { kind: "refused", refusal: { reason: "gauge", mode: line.mode, piece, gauge: line.gauge } };

  if (line.truck) {
    const t = truckLoad(cargo, line.truck);
    if (t.kind === "over_truck") return { kind: "refused", refusal: { reason: "truck_capacity", gross_kg: t.gross_kg, ldm: t.ldm, truck: line.truck } };
    if (t.kind === "ask_stackable") return { kind: "refused", refusal: ask("decides whether they fit one truck", `${t.stacked_ldm} loading metres`, `${t.not_stacked_ldm}`) };
    return { kind: "carried", quantities: base };
  }

  if (!line.road_cw || !line.groupage_limits) return { kind: "carried", quantities: base };
  const g = groupageLoad(cargo, line.road_cw, line.groupage_limits);
  switch (g.kind) {
    case "fits":
      return { kind: "carried", quantities: { ...base, road: g.road } };
    case "over_limits":
      return { kind: "refused", refusal: { reason: "groupage_limit", road: g.road, limits: line.groupage_limits } };
    case "ask_stackable": {
      const sameWeight = g.stacked.chargeable_kg.cmp(g.not_stacked.chargeable_kg) === 0;
      if (g.because === "weight") return { kind: "refused", refusal: ask("changes the chargeable weight", `${g.stacked.chargeable_kg} kg`, `${g.not_stacked.chargeable_kg} kg`) };
      return {
        kind: "refused",
        refusal: sameWeight
          ? ask("decides whether they fit the groupage limits", `${g.stacked.ldm} loading metres`, `${g.not_stacked.ldm}`)
          : ask("decides whether they fit the groupage limits", `${g.stacked.chargeable_kg} kg`, `${g.not_stacked.chargeable_kg} kg`),
      };
    }
  }
}

const distinct = (xs: string[]): string => [...new Set(xs)].join("; ");
const refused = <R extends RoadRefusal["reason"]>(all: readonly RoadRefusal[], reason: R) =>
  all.filter((r): r is Extract<RoadRefusal, { reason: R }> => r.reason === reason);

/**
 * The request_too_large detail when every offer was refused as too large: one sentence per kind of
 * refusal, each naming the shipment's figures and the limits of every rate that refused it.
 */
export function tooLargeDetail(refusals: readonly RoadRefusal[]): string {
  const sentences: string[] = [];
  const gauge = refused(refusals, "gauge");
  if (gauge.length > 0) {
    const p = gauge[0]!.piece;
    const limits = distinct(gauge.map((r) => `${r.gauge.max_piece_length_cm} × ${r.gauge.max_piece_width_cm} × ${r.gauge.max_piece_height_cm} cm`));
    sentences.push(`a piece of ${p.length_cm} × ${p.width_cm} × ${p.height_cm} cm is over the gauge of every ${gauge[0]!.mode} rate (${limits})`);
  }
  const groupage = refused(refusals, "groupage_limit");
  if (groupage.length > 0) {
    const r = groupage[0]!.road;
    const ldm = groupage.some((o) => o.limits.max_ldm !== null) && r.ldm ? `, ${r.ldm} loading metres` : "";
    const limits = distinct(groupage.map((o) => `${o.limits.max_cw_kg} kg${o.limits.max_ldm ? ` / ${o.limits.max_ldm} ldm` : ""}`));
    sentences.push(`the shipment (chargeable weight ${r.chargeable_kg} kg${ldm}) is above the groupage limit of every LTL rate (${limits})`);
  }
  const trucks = refused(refusals, "truck_capacity");
  if (trucks.length > 0) {
    const t = trucks[0]!;
    const limits = distinct(trucks.map((o) => `${o.truck.max_payload_kg} kg / ${o.truck.max_ldm} ldm`));
    sentences.push(`the shipment (${t.gross_kg} kg${t.ldm ? `, ${t.ldm} loading metres` : ""}) is more than one truck on every FTL rate (${limits})`);
  }
  return sentences.join("; ");
}
