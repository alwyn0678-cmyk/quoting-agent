import { createHash } from "node:crypto";
import YAML from "yaml";
import { z } from "zod";
import {
  CONTAINER_MODES, ChargeBasisSchema, ChargeCategorySchema, ChargeableWeightWireSchema, GaugeWireSchema, GroupageLimitsWireSchema,
  NonNegDecimalSchema,
  TariffModeSchema, TruckWireSchema, canonicalJson,
} from "../../core/src/tariff/model.js";
import { isIsoType } from "../../core/src/places/equipment.js";
import { ZoneWireSchema } from "../../core/src/places/zones.js";
import { issue, type Issue } from "./codes.js";
import { READ_LIMITS } from "./read/checks.js";
import { parseRange, type Grid } from "./read/grid.js";

/**
 * A mapping template (research D2): a versioned, declarative spec of one partner's sheet layout that the
 * interpreter runs — the only thing that turns cells into rate lines. YAML in the repo and fixtures,
 * JSON in the database; both validate against one strict schema (unknown keys are errors, so a typo
 * never silently drops a rule). A version bump is a behaviour change (invariant 8). Nothing here is
 * guessed from the file: locale, date order, tokens, place aliases and every header are declared.
 * `match` is the layout's fingerprint: which files and sheets the template is for.
 */

const regex = z.string().min(1).max(200).refine((s) => {
  try {
    new RegExp(s, "u");
    return true;
  } catch {
    return false;
  }
}, "a valid regular expression");
const idPattern = /^[A-Za-z0-9._:-]+$/;
/** Tariff, zone-table and group ids: short, because line ids are built from them (≤ 80 chars). */
const TariffId = z.string().min(1).max(40).regex(idPattern);
const ZoneId = z.string().min(1).max(80).regex(idPattern);
const MappingId = z.string().min(1).max(60).regex(/^[a-z0-9][a-z0-9._/-]*$/, "lower-case letters, digits and . _ / -");
const ChargeCode = z.string().regex(/^[A-Z0-9_]{1,24}$/, "upper-case letters, digits and _ (≤ 24)");
const ColLetter = z.string().regex(/^[A-Z]{1,3}$/);
/** "B2" (the table's own sheet) or "Sheet name!B2". */
const CellAddr = z.string().regex(/^(?:[^!]{1,31}!)?[A-Z]{1,3}[1-9]\d{0,6}$/, "a cell address: B2 or Sheet!B2");
/** The most cells a mapping range may cover: the largest sheet the reader accepts (READ_LIMITS). */
export const MAX_RANGE_CELLS = READ_LIMITS.maxRowsPerSheet * READ_LIMITS.maxColsPerSheet;
const rangeCells = (r: string): number => {
  const c = parseRange(r);
  return c ? (c.bottom - c.top + 1) * (c.right - c.left + 1) : Infinity;
};
const RangeAddr = z.string().regex(/^[A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})?$/, "a range: A1:C40")
  .refine((r) => rangeCells(r) <= MAX_RANGE_CELLS, `a range of at most ${MAX_RANGE_CELLS} cells (the largest sheet read)`);
const Unlocode = z.string().regex(/^[A-Z]{2}[A-Z2-9]{3}$/);
const Iso = z.string().refine(isIsoType, "an ISO 6346 equipment code from the core table (22G1, 42G1, 45G1, …)");
const headers = z.union([z.string().min(1).max(120), z.array(z.string().min(1).max(120)).min(1).max(10)])
  .transform((h) => (Array.isArray(h) ? h : [h]));
const reason = z.string().min(1).max(120);

export const DateOrderSchema = z.enum(["DMY", "MDY", "YMD", "excel_serial"]);
export type DateOrder = z.infer<typeof DateOrderSchema>;
const dateOrders = z.array(DateOrderSchema).min(1).max(4).refine(
  (o) => o.filter((x) => x !== "excel_serial").length <= 1,
  "at most one day/month order: a date is never read two ways",
);

export const ParseSchema = z.union([
  z.enum(["text", "place", "currency", "money", "decimal", "int", "equipment"]),
  z.object({ date: dateOrders }).strict(),
]);
export type ParseSpec = z.infer<typeof ParseSchema>;

/** Where a column is: by header text (any of; compared trimmed, case- and space-insensitive) or letter. */
const locator = { header: headers.optional(), col: ColLetter.optional() };
const hasOneLocator = (c: { header?: unknown; col?: unknown }) => (c.header === undefined) !== (c.col === undefined);
const ONE_LOCATOR = "exactly one of header and col";

export const ColumnSchema = z.object({
  ...locator,
  parse: ParseSchema.default("text"),
  /** One line per value: "LHR/LGW" with split "/" (research M10). */
  split: z.string().min(1).max(3).optional(),
  /** Blank = NOT_OFFERED unless the column says zero (research O1). */
  blank: z.enum(["not_offered", "zero"]).default("not_offered"),
}).strict().refine(hasOneLocator, ONE_LOCATOR);
export type ColumnSpec = z.infer<typeof ColumnSchema>;

/** What a declared column means. Columns that only inform (Via, Remarks) are ignored with a reason. */
export const ColumnRoleSchema = z.enum([
  "origin", "destination", "carrier", "valid_from", "valid_to", "currency", "transit_days", "equipment",
]);
export type ColumnRole = z.infer<typeof ColumnRoleSchema>;

/** A tariff-level value: a constant, a cell (optionally one capture group of a pattern), or a column. */
const SourceSchema = z.union([
  z.object({ const: z.string().min(1).max(120) }).strict(),
  z.object({ cell: CellAddr, pattern: regex.optional(), date: dateOrders.optional() }).strict(),
  z.object({ column: ColumnRoleSchema }).strict(),
]);
export type Source = z.infer<typeof SourceSchema>;

const ChargeTemplateSchema = z.object({
  code: ChargeCode,
  category: ChargeCategorySchema,
  basis: ChargeBasisSchema,
  description: z.string().min(1).max(120).optional(),
}).strict();
export type ChargeTemplate = z.infer<typeof ChargeTemplateSchema>;

const ChargeColumnSchema = ChargeTemplateSchema.extend({
  ...locator,
  /** Container modes: the equipment lines this column's charge belongs to (default: all of the row). */
  equipment: z.array(Iso).min(1).max(20).optional(),
  /** The charge's currency when the header states it ("THC ZAR"); a cell prefix may not disagree. */
  currency: z.string().length(3).optional(),
  /** PCT_OF only: the charges it is a percentage of ("Maut %" of the freight); its cells are percentages as written. */
  percent_of: z.array(ChargeCode).min(1).max(10).optional(),
  blank: z.enum(["not_offered", "zero"]).default("not_offered"),
}).strict().refine(hasOneLocator, ONE_LOCATOR)
  .refine((c) => (c.basis === "PCT_OF") === (c.percent_of !== undefined), "percent_of goes with basis PCT_OF, and only there");

const LocatorSchema = z.object(locator).strict().refine(hasOneLocator, ONE_LOCATOR);

/** A column listing the charges the freight includes ("BAF, LSS"; "BAF, THC origem"), by their declared names. */
const IncludedSchema = z.object({
  ...locator,
  split: z.string().min(1).max(3).default(","),
  /** Each name the column may hold → the charge code recorded as included (D3); any other name rejects the row. */
  codes: z.record(z.string().min(1).max(60), ChargeCode),
}).strict().refine(hasOneLocator, ONE_LOCATOR);

const TariffPartSchema = z.object({
  id: TariffId,
  mode: TariffModeSchema,
  price_kind: z.enum(["BUY", "SELL"]),
  carrier: SourceSchema,
  /** The sheet default currency; a cell prefix, a currency column or a header overrides it. Optional when
   *  every amount states its own. */
  currency: SourceSchema,
  validity: z.object({ from: SourceSchema.optional(), to: SourceSchema.optional(), ufn: z.literal("block").default("block") }).strict(),
  /** Constant line ends (a road tariff "ab Hamburg"); a column of the same name wins. */
  origin: SourceSchema,
  destination: SourceSchema,
  priority: z.number().int().min(-1000).max(1000),
  /** Person-confirmed line constants from the sheet's conditions (LTL CW rule and limits, FTL truck, AIR divisor). */
  line: z.object({
    chargeable_weight: ChargeableWeightWireSchema.optional(),
    groupage_limits: GroupageLimitsWireSchema.optional(),
    truck: TruckWireSchema.optional(),
    gauge: GaugeWireSchema.optional(),
    volume_divisor: NonNegDecimalSchema.optional(),
    higher_break_rule: z.boolean().optional(),
    transit_days: z.number().int().min(0).max(365).optional(),
    /** The note cells these constants come from. */
    sources: z.array(CellAddr).max(20).optional(),
  }).strict(),
}).strict();

const SkipRowSchema = z.union([
  z.object({ col: ColLetter, regex, reason }).strict(),
  z.object({ row: z.number().int().min(1), reason }).strict(),
]);

const TableSchema = z.object({
  sheet: z.string().min(1).max(31),
  /** Overrides of the mapping's tariff defaults; tables with the same tariff id make one tariff. */
  tariff: TariffPartSchema.partial().optional(),
  layout: z.enum(["rows", "matrix"]).default("rows"),
  /** Joined with " / " after merged cells are filled across their range (research M1). */
  header_rows: z.array(z.number().int().min(1)).min(1).max(5),
  data: z.object({
    start_row: z.number().int().min(1),
    end_row: z.number().int().min(1).optional(),
    stop: z.object({ blank_rows: z.number().int().min(1).max(50) }).strict().optional(),
  }).strict(),
  skip_rows: z.array(SkipRowSchema).max(200).default([]),
  ignore_columns: z.array(z.object({ ...locator, reason }).strict().refine(hasOneLocator, ONE_LOCATOR)).max(100).default([]),
  columns: z.partialRecord(ColumnRoleSchema, ColumnSchema).default({}),
  /** Wide container columns → one line each (research D2). */
  unpivot: z.object({ columns: z.record(z.string().min(1).max(120), Iso), charge: ChargeTemplateSchema }).strict().optional(),
  /** One freight column → one line per row (LCL, FTL). */
  freight: z.object({
    ...locator, charge: ChargeTemplateSchema, min: LocatorSchema.optional(), min_unit: z.enum(["money", "wm"]).default("money"),
  })
    .strict().refine(hasOneLocator, ONE_LOCATOR).optional(),
  /** AIR: N rate, M minimum and Q-break columns, whose minimums come from their headers ("+ 45 kg", "45-99 kg"). */
  breaks: z.object({
    normal: LocatorSchema,
    min: LocatorSchema.optional(),
    columns: z.array(z.string().min(1).max(120)).min(1).max(20),
    charge: ChargeTemplateSchema,
  })
    .strict().optional(),
  /** Road matrix: a weight column down the rows and one line per zone column (research G07). */
  bands: z.object({
    weight: LocatorSchema,
    /** "bis kg" upper bounds only become contiguous whole-kg bands from 0 (research D2). */
    ranges: z.enum(["upper_only", "as_written"]),
    lines: z.record(z.string().min(1).max(120), z.string().min(1).max(80)),
    end: z.enum(["origin", "destination"]),
    basis: z.enum(["PER_100KG", "PER_SHIPMENT"]),
    charge: ChargeTemplateSchema,
  }).strict().optional(),
  /** Road rows: one LTL line per row, its WEIGHT_BAND freight's bands from header columns ("1–100", "101–200" …
   *  EUR per 100 kg; research G08), each header a range as written (the loader names a gap or an overlap). */
  band_columns: z.object({
    columns: z.array(z.string().min(1).max(120)).min(1).max(50),
    basis: z.enum(["PER_100KG", "PER_SHIPMENT"]),
    min: LocatorSchema.optional(),
    /** The first band's "1 kg" reads as 0 kg (chargeable weight is whole kg ≥ 1, so nothing is priced differently). */
    from_zero: z.boolean().default(false),
    charge: ChargeTemplateSchema,
  }).strict().optional(),
  /** Long format, one row per charge (research G02, MSK-RS): rows with the same carrier, ends, equipment and
   *  validity make one line; the code column names each row's charge, the amount column holds it. */
  long: z.object({
    code: LocatorSchema,
    amount: LocatorSchema,
    /** The sheet's code for the freight ("BAS"); a line needs exactly one freight row. */
    freight: z.string().min(1).max(60),
    /** Each code the column may hold → its charge; any other code rejects the row (INGEST_UNKNOWN_CHARGE_CODE). */
    charges: z.record(z.string().min(1).max(60), ChargeTemplateSchema),
  }).strict().refine((l) => Object.hasOwn(l.charges, l.freight), "freight names one of the long table's charges").optional(),
  charges: z.array(ChargeColumnSchema).max(40).default([]),
  included: IncludedSchema.optional(),
}).strict()
  .refine(
    (t) => [t.unpivot, t.freight, t.breaks, t.bands, t.band_columns, t.long].filter(Boolean).length === 1,
    "exactly one of unpivot, freight, breaks, bands, band_columns and long",
  )
  .refine((t) => (t.layout === "matrix") === (t.bands !== undefined), "bands go with layout: matrix, and only there")
  .refine((t) => !t.long || t.charges.length === 0, "a long table's charges come from its code column, not charge columns");
export type TableSpec = z.infer<typeof TableSchema>;

const ConstantSchema = ChargeTemplateSchema.extend({
  rate: NonNegDecimalSchema.optional(),
  currency: z.string().length(3),
  min: NonNegDecimalSchema.optional(),
  max: NonNegDecimalSchema.optional(),
  equipment: z.array(Iso).min(1).max(20).optional(),
  percent_of: z.array(ChargeCode).min(1).max(10).optional(),
  /** FUEL_INDEX: the tenant's fuel rule by name (interpret catalogue); unknown = subject to, unresolved. */
  fuel_rule: z.string().min(1).max(60).optional(),
  /** Only these tariffs (default: every tariff of the mapping). */
  tariffs: z.array(TariffId).min(1).max(20).optional(),
  /** The note cell a person confirmed this charge from (research M12); its text is in `confirmed_sources`. */
  source: CellAddr,
}).strict();
export type ConstantSpec = z.infer<typeof ConstantSchema>;

const ZoneSourceSchema = z.union([
  z.object({ table: ZoneId, const: z.array(ZoneWireSchema).min(1).max(200) }).strict(),
  z.object({
    table: ZoneId, sheet: z.string().min(1).max(31), layout: z.literal("rows"),
    label: ColLetter, prefixes: ColLetter, start_row: z.number().int().min(1), end_row: z.number().int().min(1).optional(),
    country: z.string().regex(/^[A-Z]{2}$/), prefix_len: z.number().int().min(1).max(6), ids: z.record(z.string().min(1).max(120), ZoneId),
  }).strict(),
  z.object({
    table: ZoneId, sheet: z.string().min(1).max(31), layout: z.literal("columns"), header_row: z.number().int().min(1),
    country: z.string().regex(/^[A-Z]{2}$/), prefix_len: z.number().int().min(1).max(6), ids: z.record(z.string().min(1).max(120), ZoneId),
  }).strict(),
]);
export type ZoneSourceSpec = z.infer<typeof ZoneSourceSchema>;

const PlaceTargetSchema = z.union([
  z.string().min(1).max(80),
  z.object({ group: z.string().min(1).max(80).regex(idPattern) }).strict(),
  z.object({ country: z.string().regex(/^[A-Z]{2}$/) }).strict(),
]);
export type PlaceTarget = z.infer<typeof PlaceTargetSchema>;

export const ValueStateSchema = z.enum(["INCLUDED", "NOT_OFFERED", "ON_REQUEST", "SUBJECT_TO"]);

/** A source cell's text as it is confirmed and compared: Unicode NFC, trimmed, every whitespace run one space. */
export const normalizeSourceText = (s: string): string => s.normalize("NFC").trim().replace(/\s+/g, " ");
/** The sha256 (hex) of a source cell's normalised text, as UTF-8. */
export const sourceTextHash = (s: string): string => createHash("sha256").update(normalizeSourceText(s), "utf8").digest("hex");
/** The longest source text a mapping confirms. */
export const MAX_SOURCE_TEXT = 2000;

/** One confirmed source cell: its normalised text and that text's hash (research M12; P2a final review H1). */
const ConfirmedSourceSchema = z.object({
  text: z.string().min(1).max(MAX_SOURCE_TEXT),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
}).strict()
  .refine((c) => c.text === normalizeSourceText(c.text), "text is normalised (NFC, trimmed, single spaces)")
  .refine((c) => c.sha256 === sourceTextHash(c.text), "sha256 is the sha256 of its text");
/** "Sheet!B2": a confirmed source cell always names its sheet. */
const QualifiedCellAddr = z.string().regex(/^[^!]{1,31}![A-Z]{1,3}[1-9]\d{0,6}$/, "a cell with its sheet: Sheet!B2");

const sheetRange = { sheet: z.string().min(1).max(31), range: RangeAddr.optional() };

export const MappingSchema = z.object({
  mapping: MappingId,
  version: z.number().int().min(1).max(999_999),
  match: z.object({
    file: z.array(z.enum(["xlsx", "csv"])).min(1).optional(),
    sheet: regex.optional(),
    header_contains: z.array(z.string().min(1).max(120)).max(20).optional(),
  }).strict(),
  /** A CSV's dialect: declared, never sniffed. */
  csv: z.object({ delimiter: z.string().min(1).max(3), encoding: z.enum(["utf-8", "windows-1252"]) }).strict().optional(),
  formulas: z.enum(["block", "cached"]).default("block"),
  /** Tariff defaults for every table; each table's `tariff` overrides them. */
  tariff: TariffPartSchema.partial().extend({ priority: z.number().int().min(-1000).max(1000).default(0) }),
  tables: z.array(TableSchema).min(1).max(20),
  constants: z.array(ConstantSchema).max(50).default([]),
  subject_to: z.array(z.object({
    code: ChargeCode,
    source: CellAddr,
    resolution: z.union([z.object({ linked_tariff: TariffId }).strict(), z.object({ not_charged: z.literal(true) }).strict()]).optional(),
  }).strict()).max(50).default([]),
  numbers: z.object({
    decimal: z.enum([".", ","]),
    thousands: z.enum([",", ".", " ", "'", ""]),
    strip: z.array(z.string().min(1).max(10)).max(20).default([]),
    /** What a lone separator before exactly three digits ("2,950", "1.850") is in this layout; undeclared, it is ambiguous. */
    three_digit_group: z.enum(["decimal", "thousands"]).optional(),
  }).strict().refine((n) => n.decimal !== n.thousands, "the decimal and thousands separators differ"),
  tokens: z.record(z.string().max(60), ValueStateSchema).default({}),
  places: z.object({
    aliases: z.record(z.string().min(1).max(120), PlaceTargetSchema).default({}),
    groups: z.record(z.string().min(1).max(80).regex(idPattern), z.array(Unlocode).min(1).max(500)).default({}),
    strip_markers: regex.optional(),
  }).strict().default({ aliases: {}, groups: {} }),
  /** Equipment spellings of this layout → ISO 6346 ("20DRY", "40HDRY", "40FT"; research M16), person-confirmed;
   *  they win over the built-in tables. */
  equipment: z.object({ aliases: z.record(z.string().min(1).max(60), Iso) }).strict().optional(),
  zones: z.array(ZoneSourceSchema).max(20).default([]),
  notes: z.array(z.object(sheetRange).strict()).max(20).default([]),
  ignore_sheets: z.array(z.object({ sheet: z.string().min(1).max(31), reason }).strict()).max(50).default([]),
  ignore_tables: z.array(z.object({ ...sheetRange, range: RangeAddr, reason }).strict()).max(50).default([]),
  ignore_cells: z.array(z.object({ ...sheetRange, range: RangeAddr, reason }).strict()).max(50).default([]),
  /** Each cell a constant, a subject-to charge or a line constant comes from ("Sheet!A10"), as a person confirmed it
   *  when the mapping was saved: on every import the cell must still read so (INGEST_CONSTANT_SOURCE_CHANGED). */
  confirmed_sources: z.record(QualifiedCellAddr, ConfirmedSourceSchema)
    .refine((r) => Object.keys(r).length <= 150, "at most 150 confirmed source cells").default({}),
}).strict().superRefine((m, ctx) => {
  m.tables.forEach((t, i) => {
    const merged = { ...m.tariff, ...t.tariff };
    for (const key of ["id", "mode", "price_kind", "carrier"] as const) {
      if (merged[key] === undefined) {
        const message = `${key} is required (mapping tariff or table tariff)`;
        ctx.addIssue({ code: "custom", path: ["tables", i, "tariff", key], message });
      }
    }
    const sources = [
      ["carrier", merged.carrier], ["origin", merged.origin], ["destination", merged.destination], ["currency", merged.currency],
      ["valid_from", merged.validity?.from], ["valid_to", merged.validity?.to],
    ] as const;
    for (const [field, src] of sources) {
      if (src && "column" in src && !Object.hasOwn(t.columns, src.column)) {
        const message = `${field} names column '${src.column}', which the table does not declare`;
        ctx.addIssue({ code: "custom", path: ["tables", i, "columns"], message });
      }
    }
    // The freight shape fits the mode: container columns, air breaks, the road band matrix.
    const mode = merged.mode;
    const shape = t.unpivot ? "unpivot" : t.breaks ? "breaks" : t.bands ? "bands"
      : t.band_columns ? "band_columns" : t.long ? "long" : "freight";
    const single = shape === "freight" || shape === "long";
    const fits = mode === undefined ? true
      : shape === "unpivot" ? CONTAINER_MODES.has(mode)
      : shape === "breaks" ? mode === "AIR"
      : shape === "bands" || shape === "band_columns" ? mode === "LTL"
      : mode !== "AIR" && mode !== "LTL" && (!CONTAINER_MODES.has(mode) || t.columns.equipment !== undefined);
    if (!fits) {
      const without = single && mode && CONTAINER_MODES.has(mode) ? " without an equipment column" : "";
      const message = `${shape === "unpivot" ? "an" : "a"} ${shape} table does not fit mode ${mode}${without}`;
      ctx.addIssue({ code: "custom", path: ["tables", i], message });
    }
  });
});

/** The validated, defaulted mapping as the interpreter runs it. */
export type MappingSpec = z.infer<typeof MappingSchema>;

export type MappingResult = { ok: true; mapping: MappingSpec } | { ok: false; issues: Issue[] };

const invalid = (errors: string[]): MappingResult => ({ ok: false, issues: errors.map((e) => issue("INGEST_MAPPING_INVALID", e)) });

/** A mapping in its JSON form (the database's). */
export function parseMappingJson(input: unknown): MappingResult {
  const r = MappingSchema.safeParse(input);
  if (!r.success) return invalid(r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`));
  return { ok: true, mapping: r.data };
}

/** A mapping in YAML (the repo's and fixtures'): YAML 1.2 core schema, no aliases, no custom tags. */
export function parseMappingYaml(text: string): MappingResult {
  if (text.length > 200_000) return invalid(["the mapping is over 200,000 characters"]);
  const doc = YAML.parseDocument(text, { schema: "core", uniqueKeys: true, prettyErrors: false });
  if (doc.errors.length > 0) return invalid(doc.errors.map((e) => `yaml: ${e.message.split("\n")[0]}`));
  let value: unknown;
  try {
    value = doc.toJS({ maxAliasCount: 0 });
  } catch (e) {
    return invalid([`yaml: ${e instanceof Error ? e.message.split("\n")[0] : "unreadable"}`]);
  }
  return parseMappingJson(value);
}

/** The JSON form stored in the database: the defaulted spec (it parses back to itself). */
export const mappingToJson = (m: MappingSpec): unknown => JSON.parse(JSON.stringify(m));

/** The layout fingerprint: a hash of the `match` block, stable under key order. */
export const mappingFingerprint = (m: Pick<MappingSpec, "match">): string =>
  createHash("sha256").update(canonicalJson(m.match)).digest("hex");

const norm = (s: string): string => s.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
export { norm as normalizeHeader };
/** Rows a fingerprint looks at for its header words. */
const FINGERPRINT_ROWS = 50;

/** Whether a grid has the layout a mapping's fingerprint describes, and why not. */
export function matchMapping(m: Pick<MappingSpec, "match">, grid: Grid): { ok: true } | { ok: false; reasons: string[] } {
  const reasons: string[] = [];
  if (m.match.file && !m.match.file.includes(grid.file.kind)) {
    reasons.push(`file kind ${grid.file.kind} is not ${m.match.file.join(" or ")}`);
  }
  const sheetRe = m.match.sheet ? new RegExp(m.match.sheet, "u") : null;
  const sheets = grid.sheets.filter((s) => !sheetRe || sheetRe.test(s.name));
  if (sheets.length === 0) reasons.push(`no sheet name matches /${m.match.sheet}/`);
  for (const word of m.match.header_contains ?? []) {
    const w = norm(word);
    const found = sheets.some((s) => [...s.cells.values()].some((c) => c.row <= FINGERPRINT_ROWS && norm(c.text) === w));
    if (!found) reasons.push(`no cell reads '${word}' in the first ${FINGERPRINT_ROWS} rows`);
  }
  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}

/** The one saved mapping whose fingerprint fits the grid; none or several is never a guess. */
export function selectMapping(grid: Grid, mappings: readonly MappingSpec[]):
  { kind: "one"; mapping: MappingSpec } | { kind: "none" } | { kind: "ambiguous"; mappings: string[] } {
  const fits = mappings.filter((m) => matchMapping(m, grid).ok);
  if (fits.length === 1) return { kind: "one", mapping: fits[0]! };
  if (fits.length === 0) return { kind: "none" };
  return { kind: "ambiguous", mappings: fits.map((m) => `${m.mapping}@${m.version}`) };
}
