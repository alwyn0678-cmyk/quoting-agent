import { crossTariffErrors, type Tariff } from "../../../core/src/tariff/model.js";
import { TariffConfigError, type TariffQuery, type TariffSource } from "./tariff-source.js";

/**
 * Several tariff sources behind one port (P2a): the hosted pipeline prices from the legacy rate cards
 * and the activated canonical snapshots together. The result must still be ONE valid snapshot — unique
 * tariff and line ids, bounded carriers (crossTariffErrors, as loadSnapshot) — or it is a
 * TariffConfigError. Every source is asked; an infrastructure error from any of them wins (it propagates,
 * so the durable job retries), else a source's TariffConfigError is the snapshot's (several are joined).
 */
export class CompositeTariffSource implements TariffSource {
  constructor(private readonly sources: readonly TariffSource[]) {}

  async snapshot(tenantId: string, q: TariffQuery): Promise<Tariff[]> {
    const settled = await Promise.allSettled(this.sources.map((s) => s.snapshot(tenantId, q)));
    const failures = settled.flatMap((r) => (r.status === "rejected" ? [r.reason as unknown] : []));
    const infrastructure = failures.find((e) => !(e instanceof TariffConfigError));
    if (infrastructure !== undefined) throw infrastructure;
    const config = failures as TariffConfigError[];
    if (config.length === 1) throw config[0];
    if (config.length > 1) throw new TariffConfigError(config.map((e) => e.message), "tariff sources");
    const tariffs = settled.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
    const errors = crossTariffErrors(tariffs);
    if (errors.length > 0) throw new TariffConfigError(errors, "combined tariff snapshot");
    return tariffs;
  }
}
