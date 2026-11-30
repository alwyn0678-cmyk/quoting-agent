/**
 * The command palette (dashboard Stage 4): ⌘K or / on every page opens one dialog that searches the company's customers,
 * requests and quotes (search.ts, the dashboard_search RPC) and offers a Go to command for every page of the navigation.
 * Pure logic, tested in palette.test.ts; rendering in app/components/CommandPalette.tsx.
 *
 * Keys: / and ⌘K (Ctrl+K) open it from the page — never from another text field (there / is typed and ⌘K is the
 * field's), the review screen's rule (review.ts keyIntent). Inside, focus stays in its input: ↑ ↓ move through the items
 * and wrap, Enter opens the active one, Esc closes, ⌘K closes; every other key is the input's.
 */
import { NAV, type NavIcon } from "./nav";
import { keyIntent, type KeyInput } from "./review";
import { fold, type SearchResult } from "./search";

export interface PaletteCommand {
  id: string;
  label: string;
  href: string;
  icon: NavIcon;
}

/** Go to … for every page of the navigation, in its order. */
export const PALETTE_COMMANDS: readonly PaletteCommand[] = NAV.flatMap((s) =>
  s.items.map((i) => ({ id: `go:${i.key}`, label: `Go to ${i.label}`, href: i.href, icon: i.icon })),
);

/** Commands whose name holds every word typed (case and accents aside); all of them for an empty query. */
export function matchCommands(commands: readonly PaletteCommand[], query: string): PaletteCommand[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  return commands.filter((c) => words.every((w) => fold(c.label).includes(w)));
}

export type PaletteItem = { kind: "command"; command: PaletteCommand } | { kind: "result"; result: SearchResult };
export interface PaletteGroup {
  label: string;
  items: PaletteItem[];
}

const RESULT_GROUPS: { type: SearchResult["type"]; label: string }[] = [
  { type: "customer", label: "Customers" },
  { type: "request", label: "Requests" },
  { type: "quote", label: "Quotes" },
];

/** The palette's groups in the order the arrows walk them: Go to, then customers, requests and quotes; empty ones left out. */
export function paletteGroups(_query: string, commands: readonly PaletteCommand[], results: readonly SearchResult[]): PaletteGroup[] {
  const groups: PaletteGroup[] = [{ label: "Go to", items: commands.map((command) => ({ kind: "command" as const, command })) }];
  for (const g of RESULT_GROUPS) groups.push({ label: g.label, items: results.filter((r) => r.type === g.type).map((result) => ({ kind: "result" as const, result })) });
  return groups.filter((g) => g.items.length > 0);
}

export type PaletteKey = Pick<KeyInput, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "inEditable" | "isComposing"> & {
  /** Focus is in the palette's own input. */
  inPalette: boolean;
};

/** What a key does to the palette from anywhere on the page: open it, close it (⌘K inside it), or nothing. */
export function openKey(e: PaletteKey, open: boolean): "open" | "close" | null {
  const intent = keyIntent({ ...e, inSearch: e.inPalette }, { canApprove: false, hasReceipts: false });
  if (intent?.kind !== "search") return null;
  if (open) return e.inPalette && e.key.toLowerCase() === "k" ? "close" : null;
  return "open";
}

// ── the search's state: every keystroke takes a ticket; only the answer to the current ticket counts ───────────────
export interface SearchState {
  query: string;
  /** The ticket of the latest keystroke. */
  ticket: number;
  status: "idle" | "busy" | "done" | "error";
  results: readonly SearchResult[];
  /** The ticket the results answer (-1: none). */
  answered: number;
}
export const SEARCH_START: SearchState = { query: "", ticket: 0, status: "idle", results: [], answered: -1 };

export type SearchEvent =
  | { type: "typed"; query: string; ticket: number; searchable: boolean }
  | { type: "answered"; ticket: number; results: readonly SearchResult[] }
  | { type: "failed"; ticket: number };

/** A keystroke takes a new ticket at once (before any debounce); an answer or a failure for any other ticket is dropped. */
export function searchReducer(s: SearchState, e: SearchEvent): SearchState {
  switch (e.type) {
    case "typed":
      return e.searchable
        ? { ...s, query: e.query, ticket: e.ticket, status: "busy" }
        : { query: e.query, ticket: e.ticket, status: "idle", results: [], answered: -1 };
    case "answered":
      return e.ticket === s.ticket ? { ...s, status: "done", results: e.results, answered: e.ticket } : s;
    case "failed":
      return e.ticket === s.ticket ? { ...s, status: "error" } : s;
  }
}

/** The results that answer what is typed now — the only ones offered and opened. */
export function freshResults(s: SearchState): readonly SearchResult[] {
  return s.answered === s.ticket ? s.results : [];
}

/** An earlier answer, shown dimmed while the current one is on its way — never offered, never opened. */
export function staleResults(s: SearchState): readonly SearchResult[] {
  return s.status === "busy" && s.answered !== s.ticket ? s.results : [];
}

export type PaletteAction ={ type: "move"; to: number } | { type: "choose"; index: number } | { type: "close" };

/** What a key does inside the palette's input. */
export function paletteKeyAction(e: Pick<PaletteKey, "key" | "isComposing">, s: { count: number; active: number }): PaletteAction | null {
  if (e.isComposing) return null;
  switch (e.key) {
    case "ArrowDown":
      return s.count > 0 ? { type: "move", to: (s.active + 1) % s.count } : null;
    case "ArrowUp":
      return s.count > 0 ? { type: "move", to: (s.active - 1 + s.count) % s.count } : null;
    case "Enter":
      return s.count > 0 ? { type: "choose", index: Math.min(Math.max(0, s.active), s.count - 1) } : null;
    case "Escape":
      return { type: "close" };
    default:
      return null;
  }
}
