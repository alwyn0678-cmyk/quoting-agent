import { ROAD_MODES, canonicalJson, loadTariff, type ChargeWire, type RateLineWire } from "../../../core/src/tariff/model.js";
import { addDays } from "../../../core/src/time/dates.js";
import { closeTariff, type ImportTariff } from "../tariff.js";
import { MAX_REVIEWER_SPAN_DAYS } from "../validate.js";
import type { Ctx } from "./context.js";
import type { LineDraft } from "./draft.js";
import { uniqueIds } from "./rows.js";
import { endOf } from "./values.js";
import type { ZonesResult } from "./zones.js";

/**
 * Line drafts → canonical tariffs. Person-confirmed constants join the lines they apply to (each source cell
 * checked against the text it was confirmed from: INGEST_CONSTANT_SOURCE_CHANGED), subject-to
 * charges are resolved or block, every charge code must be the tenant's, duplicate keys with
 * overlapping validity block, and each tariff must pass the strict `loadTariff` — whose every error
 * becomes INGEST_LOADER_ERROR carrying the cell of the line (or zone) it names. An open-ended tariff
 * (INGEST_UFN) is checked closed at the latest end a reviewer may give it (valid_from + 400 days), so
 * what the loader refuses then it would refuse under any reviewer date; it is returned open. Each line's receipt is
 * its `source_ref`: `sha256:<file> · <sheet>!<cell> · <mapping>@<version>` (research D4).
 */

export interface LineProvenance {
  line_id: string;
  tariff_id: string;
  source_ref: string;
  /** The line's own source cell. */
  cell: string;
  /** Each charge's source cell, by charge id. */
  charges: Record<string, string>;
  /** Charge codes included in the freight ("incl."), for the freight charge's receipt (D3). */
  included: string[];
  /** The cells the validity came from (for an open end, the cell that says "until further notice"). */
  validity: { from: string; to: string };
}

/** A carrier's offer id: its name in capitals, separators as "_" ("Moorlinde Stückgut" → MOORLINDE_STUCKGUT). */
export const offerId = (carrier: string): string =>
  carrier.normalize("NFKD").replace(/\p{M}/gu, "").toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "OFFER";

export function applyConstants(ctx: Ctx, drafts: LineDraft[], defaultSheet: string): void {
  const { catalog } = ctx.options;
  for (const c of ctx.mapping.constants) {
    const src = ctx.readAddress(c.source, defaultSheet);
    if (!src.ok) {
      ctx.addOnce(src.code, src.message, src.ref);
      continue;
    }
    if (src.cell.text.trim() === "") {
      ctx.addOnce("INGEST_MAPPING_MISMATCH", `constant ${c.code}: its source cell is empty`, src.cell.ref);
      continue;
    }
    ctx.confirmSource(c.source, defaultSheet, src.cell, `constant ${c.code}`);
    let fuel: ChargeWire["fuel"];
    if (c.basis === "FUEL_INDEX") {
      fuel = c.fuel_rule && catalog.fuel_rules && Object.hasOwn(catalog.fuel_rules, c.fuel_rule) ? catalog.fuel_rules[c.fuel_rule] : undefined;
      if (!fuel) {
        ctx.addOnce("INGEST_SUBJECT_TO_UNRESOLVED", `${c.code}: the rate is subject to a fuel floater, and the tenant has no fuel rule '${c.fuel_rule ?? ""}'`, src.cell.ref);
        continue;
      }
    }
    const wire: ChargeWire = {
      id: c.code, code: c.code, description: c.description ?? c.code, category: c.category, basis: c.basis, currency: c.currency,
      ...(c.rate !== undefined ? { rate: c.rate } : {}), ...(c.min !== undefined ? { min: c.min } : {}), ...(c.max !== undefined ? { max: c.max } : {}),
      ...(c.percent_of ? { percent_of: c.percent_of } : {}), ...(fuel ? { fuel } : {}),
    };
    for (const d of drafts) {
      if (c.tariffs && !c.tariffs.includes(d.tariffId)) continue;
      if (c.equipment && !(d.equipment && c.equipment.includes(d.equipment))) continue;
      d.charges.push({ wire, cell: src.cell.ref });
    }
  }
}

/** Subject-to charges stated in notes (research D3, G01): linked to a tariff, marked not charged, or blocking. */
export function resolveSubjectTo(ctx: Ctx, defaultSheet: string): void {
  for (const s of ctx.mapping.subject_to) {
    const src = ctx.readAddress(s.source, defaultSheet);
    if (!src.ok) {
      ctx.addOnce(src.code, src.message, src.ref);
      continue;
    }
    ctx.confirmSource(s.source, defaultSheet, src.cell, `subject-to ${s.code}`);
    const r = s.resolution;
    if (r && "not_charged" in r) continue;
    if (r && (ctx.options.catalog.tariffs ?? []).includes(r.linked_tariff)) continue;
    const why = r ? `its linked tariff '${r.linked_tariff}' is not one of the tenant's` : "no amount: link it to a tariff or mark it not charged";
    ctx.add("INGEST_SUBJECT_TO_UNRESOLVED", `the rate is subject to ${s.code}, with ${why}`, src.cell.ref);
  }
}

export function checkChargeCodes(ctx: Ctx, drafts: readonly LineDraft[]): void {
  const known = new Set(ctx.options.catalog.charge_codes);
  const first = new Map<string, string>();
  for (const d of drafts) for (const c of d.charges) if (!first.has(c.wire.code)) first.set(c.wire.code, c.cell);
  for (const [code, cell] of first) {
    if (!known.has(code)) ctx.add("INGEST_UNKNOWN_CHARGE_CODE", `charge code ${code} is not in the tenant's charge catalogue`, cell);
  }
}

/** Two lines with one key (research D7, XEN-VAL) and overlapping validity cannot both be in a file. */
export function checkDuplicates(ctx: Ctx, drafts: readonly LineDraft[]): void {
  const groups = new Map<string, LineDraft[]>();
  for (const d of drafts) {
    const key = canonicalJson([d.tariffId, d.mode, d.carrier, d.origin, d.destination, d.equipment ?? null, d.priceKind]);
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  for (const group of groups.values()) {
    group.forEach((b, j) => {
      const a = group.slice(0, j).find((x) => x.validFrom <= endOf(b.validTo) && b.validFrom <= endOf(x.validTo));
      if (!a) return;
      const where = (d: LineDraft) => (d.row === null ? d.cell : `row ${d.row}`);
      ctx.addOnce("INGEST_DUPLICATE_IN_FILE", `${where(b)} repeats ${where(a)}: same carrier, lane${b.equipment ? " and equipment" : ""}, overlapping validity`, b.cell);
    });
  }
}

const sourceRef = (ctx: Ctx, cell: string): string =>
  `sha256:${ctx.grid.file.sha256} · ${cell} · ${ctx.mapping.mapping}@${ctx.mapping.version}`;

/** Drafts → tariffs that pass the loader, and every line's provenance. */
export function buildTariffs(ctx: Ctx, drafts: readonly LineDraft[], zones: ZonesResult): { tariffs: ImportTariff[]; lines: LineProvenance[] } {
  const tariffs: ImportTariff[] = [];
  const lines: LineProvenance[] = [];
  const version = ctx.options.version ?? `m${ctx.mapping.version}-${ctx.grid.file.sha256.slice(0, 12)}`;
  for (const id of [...new Set(drafts.map((d) => d.tariffId))]) {
    const ds = drafts.filter((d) => d.tariffId === id);
    const prov = new Map<string, LineProvenance>();
    const wireLines: RateLineWire[] = ds.map((d) => {
      const charges = uniqueIds(d.charges);
      const ref = sourceRef(ctx, d.cell);
      prov.set(d.id, {
        line_id: d.id, tariff_id: id, source_ref: ref, cell: d.cell, included: d.included, validity: d.validityCells,
        charges: Object.fromEntries(charges.map((c) => [c.wire.id, c.cell])),
      });
      return {
        id: d.id, offer_id: offerId(d.carrier), mode: d.mode, carrier: d.carrier, origin: d.origin, destination: d.destination,
        ...(d.equipment ? { equipment: d.equipment } : {}), priority: d.priority, valid_from: d.validFrom, ...(d.validTo !== null ? { valid_to: d.validTo } : {}),
        ...d.constants, price_kind: d.priceKind, charges: charges.map((c) => c.wire), source_ref: ref,
      };
    });
    const road = ds.some((d) => ROAD_MODES.has(d.mode));
    const open = ds.some((d) => d.validTo === null);
    const wire: ImportTariff = {
      id, tenant_id: ctx.options.tenantId, version, source: { kind: "rate-import", ref: `sha256:${ctx.grid.file.sha256}` },
      valid_from: ds.map((d) => d.validFrom).sort()[0]!, ...(open ? {} : { valid_to: ds.map((d) => d.validTo!).sort().at(-1)! }),
      port_groups: road || ds.every((d) => d.mode === "AIR") ? {} : ctx.mapping.places.groups,
      ...(road ? { zone_tables: zones.tables } : {}),
      lines: wireLines,
    };
    const loaded = loadTariff(open ? closeTariff(wire, addDays(wire.valid_from, MAX_REVIEWER_SPAN_DAYS)) : wire);
    if (loaded.ok) {
      tariffs.push(wire);
      lines.push(...prov.values());
      continue;
    }
    for (const e of loaded.errors) {
      const indexM = /^lines\.(\d+)\./.exec(e);
      const lineM = /line '([^']+)'(?: charge '([^']+)')?/.exec(e);
      const zoneM = /zones? '([^']+)'/.exec(e);
      const p = lineM ? prov.get(lineM[1]!) : indexM ? prov.get(wireLines[Number(indexM[1])]?.id ?? "") : undefined;
      const cell = p ? (lineM?.[2] ? p.charges[lineM[2]] ?? p.cell : p.cell) : zoneM ? zones.cells.get(zoneM[1]!) : undefined;
      ctx.add("INGEST_LOADER_ERROR", `tariff '${id}': ${e}`, cell);
    }
  }
  return { tariffs, lines };
}
