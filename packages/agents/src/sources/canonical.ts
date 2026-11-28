import { loadTariff, type Tariff } from "../../../core/src/tariff/model.js";
import { TariffConfigError, type RpcClient, type TariffQuery, type TariffSource } from "./tariff-source.js";

/** The most snapshots one read returns for a tenant and mode (get_tariff_snapshots returns at most one
 *  more, so an overflow is seen and refused rather than cut). ASSUMPTIONS N7. */
export const MAX_CANONICAL_TARIFFS_PER_READ = 50;

/** One row of get_tariff_snapshots (migration 0036). `tariff` is the canonical TariffWire as activated. */
export interface SnapshotRow {
  snapshot_id: string;
  tariff_id: string;
  version: string;
  content_hash: string;
  tariff: unknown;
}

const todayUtc = (): string => new Date().toISOString().slice(0, 10);

/** PostgREST's "function not found in the schema cache": the database has no get_tariff_snapshots. */
const FUNCTION_NOT_FOUND = "PGRST202";
const isFunctionNotFound = (e: unknown): boolean =>
  typeof e === "object" && e !== null && (e as { code?: unknown }).code === FUNCTION_NOT_FOUND;

/** One structured log line, written as JSON (as ingest/run.ts's run log). */
export type WarnLine = Record<string, unknown>;
const warnToStderr = (line: WarnLine): void => console.warn(JSON.stringify(line));

/**
 * Production canonical source (P2a): the tenant's ACTIVATED tariff snapshots for the request's mode, as in
 * effect on the pricing date — one atomic read (get_tariff_snapshots, migration 0036: per tariff id, the
 * snapshot in effect, so a superseded tariff keeps pricing until its successor's valid_from). Every
 * snapshot runs through the strict loadTariff again: the database stores the tariff, the code decides
 * whether it prices. A snapshot that fails to load is a TariffConfigError naming that snapshot (and only
 * that one) — the run escalates tariff_config_error, it never crashes and never prices around it: a
 * missing tariff could hide a cheaper offer (fail closed, invariant 4). Lanes are matched by the engine,
 * so the read is all of the mode's tariffs, bounded by MAX_CANONICAL_TARIFFS_PER_READ.
 * A database without migration 0036 has no get_tariff_snapshots (PostgREST PGRST202): no snapshot can
 * exist there, so the source logs one structured warning (once per source) and returns none — the legacy
 * cards keep pricing (ASSUMPTIONS N16). Every other error propagates as is (infrastructure: retried).
 */
export class SupabaseCanonicalTariffSource implements TariffSource {
  private warnedMissing = false;

  constructor(
    private readonly client: RpcClient,
    private readonly today: () => string = todayUtc,
    private readonly warn: (line: WarnLine) => void = warnToStderr,
  ) {}

  async snapshot(tenantId: string, q: TariffQuery): Promise<Tariff[]> {
    const { data, error } = await this.client.rpc("get_tariff_snapshots", {
      p_tenant_id: tenantId,
      p_mode: q.mode,
      p_as_of: q.asOf ?? this.today(),
    });
    if (error) {
      if (!isFunctionNotFound(error)) throw error;
      if (!this.warnedMissing) {
        this.warnedMissing = true;
        this.warn({
          level: "warn", event: "canonical_tariffs_unavailable", rpc: "get_tariff_snapshots", code: FUNCTION_NOT_FOUND,
          tenant_id: tenantId, mode: q.mode, detail: "the database has no get_tariff_snapshots (migration 0036): pricing from the legacy rate cards only",
        });
      }
      return [];
    }
    if (!Array.isArray(data)) throw new Error("get_tariff_snapshots did not return a list of snapshot rows");
    const rows = data as SnapshotRow[];
    if (rows.length > MAX_CANONICAL_TARIFFS_PER_READ) {
      throw new TariffConfigError(
        [`more than ${MAX_CANONICAL_TARIFFS_PER_READ} active ${q.mode} tariffs for one tenant (bounded read)`],
        `${q.mode} tariff snapshots`,
      );
    }
    const tariffs: Tariff[] = [];
    const errors: string[] = [];
    for (const row of rows) {
      const name = `snapshot ${row.snapshot_id} (tariff '${row.tariff_id}' version '${row.version}')`;
      const r = loadTariff(row.tariff);
      if (!r.ok) {
        errors.push(...r.errors.map((e) => `${name}: ${e}`));
        continue;
      }
      if (r.tariff.tenant_id !== tenantId || r.tariff.id !== row.tariff_id || r.tariff.version !== row.version) {
        errors.push(`${name}: does not match its row (tenant '${r.tariff.tenant_id}', id '${r.tariff.id}', version '${r.tariff.version}')`);
        continue;
      }
      tariffs.push(r.tariff);
    }
    if (errors.length > 0) throw new TariffConfigError(errors, "activated tariff snapshot");
    return tariffs;
  }
}
