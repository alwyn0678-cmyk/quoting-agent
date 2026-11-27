import Link from "next/link";
import type { Chip, IssueGroup } from "../../src/lib/rates";

/**
 * Small presentational pieces of the Rates pages, safe in server and client components. Everything
 * that comes from an uploaded sheet or the interpreter (codes, cells, messages) renders as React text,
 * never as HTML.
 */

export function RateChip({ chip }: { chip: Chip }) {
  return <span className={`chip ${chip.cls}`}>{chip.text}</span>;
}

/** Imports | Snapshots — the Rates section's own tabs. */
export function RatesTabs({ active }: { active: "imports" | "snapshots" }) {
  return (
    <nav className="subtabs" aria-label="Rates">
      <Link href="/rates" className={active === "imports" ? "on" : ""}>
        Imports
      </Link>
      <Link href="/rates/snapshots" className={active === "snapshots" ? "on" : ""}>
        Snapshots
      </Link>
    </nav>
  );
}

/** Occurrences listed per code before "and N more" — an import can raise one issue per bad cell. */
export const ISSUE_ITEMS_SHOWN = 25;

/** One issue code: its code, plain-English label, and each occurrence's source cell and message. */
export function IssueBody({ group }: { group: IssueGroup }) {
  const shown = group.items.slice(0, ISSUE_ITEMS_SHOWN);
  const more = group.items.length - shown.length;
  return (
    <div className="issuebody">
      <div className="issuehead">
        <span className="label">{group.label}</span>
        <code className="code">{group.code}</code>
        {group.items.length > 1 ? <span className="times">×{group.items.length}</span> : null}
      </div>
      <ul className="occ">
        {shown.map((i, n) => (
          <li key={n}>
            {i.cell ? <code className="cell">{i.cell}</code> : <span className="cell none">no cell</span>}
            {i.message ? <span className="msg">{i.message}</span> : null}
          </li>
        ))}
        {more > 0 ? <li className="more">and {more} more</li> : null}
      </ul>
    </div>
  );
}
