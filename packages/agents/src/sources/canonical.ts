import { loadTariff, type Tariff } from "../../../core/src/tariff/model.js";
import { TariffConfigError, type RpcClient, type TariffQuery, type TariffSource } from "./tariff-source.js";

/** The most snapshots one read returns for a tenant and mode: get_tariff_snapshots refuses more (QA413,
 *  migration 0039) rather than cut them, and the reader refuses an overflow too. ASSUMPTIONS N7, N20. */
export const MAX_CANONICAL_TARIFFS_PER_READ = 500;

/** One row of get_tariff_snapshots (migrations 0036, 0039). `tariff` is the canonical TariffWire as
 *  activated; `content_hash` is the database's storage hash of it; `canonical_hash` is loadTariff's content
 *  hash as the producer computed it at import — the hash quote receipts name — or null where the reviewer's
 *  end date filled the snapshot (`reviewer_valid_to`, INGEST_UFN: no hash could exist before). */
export interface SnapshotRow {
  snapshot_id: string;
  tariff_id: string;
  version: string;
  content_hash: string;
  canonical_hash: string | null;
  reviewer_valid_to: string | null;
  tariff: unknown;
}

const todayUtc = (): string => new Date().toISOString().slice(0, 10);

/** PostgREST's "function not found in the schema cache": the database has no get_tariff_snapshots. */
const FUNCTION_NOT_FOUND = "PGRST202";
/** get_tariff_snapshots' bounded read: more tariffs than one read returns (migration 0039). */
const TOO_MANY_IN_EFFECT = "QA413";
const errorCode = (e: unknown): unknown => (typeof e === "object" && e !== null ? (e as { code?: unknown }).code : undefined);

/** One structured log line, written as JSON (as ingest/run.ts's run log). */
export type WarnLine = Record<string, unknown>;
const warnToStderr = (line: WarnLine): void => console.warn(JSON.stringify(line));

/**
 * Production canonical source (P2a): the tenant's ACTIVATED tariff snapshots for the request's mode, for a
 * quote made on the as-of date — one atomic read (get_tariff_snapshots, migration 0039: per tariff id, the
 * snapshot in effect on that date, else the active one, started or not — so a superseded tariff keeps
 * pricing until its successor's valid_from, and a tariff that starts later still reaches the engine, which
 * checks every line against the as-of and the ready date, ASSUMPTIONS H4). Every snapshot runs through
 * the strict loadTariff again: the database stores the tariff, the code decides whether it prices — and
 * loadTariff's content hash must be the canonical_hash stored at import, so a receipt names the tariff the
 * reviewer activated, read as it was then (a loader that now reads it differently is caught, not priced).
 * A snapshot that fails to load, or whose hash differs, is a TariffConfigError naming that snapshot (and
 * only that one) — the run escalates tariff_config_error, it never crashes and never prices around it: a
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
    const asOf = q.asOf ?? this.today();
    const tooMany = () => new TariffConfigError(
      [`more than ${MAX_CANONICAL_TARIFFS_PER_READ} ${q.mode} tariffs active or in effect for one tenant on ${asOf} (bounded read)`],
      `${q.mode} tariff snapshots`,
    );
    const { data, error } = await this.client.rpc("get_tariff_snapshots", {
      p_tenant_id: tenantId,
      p_mode: q.mode,
      p_as_of: asOf,
    });
    if (error) {
      // not transient: retrying returns the same refusal, so it is the tenant's configuration
      if (errorCode(error) === TOO_MANY_IN_EFFECT) throw tooMany();
      if (errorCode(error) !== FUNCTION_NOT_FOUND) throw error;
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
    if (rows.length > MAX_CANONICAL_TARIFFS_PER_READ) throw tooMany();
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
      if (row.canonical_hash == null) {
        // only a snapshot whose end the reviewer filled at activation has none (ASSUMPTIONS N19); a missing
        // one anywhere else is a snapshot activated before migration 0039, or a database without it
        if (row.reviewer_valid_to == null) {
          errors.push(`${name}: stored with no canonical hash (activated before migration 0039?) — re-import it`);
          continue;
        }
      } else if (r.tariff.content_hash !== row.canonical_hash) {
        errors.push(`${name}: loadTariff's content hash ${r.tariff.content_hash} is not the canonical hash ${row.canonical_hash} stored at import — the loader reads this snapshot differently now`);
        continue;
      }
      tariffs.push(r.tariff);
    }
    if (errors.length > 0) throw new TariffConfigError(errors, "activated tariff snapshot");
    return tariffs;
  }
}
