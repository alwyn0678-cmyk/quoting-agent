import Link from "next/link";
import type { Chip } from "../../src/lib/rates";
import { Icon } from "./Icon";

/**
 * Small presentational pieces of the Rates pages, safe in server and client components. Everything that comes from an
 * uploaded sheet (file names, carriers, cells) renders as React text, never as HTML.
 */

export function RateChip({ chip }: { chip: Chip }) {
  return <span className={`chip ${chip.cls}`}>{chip.text}</span>;
}

/** Imports | Snapshots — the Rates section's own segmented tabs. */
export function RatesTabs({ active, pending }: { active: "imports" | "snapshots"; pending?: number | null }) {
  return (
    <nav className="seg" aria-label="Rates">
      <Link href="/rates" className={`seg-o${active === "imports" ? " on" : ""}`} aria-current={active === "imports" ? "page" : undefined}>
        <Icon name="sheet" size={14} />
        Imports
        {pending ? <span className="seg-n num">{pending}</span> : null}
      </Link>
      <Link href="/rates/snapshots" className={`seg-o${active === "snapshots" ? " on" : ""}`} aria-current={active === "snapshots" ? "page" : undefined}>
        <Icon name="layers" size={14} />
        Snapshots
      </Link>
    </nav>
  );
}

/** A source cell ("FCL Q1!K5"), or why none is shown. */
export function CellRef({ cell, withheld = false }: { cell: string | null; withheld?: boolean }) {
  if (cell) return <code className="cref">{cell}</code>;
  if (withheld) {
    return (
      <span className="cref none" title="Withheld: the sheet's name may state an amount, and the dashboard never shows one">
        <Icon name="lock" size={11} />
        withheld
      </span>
    );
  }
  return <span className="cref none">no cell</span>;
}
