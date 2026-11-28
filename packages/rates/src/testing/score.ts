import { Dec } from "../../../core/src/money/dec.js";
import { canonicalJson, type RateLineEnd, type RateLineWire } from "../../../core/src/tariff/model.js";
import type { ImportTariff } from "../tariff.js";

/**
 * Golden-set scoring (research D8): a produced line is correct when its key (mode, carrier, ends,
 * equipment, price kind), its validity and its charges (code, basis, rate, currency, min, max, breaks,
 * bands) all equal an expected line's. Decimals compare by value ("2920.00" = "2920"), charges as a set,
 * lines as a multiset. Used by the in-code golden sheets now and by the G01–G11 generator later.
 */

export interface ExpectedCharge {
  code: string;
  basis: string;
  currency: string;
  rate?: string;
  min?: string;
  max?: string;
  breaks?: { min_kg: string; rate: string }[];
  bands?: { from_kg: string; to_kg?: string; basis: string; rate: string }[];
}

export interface ExpectedLine {
  mode: string;
  carrier: string;
  origin: RateLineEnd;
  destination: RateLineEnd;
  equipment?: string;
  price_kind: "BUY" | "SELL";
  valid_from: string;
  /** null = open-ended (until further notice). */
  valid_to: string | null;
  charges: ExpectedCharge[];
}

const d = (s: string | undefined): string | undefined => (s === undefined ? undefined : Dec.parse(s).toString());

function canonCharge(c: ExpectedCharge): unknown {
  return {
    code: c.code, basis: c.basis, currency: c.currency, rate: d(c.rate), min: d(c.min), max: d(c.max),
    breaks: c.breaks?.map((b) => ({ min_kg: d(b.min_kg), rate: d(b.rate) })),
    bands: c.bands?.map((b) => ({ from_kg: d(b.from_kg), to_kg: d(b.to_kg), basis: b.basis, rate: d(b.rate) })),
  };
}

/** The comparable form of an expected line. */
export function lineSignature(l: ExpectedLine): string {
  const charges = l.charges.map(canonCharge).map((c) => canonicalJson(c)).sort();
  return canonicalJson({
    key: { mode: l.mode, carrier: l.carrier, origin: l.origin, destination: l.destination, equipment: l.equipment ?? null, price_kind: l.price_kind },
    validity: { from: l.valid_from, to: l.valid_to },
    charges,
  });
}

/** A produced line as an expected one (its validity defaulted to its tariff's). */
export function asExpected(t: ImportTariff, l: RateLineWire): ExpectedLine {
  return {
    mode: l.mode, carrier: l.carrier, origin: l.origin, destination: l.destination, ...(l.equipment ? { equipment: l.equipment } : {}),
    price_kind: l.price_kind, valid_from: l.valid_from ?? t.valid_from, valid_to: l.valid_to ?? t.valid_to ?? null,
    charges: l.charges.map((c) => ({
      code: c.code, basis: c.basis, currency: c.currency,
      ...(c.rate !== undefined ? { rate: c.rate } : {}), ...(c.min !== undefined ? { min: c.min } : {}), ...(c.max !== undefined ? { max: c.max } : {}),
      ...(c.breaks ? { breaks: c.breaks } : {}), ...(c.bands ? { bands: c.bands } : {}),
    })),
  };
}

export interface LineScore {
  precision: number;
  recall: number;
  /** Expected lines not produced, and produced lines not expected (their signatures). */
  missing: string[];
  unexpected: string[];
}

export function scoreLines(expected: readonly ExpectedLine[], tariffs: readonly ImportTariff[]): LineScore {
  const want = expected.map(lineSignature);
  const got = tariffs.flatMap((t) => t.lines.map((l) => lineSignature(asExpected(t, l))));
  const pool = [...want];
  const unexpected: string[] = [];
  let hits = 0;
  for (const g of got) {
    const i = pool.indexOf(g);
    if (i >= 0) {
      pool.splice(i, 1);
      hits += 1;
    } else unexpected.push(g);
  }
  return {
    precision: got.length === 0 ? (want.length === 0 ? 1 : 0) : hits / got.length,
    recall: want.length === 0 ? 1 : hits / want.length,
    missing: pool,
    unexpected,
  };
}
