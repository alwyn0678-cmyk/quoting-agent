import type { IsoType } from "../../../core/src/places/equipment.js";
import type { ChargeWire, RateLineEnd, RateLineWire, TariffMode } from "../../../core/src/tariff/model.js";
import type { IssueCode } from "../codes.js";

/**
 * The interpreter's intermediate shapes. A line draft is one future rate line with the cell behind it
 * and behind each of its charges; a row outcome is what became of one source data row (research D4):
 * MAPPED to n lines, SKIPPED with a reason, or REJECTED with a code and the cell.
 */

export interface ChargeDraft {
  wire: ChargeWire;
  /** The cell the amount came from ("Sheet!G7"), or a constant's confirmed source cell. */
  cell: string;
}

export interface LineDraft {
  tariffId: string;
  table: number;
  sheet: string;
  /** The source row; null for a column of a matrix table. */
  row: number | null;
  id: string;
  mode: TariffMode;
  carrier: string;
  priceKind: "BUY" | "SELL";
  priority: number;
  origin: RateLineEnd;
  destination: RateLineEnd;
  equipment?: IsoType;
  validFrom: string;
  /** null = open-ended (INGEST_UFN): the line carries no valid_to until the reviewer's end date fills it. */
  validTo: string | null;
  /** The cells the validity came from. */
  validityCells: { from: string; to: string };
  /** Person-confirmed line constants (LTL CW rule and limits, FTL truck, AIR divisor, transit days). */
  constants: Partial<Pick<RateLineWire, "chargeable_weight" | "groupage_limits" | "truck" | "gauge" | "volume_divisor" | "higher_break_rule" | "transit_days">>;
  charges: ChargeDraft[];
  /** Charge codes the sheet says are included in the freight ("incl."), recorded on its receipt (D3). */
  included: string[];
  /** The line's own source cell: its freight amount, or a matrix column's header. */
  cell: string;
}

export type RowOutcome =
  | { sheet: string; table: number; row: number; status: "MAPPED"; lines: string[] }
  | { sheet: string; table: number; row: number; status: "SKIPPED"; reason: string }
  | { sheet: string; table: number; row: number; status: "REJECTED"; code: IssueCode; cell: string };
