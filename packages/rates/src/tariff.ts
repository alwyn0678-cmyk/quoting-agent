import type { TariffWire } from "../../core/src/tariff/model.js";

/**
 * A candidate tariff as an import produces and stores it: a canonical `TariffWire` whose end date may be
 * open. A line read "until further notice" (INGEST_UFN, blocking) carries no `valid_to`, and neither does
 * its tariff; a reviewer's end date fills both at activation — the database's act (the activation RPC),
 * never the interpreter's. Every other line states its end, and so does a tariff with no open line.
 */
export type ImportTariff = Omit<TariffWire, "valid_to"> & { valid_to?: string };

export const isOpenEnded = (t: ImportTariff): boolean => t.valid_to === undefined || t.lines.some((l) => l.valid_to === undefined);

/** The tariff as activation stores it under a reviewer's end date: the tariff's and every open line's end filled. */
export function closeTariff(t: ImportTariff, validTo: string): TariffWire {
  return { ...t, valid_to: t.valid_to ?? validTo, lines: t.lines.map((l) => (l.valid_to === undefined ? { ...l, valid_to: validTo } : l)) };
}
