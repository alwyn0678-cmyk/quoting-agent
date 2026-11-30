import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import type { IngestChangeRow, IngestIndex, IngestIssue, IngestWalkthrough, SheetGrid, SheetMarker } from "./data/types";
import { useJson } from "./data/load";
import { Icon, type IconName } from "./icons";
import { date, money, num } from "./format";
import { OptionCard, Why } from "./Trace";
import { BASE, PAGES, RepoLink, Shell } from "./Shell";
import { colLetter, local, parseCell, rowExcerpt, sheetOf, type RowRef } from "./excerpt";

/** From 1100 px the sheet stays in view beside the steps; below it, a reference opens an excerpt in place. */
const SHEET_BESIDE = "(min-width: 1100px)";
const sheetBeside = () => typeof window !== "undefined" && (window.matchMedia?.(SHEET_BESIDE).matches ?? false);

/**
 * The rate-import walkthrough (rate-import/): one golden rate workbook through the real import, step by
 * step — the sheets as sent, the saved mapping, what the importer found, the change report, activation,
 * and a quote priced from it whose receipt points back at a cell of the workbook. Everything shown comes
 * from public/data/ingest (npm run demo:data); clicking a cell reference anywhere highlights it in step 1,
 * on its own tab.
 */

export function RateImportApp() {
  const index = useJson<IngestIndex>("ingest/index.json");
  const id = index.state === "ready" ? (index.value.walkthroughs[0]?.id ?? null) : null;
  const w = useJson<IngestWalkthrough>(id ? `ingest/${encodeURIComponent(id)}.json` : null);
  const failed = index.state === "error" ? index.message : w.state === "error" ? w.message : null;
  return (
    <Shell page="rate-import">
      {failed ? (
        <p className="wrap load-error">The walkthrough could not be loaded ({failed}).</p>
      ) : w.state === "ready" ? (
        <Walkthrough w={w.value} />
      ) : (
        <p className="wrap loading" aria-live="polite">
          Loading the walkthrough…
        </p>
      )}
    </Shell>
  );
}

// --- Cell highlighting -----------------------------------------------------------------------------

interface Highlight {
  cells: string[];
  label: string;
  /** Bumped on every request, so asking for the same cells again scrolls to them again. */
  seq: number;
}

type Show = (cells: string[], label: string) => void;
const ShowCells = createContext<Show>(() => {});
const Walk = createContext<IngestWalkthrough | null>(null);

/** Every cell of a row, for highlighting the whole row in its sheet. */
const rowCells = (g: SheetGrid, row: number) => Array.from({ length: g.rows.reduce((n, r) => Math.max(n, r.length), 0) }, (_, i) => `${g.name}!${colLetter(i + 1)}${row}`);

/** "row 5", or "LCL ZADUR · row 5" in a workbook of several sheets. */
const rowLabel = (w: IngestWalkthrough, at: RowRef) => (w.sheets.length > 1 ? `${at.sheet} · row ${at.row}` : `row ${at.row}`);

/** A cell reference. Beside the sheet (from 1100 px) it lights the cell there without moving the page; below
 *  that it opens the row's excerpt in place. */
function CellLink({ cell, label }: { cell: string; label?: string }) {
  const show = useContext(ShowCells);
  const beside = useSheetBeside();
  const [open, setOpen] = useState(false);
  const id = useId();
  const shown = open && !beside;
  return (
    <>
      <button
        type="button"
        className="cell-link"
        onClick={() => (beside ? show([cell], cell) : setOpen((o) => !o))}
        // Says what it does at this width: light the cell in the sheet beside, or open its row here.
        aria-label={beside ? `Show ${cell} in the sheet` : `${shown ? "Hide" : "Show"} the row of ${cell} here, as sent`}
        aria-expanded={beside ? undefined : shown}
        aria-controls={shown ? id : undefined}
      >
        <Icon name="grid" size={13} />
        <span className="mono">{label ?? cell}</span>
      </button>
      {shown ? <RowExcerpt id={id} at={cell} /> : null}
    </>
  );
}

const sameRow = (a: RowRef | null, b: RowRef) => !!a && a.sheet === b.sheet && a.row === b.row;

/** A row reference (a reconciliation row, a lane's row): lights the row beside the sheet, or sets the excerpt
 *  shown under the list below 1100 px. */
function useRowRef(): [RowRef | null, (at: RowRef) => void, boolean] {
  const show = useContext(ShowCells);
  const w = useContext(Walk)!;
  const beside = useSheetBeside();
  const [row, setRow] = useState<RowRef | null>(null);
  const pick = (at: RowRef) => {
    const g = w.sheets.find((s) => s.name === at.sheet);
    if (beside) {
      if (g) show(rowCells(g, at.row), rowLabel(w, at));
    } else setRow((r) => (sameRow(r, at) ? null : at));
  };
  return [beside ? null : row, pick, beside];
}

/** Whether the sheet is held beside the steps (from 1100 px), following the window as it resizes. */
function useSheetBeside(): boolean {
  const [beside, setBeside] = useState(sheetBeside);
  useEffect(() => {
    const mq = window.matchMedia?.(SHEET_BESIDE);
    const on = () => setBeside(mq?.matches ?? false);
    mq?.addEventListener("change", on);
    return () => mq?.removeEventListener("change", on);
  }, []);
  return beside;
}

/** A few cells of the sheet, as sent: the columns that name the row and the cell referenced (excerpt.ts).
 *  Phrasing content only, so it can sit inside a paragraph or a table cell. */
function RowExcerpt({ id, at }: { id?: string; at: string | RowRef }) {
  const w = useContext(Walk)!;
  const show = useContext(ShowCells);
  const ex = rowExcerpt(w, at);
  const g = w.sheets.find((s) => s.name === ex.sheet);
  const target = ex.cells.find((c) => c.target);
  return (
    <span className="excerpt" id={id} role="group" aria-label={`${ex.sheet}, row ${ex.row}, as sent`}>
      <span className="excerpt-head">
        <span className="label">
          {ex.sheet} · row {ex.row} · as sent
        </span>
        <button
          type="button"
          className="link-button excerpt-full"
          onClick={() => (target ? show([`${ex.sheet}!${target.ref}`], `${ex.sheet}!${target.ref}`) : g ? show(rowCells(g, ex.row), rowLabel(w, { sheet: ex.sheet, row: ex.row })) : undefined)}
        >
          Full sheet
        </button>
      </span>
      {ex.cells.map((c) => (
        <span key={c.ref} className={`excerpt-cell${c.target ? " is-target" : ""}${c.k === "number" || c.k === "date" ? " is-num" : ""}`}>
          <span className="excerpt-ref">{c.ref}</span>
          <span className="excerpt-k">{c.head}</span>
          <span className="excerpt-v">{c.v || "—"}</span>
        </span>
      ))}
    </span>
  );
}

// --- The page --------------------------------------------------------------------------------------

const STEPS = [
  { id: "sheet", label: "The sheets as sent" },
  { id: "mapping", label: "The saved mapping" },
  { id: "found", label: "What the importer found" },
  { id: "changes", label: "The change report" },
  { id: "activation", label: "Activation" },
  { id: "quote", label: "A quote priced from it" },
] as const;

export function Walkthrough({ w }: { w: IngestWalkthrough }) {
  const [hl, setHl] = useState<Highlight | null>(null);
  const seq = useRef(0);
  const show = useCallback<Show>((cells, label) => setHl({ cells, label, seq: ++seq.current }), []);
  const payoff = w.quote?.receipt.lines[0]?.cell ?? null;
  const steps = useMemo(() => STEPS.filter((s) => (s.id === "changes" ? w.change : s.id === "quote" ? w.quote : true)), [w]);
  const n = (id: (typeof STEPS)[number]["id"]) => steps.findIndex((s) => s.id === id) + 1;
  // From 1100 px the sheet holds the left column across every step (the head and quirks of step 1, then
  // steps 2–6): it spans that many grid rows.
  const rows = steps.length + 1;
  return (
    <Walk.Provider value={w}>
      <ShowCells.Provider value={show}>
        <Hero w={w} />
        <Progress steps={steps} />
        <div className="wrap wrap-wide ri-flow" style={{ "--ri-rows": rows } as CSSProperties}>
          <section className="ri-step ri-step-sheet" aria-labelledby="sheet-title">
            <StepHead n={n("sheet")} id="sheet" actor="untrusted" title={w.sheets.length > 1 ? "The workbook as the carrier sent it" : "The sheet as the carrier sent it"} lede={sheetLede(w)} />
            <div className="ri-sheet-col">
              <SheetView w={w} hl={hl} payoff={payoff} />
            </div>
            <div className="ri-step-body">
              <Markers markers={w.markers} active={hl?.label ?? null} />
            </div>
          </section>
          <Step n={n("mapping")} id="mapping" actor="human" title="The saved mapping" lede="A person saved this mapping for the layout once. Every quarter’s file of that layout is read through it, the same way each time. The numbered lines handle the quirks marked in step 1.">
            <MappingView w={w} />
          </Step>
          <Step n={n("found")} id="found" actor="code" title="What the importer found" lede="Every problem is a named code with its cell, and every source row has exactly one outcome. Pick a cell or a row to see it in the sheet.">
            <Findings w={w} />
          </Step>
          {w.change ? (
            <Step n={n("changes")} id="changes" actor="code" title="The change report" lede={`Every charge is compared with the previous quarter’s snapshot, keyed by carrier, lane, equipment and charge. A rate that moves more than ${w.change.jump_threshold_pct} %, or a lane that disappears, is a warning a reviewer must acknowledge.`}>
              <ChangeReport w={w} />
            </Step>
          ) : null}
          <Step n={n("activation")} id="activation" actor="human" title="Activation" lede="A person activates; the database enforces the rest. The reviewer acknowledges each warning code by name, and the activate_rate_import function refuses anything else.">
            <Activation w={w} />
          </Step>
          {w.quote ? (
            <Step n={n("quote")} id="quote" actor="code" title="A quote priced from it" lede="One request through the quoting pipeline against the imported tariffs. Option 1’s ocean freight comes from one cell of the carrier’s sheet, and its receipt says which.">
              <Quote w={w} />
            </Step>
          ) : null}
        </div>
        <Outro w={w} />
      </ShowCells.Provider>
    </Walk.Provider>
  );
}

/** Sticky 01–06 progress: where the reader is, and a jump to any step. */
function Progress({ steps }: { steps: readonly { id: string; label: string }[] }) {
  const [here, setHere] = useState<string>(steps[0]!.id);
  // The current step is the last whose heading has passed the upper 40 % of the screen (a jump lands right too).
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const line = window.innerHeight * 0.4;
      let id = steps[0]!.id;
      for (const s of steps) {
        const el = document.getElementById(s.id);
        if (el && el.getBoundingClientRect().top <= line) id = s.id;
      }
      setHere(id);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [steps]);
  const current = steps.find((s) => s.id === here);
  return (
    <nav className="ri-progress" aria-label="Steps of the walkthrough">
      <div className="wrap wrap-wide ri-progress-inner">
        <ol>
          {steps.map((s, i) => (
            <li key={s.id}>
              <a href={`#${s.id}`} aria-current={here === s.id ? "step" : undefined} aria-label={`Step ${i + 1}: ${s.label}`}>
                <span className="ri-progress-n" aria-hidden="true">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <span className="ri-progress-t" aria-hidden="true">
                  {s.label}
                </span>
              </a>
            </li>
          ))}
        </ol>
        <span className="ri-progress-now" aria-hidden="true">
          {current?.label}
        </span>
      </div>
    </nav>
  );
}

/** The reconciliation summed over every table the mapping reads. */
function totals(w: IngestWalkthrough) {
  const sum = (k: "data_rows" | "mapped" | "skipped" | "rejected" | "lines") => w.reconciliation.reduce((n, t) => n + t[k], 0);
  return { tables: w.reconciliation.length, data_rows: sum("data_rows"), mapped: sum("mapped"), skipped: sum("skipped"), rejected: sum("rejected"), lines: sum("lines") };
}

function sheetLede(w: IngestWalkthrough): string {
  const r = totals(w);
  const where = w.sheets.length > 1 ? `across its ${w.sheets.length} tabs` : "on the grid";
  const rows = r.tables > 0 ? `; ${r.data_rows} data rows${r.tables > 1 ? ` on ${r.tables} tabs` : ""} become ${r.lines} rate lines` : "";
  return `${w.file.name} is golden sheet ${w.golden.id}, one of twelve the importer is tested on: “${w.golden.title}”. ${w.markers.length} quirks are numbered ${where}${rows}. The amounts are fictional buy rates, shown only here, as the carrier’s own cells.`;
}

function Hero({ w }: { w: IngestWalkthrough }) {
  const r = totals(w);
  const q = w.quote;
  const first = q?.pricing.options[0];
  const proof = [
    { value: String(w.markers.length), label: `quirks in one ${w.sheets.length > 1 ? "workbook" : "sheet"}`, sub: "each handled by a mapping line" },
    r.tables > 0 ? { value: `${r.data_rows} = ${r.mapped} + ${r.skipped} + ${r.rejected}`, label: "rows reconciled", sub: "mapped · skipped · rejected" } : null,
    { value: String(w.activation.to_acknowledge.length), label: "warnings a person acknowledges", sub: `${w.activation.blocking.length} blocking` },
    q && first ? { value: String(q.guard.status === "clean" ? 0 : "!"), label: "guard violations on the quote", sub: `${q.guard.lines_checked} lines re-derived independently` } : null,
  ].filter((p): p is { value: string; label: string; sub: string } => p !== null);
  return (
    <section className="hero ri-hero" aria-labelledby="ri-title">
      <div className="wrap ri-hero-grid">
        <div className="ri-hero-copy" data-enter>
          <p className="kicker">Rate import · deterministic, no model</p>
          <h1 id="ri-title">
            {w.title}. <span className="h1-quiet">A saved mapping reads every rate, code checks it, a person activates it.</span>
          </h1>
          <p className="lede">{w.hook}</p>
          <ul className="proof ri-proof" aria-label="What this walkthrough shows">
            {proof.map((p) => (
              <li key={p.label} className="proof-chip">
                <span className="proof-value mono">{p.value}</span>
                <span className="proof-label">
                  {p.label}
                  <span className="proof-sub">{p.sub}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="muted small">
            Built offline by <code className="code">npm run demo:data</code>: the committed golden sheet {w.golden.id} through{" "}
            <RepoLink path="packages/rates/src/index.ts">packages/rates</RepoLink>, the import <code className="code">npm run eval:ingest</code> checks. {w.tenant.name} and every carrier are fictional.
          </p>
        </div>
        {q && first ? <HeroReceipt w={w} /> : null}
      </div>
    </section>
  );
}

/** The payoff in four lines: the cell, the rate line, the snapshot, the quote line. */
function HeroReceipt({ w }: { w: IngestWalkthrough }) {
  const q = w.quote!;
  const l = q.receipt.lines[0]!;
  const o = q.pricing.options[0]!;
  const rows: { k: string; v: ReactNode }[] = [
    { k: "Cell", v: <span className="mono">{l.cell}</span> },
    {
      k: "Rate line",
      v: (
        <>
          {q.receipt.carrier} · {q.reading.origin.code} → {q.reading.destination.code} · {q.reading.containers[0]?.label} · <span className="mono">{l.code}</span>
        </>
      ),
    },
    { k: "Snapshot", v: <span className="mono">{q.receipt.snapshot}</span> },
    { k: "Quote line", v: <>Option {q.receipt.option} · {l.label}</> },
  ];
  return (
    <div className="frame ri-hero-card" data-enter>
      <div className="frame-core">
        <p className="hero-card-label">
          <Icon name="tag" size={14} /> One quote line’s receipt
        </p>
        <ol className="mini-chain">
          {rows.map((r) => (
            <li key={r.k}>
              <span className="mini-k">{r.k}</span>
              <span className="mini-v">{r.v}</span>
            </li>
          ))}
        </ol>
        <div className="ri-hero-total">
          <span className="figure-label">In the total of option {q.receipt.option}</span>
          <span className="figure-value">{money(o.total)}</span>
        </div>
        <a className="button button-ghost" href="#sheet">
          Follow it from the sheet
          <span className="button-icon" aria-hidden="true">
            <Icon name="arrow" size={16} />
          </span>
        </a>
      </div>
    </div>
  );
}

type Actor = "untrusted" | "model" | "code" | "human";
const ACTOR: Record<Actor, string> = { untrusted: "Untrusted input", model: "Model", code: "Code", human: "A person" };

/** A step's heading; it carries the step's anchor and is what the progress bar watches. */
function StepHead({ n, id, actor, title, lede }: { n: number; id: string; actor: Actor; title: string; lede: string }) {
  return (
    <header className="ri-step-head" id={id} data-step={id}>
      <p className="ri-step-meta">
        <span className="ri-step-n mono">{String(n).padStart(2, "0")}</span>
        <span className={`actor actor-chip-${actor}`}>{ACTOR[actor]}</span>
      </p>
      <h2 id={`${id}-title`}>{title}</h2>
      <p className="lede">{lede}</p>
    </header>
  );
}

function Step(props: { n: number; id: string; actor: Actor; title: string; lede: string; children?: ReactNode }) {
  const { n, id, actor, title, lede, children } = props;
  return (
    <section className="ri-step" aria-labelledby={`${id}-title`}>
      <StepHead n={n} id={id} actor={actor} title={title} lede={lede} />
      {children ? <div className="ri-step-body">{children}</div> : null}
    </section>
  );
}

// --- 1. The sheet ----------------------------------------------------------------------------------

/** Column widths in ch from the cells that do not spill: a text cell whose right neighbour is empty spills
 *  over it, as Excel draws it (the title in A1, the currency in B2). */
function layout(g: SheetGrid, marked: ReadonlySet<string>) {
  const cols = g.rows.reduce((n, r) => Math.max(n, r.length), 0);
  const merged = new Map<string, { cs: number; rs: number }>();
  const covered = new Set<string>();
  for (const m of g.merges) {
    const [a = "", b = a] = m.split(":");
    const p = parseCell(a);
    const q = parseCell(b);
    merged.set(`${colLetter(p.col)}${p.row}`, { cs: q.col - p.col + 1, rs: q.row - p.row + 1 });
    for (let r = p.row; r <= q.row; r++) for (let c = p.col; c <= q.col; c++) if (r !== p.row || c !== p.col) covered.add(`${colLetter(c)}${r}`);
  }
  const spillable = (r: number, c: number) => {
    const cell = g.rows[r]?.[c];
    return !!cell && cell.k === "text" && c + 1 < cols && !g.rows[r]?.[c + 1] && !merged.has(`${colLetter(c + 1)}${r + 1}`);
  };
  // A cell carrying a quirk's number is padded for it (about 3ch).
  const widths = Array.from({ length: cols }, (_, c) => {
    let w = 3;
    g.rows.forEach((row, r) => {
      const cell = row[c];
      const a = `${colLetter(c + 1)}${r + 1}`;
      if (merged.has(a) || (cell && spillable(r, c))) return;
      const len = Math.ceil((cell?.v.length ?? 0) * 0.86) + (marked.has(a) ? 3 : 0);
      w = Math.max(w, len);
    });
    return Math.min(w + 1.5, 26);
  });
  return { cols, merged, covered, spillable, widths };
}

/** A typed-as-text example for the legend: the first date the sheets type as text, as the carrier wrote it. */
function typedExample(w: IngestWalkthrough): string | null {
  for (const g of w.sheets) for (const row of g.rows) for (const c of row) if (c?.k === "text" && /^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$/.test(c.v.trim())) return c.v.trim();
  return null;
}

/** The quirk numbers whose first cell is on a sheet. */
const markedOn = (w: IngestWalkthrough, name: string) => w.markers.filter((m) => sheetOf(m.cells[0]!) === name).map((m) => m.n);

function SheetView({ w, hl, payoff }: { w: IngestWalkthrough; hl: Highlight | null; payoff: string | null }) {
  const frameRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const uid = useId();
  // The tab shown: the reader's pick, until a newer highlight asks for a cell on another tab.
  const [picked, setPicked] = useState({ i: 0, seq: 0 });
  const hlSheet = hl?.cells[0] ? w.sheets.findIndex((s) => s.name === sheetOf(hl.cells[0]!)) : -1;
  const active = hl && hl.seq > picked.seq && hlSheet >= 0 ? hlSheet : picked.i;
  const g = w.sheets[active] ?? w.sheets[0]!;
  const first = hl?.cells[0] ?? null;
  const typed = typedExample(w);

  useEffect(() => {
    if (!hl || !first) return;
    const box = boxRef.current;
    const td = box ? [...box.querySelectorAll<HTMLElement>("[data-ref]")].find((el) => el.dataset.ref === first) : undefined;
    if (!box || !td) return;
    const smooth = !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const b = box.getBoundingClientRect();
    const r = td.getBoundingClientRect();
    // Within the sheet: sideways, and down when the sheet is held beside the steps at a short height.
    const down = box.scrollHeight > box.clientHeight && (r.top < b.top + 26 || r.bottom > b.bottom) ? r.top - b.top - (b.height - r.height) / 2 : 0;
    box.scrollBy({ left: r.left - b.left - (b.width - r.width) / 2, top: down, behavior: smooth ? "smooth" : "auto" });
    // Bring the sheet into view when the cell is off screen (a later step, or the quirk cards below it on a phone).
    if (r.top - down < 0 || r.bottom - down > window.innerHeight) frameRef.current?.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "center" });
    td.focus({ preventScroll: true });
    // Only a new request moves the view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hl?.seq]);

  const pick = (i: number) => {
    setPicked({ i, seq: hl?.seq ?? 0 });
    boxRef.current?.scrollTo?.({ left: 0, top: 0 });
  };
  // Tabs, as WAI-ARIA has them: the arrow keys move between them, Home and End jump to the ends.
  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const n = w.sheets.length;
    const to = e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowLeft" ? (i - 1 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : null;
    if (to === null) return;
    e.preventDefault();
    pick(to);
    tabsRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[to]?.focus();
  };

  return (
    <div className="frame sheet-frame" ref={frameRef}>
      <div className="frame-core sheet-core">
        <div className="sheet-bar">
          <p className="sheet-file">
            <Icon name="grid" size={16} />
            <span className="mono">{w.file.name}</span>
            <span className="muted small">
              {(w.file.bytes / 1024).toFixed(1)} KB · {w.file.sheets} sheet{w.file.sheets === 1 ? "" : "s"} · received {date(w.as_of)}
            </span>
          </p>
          <p className="sheet-live small" aria-live="polite">
            {hl ? (
              <>
                Showing <span className="mono">{hl.label}</span>
              </>
            ) : (
              <span className="muted">Click a numbered quirk or any cell reference below</span>
            )}
          </p>
        </div>
        <div className="sheet-scroll" ref={boxRef} tabIndex={0} role="region" aria-label={`Sheet ${g.name} of ${w.file.name}, as sent; scrolls sideways`}>
          {w.sheets.map((s, i) => (
            <div key={s.name} role="tabpanel" id={`${uid}-panel-${i}`} aria-labelledby={`${uid}-tab-${i}`} hidden={i !== active}>
              <SheetTable w={w} g={s} hl={hl} first={first} payoff={payoff} />
            </div>
          ))}
        </div>
        <div className="sheet-foot">
          <div className="sheet-tabs" role="tablist" aria-label={`The sheets of ${w.file.name}`} ref={tabsRef}>
            {w.sheets.map((s, i) => {
              const quirks = markedOn(w, s.name);
              return (
                <button
                  key={s.name}
                  type="button"
                  role="tab"
                  id={`${uid}-tab-${i}`}
                  aria-selected={i === active}
                  aria-controls={`${uid}-panel-${i}`}
                  tabIndex={i === active ? 0 : -1}
                  className={["sheet-tab", i === active ? "is-active" : "", s.hidden ? "is-hidden" : ""].filter(Boolean).join(" ")}
                  title={s.hidden ? "Hidden in the workbook" : undefined}
                  onClick={() => pick(i)}
                  onKeyDown={(e) => onTabKey(e, i)}
                >
                  <span className="mono">{s.name}</span>
                  {s.hidden ? <span className="sheet-tab-note">hidden</span> : null}
                  {quirks.length > 0 ? (
                    <span className="sheet-tab-mk">
                      <span aria-hidden="true">{quirks.join(" ")}</span>
                      <span className="sr-only">{`, quirk${quirks.length === 1 ? "" : "s"} ${quirks.join(", ")}`}</span>
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
          <span className="sheet-key small">
            <span className="key key-num">123</span> a number or date cell (right-aligned, as Excel shows it)
            {typed ? (
              <>
                {" "}
                · <span className="key key-text">{typed}</span> typed as text
              </>
            ) : null}{" "}
            · <span className="key key-hidden" aria-hidden="true" /> hidden in the workbook · <span className="key key-pay" aria-hidden="true"><Icon name="tag" size={10} /></span> priced in step 6
          </span>
        </div>
      </div>
    </div>
  );
}

/** One sheet's grid, as the carrier sent it. */
function SheetTable({ w, g, hl, first, payoff }: { w: IngestWalkthrough; g: SheetGrid; hl: Highlight | null; first: string | null; payoff: string | null }) {
  const at = (a: string) => `${g.name}!${a}`;
  const badges = new Map(w.markers.filter((m) => sheetOf(m.cells[0]!) === g.name).map((m) => [local(m.cells[0]!), m.n]));
  const { cols, merged, covered, spillable, widths } = layout(g, new Set(badges.keys()));
  const hidden = new Set(g.hidden_cols);
  const lit = new Set(hl?.cells ?? []);
  const letters = Array.from({ length: cols }, (_, i) => colLetter(i + 1));
  return (
    <table className={`sheet${g.hidden ? " is-hidden-sheet" : ""}`} style={{ width: `calc(${widths.reduce((s, x) => s + x, 0)}ch + 42px)` }}>
      <caption className="sr-only">
        {`Sheet ${g.name}${g.hidden ? " (hidden in the workbook)" : ""}: ${g.rows.length} rows, columns A to ${letters[letters.length - 1] ?? "A"}. Hidden columns: ${g.hidden_cols.join(", ") || "none"}. Merged: ${g.merges.join(", ") || "none"}.`}
      </caption>
      <colgroup>
        <col className="sheet-rh-col" />
        {widths.map((cw, i) => (
          <col key={i} style={{ width: `${cw}ch` }} />
        ))}
      </colgroup>
      <thead>
        <tr>
          <th scope="col" className="sheet-corner">
            <span className="sr-only">Row</span>
          </th>
          {letters.map((l) => (
            <th key={l} scope="col" className={hidden.has(l) ? "is-hidden" : undefined} title={hidden.has(l) ? `Column ${l} is hidden in the workbook` : undefined}>
              {l}
              {hidden.has(l) ? <span className="sr-only"> (hidden)</span> : null}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {g.rows.map((row, r) => (
          <tr key={r}>
            <th scope="row">{r + 1}</th>
            {letters.map((l, c) => {
              const a = `${l}${r + 1}`;
              if (covered.has(a)) return null;
              const cell = row[c] ?? null;
              const span = merged.get(a);
              const n = badges.get(a);
              const spill = !!cell && spillable(r, c) && Math.ceil(cell.v.length * 0.86) + (n !== undefined ? 3 : 0) > (widths[c] ?? 0) - 2;
              const cls = [
                cell?.k === "number" || cell?.k === "date" ? "is-num" : "",
                hidden.has(l) ? "is-hidden" : "",
                span ? "is-merged" : "",
                spill ? "is-spill" : "",
                n !== undefined ? "has-mk" : "",
                lit.has(at(a)) ? "is-lit" : "",
                at(a) === payoff ? "is-payoff" : "",
              ].filter(Boolean).join(" ");
              return (
                <td key={a} data-ref={at(a)} className={cls || undefined} colSpan={span?.cs} rowSpan={span?.rs} tabIndex={at(a) === first ? -1 : undefined}>
                  {cell && cell.v !== "" ? <span className="sheet-v">{cell.v}</span> : null}
                  {n !== undefined ? (
                    <span className="sheet-mk">
                      <span aria-hidden="true">{n}</span>
                      <span className="sr-only">{`(quirk ${n})`}</span>
                    </span>
                  ) : null}
                  {at(a) === payoff ? (
                    <span className="sheet-pay" title="Option 1 of the quote in step 6 is priced from this cell">
                      <Icon name="tag" size={11} />
                      <span className="sr-only">(priced in step 6)</span>
                    </span>
                  ) : null}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function cellsText(cells: string[]): string {
  const sheets = [...new Set(cells.map(sheetOf))];
  if (sheets.length > 1) {
    // Across tabs: each tab's first cell, and how many more it has there.
    return sheets
      .map((name) => {
        const on = cells.filter((c) => sheetOf(c) === name).map(local);
        return `${name} ${on[0]}${on.length > 1 ? ` +${on.length - 1}` : ""}`;
      })
      .join(" · ");
  }
  const l = cells.map(local);
  return l.length <= 4 ? l.join(", ") : `${l.slice(0, 3).join(", ")} and ${l.length - 3} more`;
}

function Markers({ markers, active }: { markers: SheetMarker[]; active: string | null }) {
  const show = useContext(ShowCells);
  return (
    <ol className="markers" aria-label="The sheet’s quirks">
      {markers.map((m) => (
        <li key={m.n}>
          <button type="button" className="marker" aria-pressed={active === `quirk ${m.n}`} onClick={() => show(m.cells, `quirk ${m.n}`)}>
            <span className="marker-top">
              <span className="marker-n" aria-hidden="true">
                {m.n}
              </span>
              <span className="marker-cat mono">{m.catalogue}</span>
              <span className="marker-cells mono">{cellsText(m.cells)}</span>
            </span>
            <span className="marker-title">
              <span className="sr-only">{`Quirk ${m.n}: `}</span>
              {m.title}
            </span>
            <span className="marker-body">{m.body}</span>
            {m.code ? <span className="marker-code mono">{m.code}</span> : null}
          </button>
        </li>
      ))}
    </ol>
  );
}

// --- 2. The mapping --------------------------------------------------------------------------------

/** A wrapped YAML line continues under its own indentation, two columns in, so the structure still reads. */
function hanging(line: string): CSSProperties {
  const indent = line.length - line.trimStart().length + 2;
  return { paddingLeft: `${indent}ch`, textIndent: `-${indent}ch` };
}

function MappingView({ w }: { w: IngestWalkthrough }) {
  const show = useContext(ShowCells);
  const lines = w.mapping.lines;
  const byLine = new Map<number, SheetMarker[]>();
  for (const m of w.markers) for (const l of m.mapping_lines) byLine.set(l, [...(byLine.get(l) ?? []), m]);
  return (
    <div className="ri-split ri-split-code">
      <div className="frame">
        <div className="frame-core yaml-core">
          <p className="yaml-bar">
            <span className="mono">mapping.yaml</span>
            <span className="muted small">
              {w.mapping.id} · version {w.mapping.version} · comments left out
            </span>
          </p>
          <pre className="yaml" tabIndex={0} role="region" aria-label={`The saved mapping ${w.mapping.id}, version ${w.mapping.version}`}>
            <code>
              {lines.map(({ n, text: t }) => {
                const ms = byLine.get(n) ?? [];
                const cls = ["yaml-line", ms.length > 0 ? "is-marked" : ""].filter(Boolean).join(" ");
                return (
                  <span key={n} className={cls}>
                    <span className="yaml-ln" aria-hidden="true">
                      {n}
                    </span>
                    <span className="yaml-mk">
                      {ms.map((m) => (
                        <button key={m.n} type="button" className="yaml-badge" onClick={() => show(m.cells, `quirk ${m.n}`)} aria-label={`Quirk ${m.n}, ${m.title}: show in the sheet`}>
                          {m.n}
                        </button>
                      ))}
                    </span>
                    <span className="yaml-tx" style={hanging(t)}>{t === "" ? " " : t}</span>
                  </span>
                );
              })}
            </code>
          </pre>
        </div>
      </div>
      <aside className="ri-aside">
        <div className="ri-callout">
          <p className="ri-callout-title">
            <span className="actor actor-chip-model">Model</span>
            The model never produces a rate.
          </p>
          <p>
            Nothing in this import calls a model: the mapping is configuration a person saved, and code reads every cell through it. Next, in P2b, a model may <em>propose</em> a mapping
            for a layout it has not seen. A proposal is used only after a person confirms it, and it can only say where things are. It never produces, edits or approves an amount.
          </p>
        </div>
        <dl className="kv">
          <div className="kv-row">
            <dt>Mapping</dt>
            <dd>
              <code className="code">{w.mapping.id}</code>
            </dd>
          </div>
          <div className="kv-row">
            <dt>Version</dt>
            <dd>{w.mapping.version}: a stored version never changes; a changed mapping is a new version</dd>
          </div>
          <div className="kv-row">
            <dt>Fingerprint</dt>
            <dd>
              <span className="mono small">{w.mapping.fingerprint.slice(0, 16)}…</span> <span className="muted small">the hash of the saved spec, stored with the mapping version</span>
            </dd>
          </div>
          <div className="kv-row">
            <dt>Prices</dt>
            <dd>{w.mapping.price_kind === "BUY" ? "Buy rates: the forwarder’s costs, priced to customers by its margin rules" : "Sell rates: customer prices"}</dd>
          </div>
        </dl>
        <Why label="Why nothing is guessed">
          <p>
            The number format, date orders, tokens such as “incl.”, port aliases and every column are declared, and a column that is neither mapped nor ignored with a reason
            blocks the import.
          </p>
        </Why>
      </aside>
    </div>
  );
}

// --- 3. Findings -----------------------------------------------------------------------------------

function IssueCard({ i }: { i: IngestIssue }) {
  return (
    <li className={`issue issue-${i.severity}`}>
      <p className="issue-head">
        <span className={`sev sev-${i.severity}`}>
          <Icon name={i.severity === "warn" ? "alert" : "stop"} size={13} />
          {i.severity === "warn" ? "Warning" : "Blocks activation"}
        </span>
        <code className="code issue-code">{i.code}</code>
      </p>
      <p className="issue-label">{i.label}</p>
      <p className="issue-msg">{i.message}</p>
      <p className="issue-cell">{i.cell ? <CellLink cell={i.cell} /> : <span className="muted small">No single cell: the whole lane</span>}</p>
    </li>
  );
}

function Findings({ w }: { w: IngestWalkthrough }) {
  const [row, pickRow, beside] = useRowRef();
  return (
    <div className="ri-split">
      <div>
        <h3 className="ri-h3">
          {w.issues.length} issue{w.issues.length === 1 ? "" : "s"} in the sheet
        </h3>
        <ul className="issues">
          {w.issues.map((i, k) => (
            <IssueCard key={k} i={i} />
          ))}
        </ul>
        {w.issues.every((i) => i.severity === "warn") ? (
          <p className="note small">
            {w.issues.length === 1 ? "A warning only: nothing blocks. It waits" : "Warnings only: nothing blocks. Each one waits"} for a named person’s acknowledgement at activation (step 5).
          </p>
        ) : null}
      </div>
      <div>
        {w.reconciliation.map((t) => {
          const mapped = t.rows.filter((r) => r.status === "MAPPED");
          return (
            <section key={t.sheet} className="recon" aria-label={`Reconciliation of ${t.sheet}`}>
              <h3 className="ri-h3">Reconciliation, {t.sheet}</h3>
              <p className="recon-eq">
                <span className="recon-term">
                  <strong>{t.data_rows}</strong> data rows
                </span>
                <span className="recon-op">=</span>
                <span className="recon-term is-mapped">
                  <strong>{t.mapped}</strong> mapped
                </span>
                <span className="recon-op">+</span>
                <span className="recon-term is-skipped">
                  <strong>{t.skipped}</strong> skipped
                </span>
                <span className="recon-op">+</span>
                <span className="recon-term is-rejected">
                  <strong>{t.rejected}</strong> rejected
                </span>
              </p>
              <p className={t.balanced ? "pass" : "fail"}>
                <Icon name={t.balanced ? "check" : "stop"} size={16} />
                {t.balanced ? "Balanced: every source row has exactly one outcome." : "Does not add up: the import is blocked."}
              </p>
              <ol className="recon-rows" aria-label="Each data row’s outcome">
                {t.rows.map((r) => (
                  <li key={r.row}>
                    <button
                      type="button"
                      className={`recon-row is-${r.status.toLowerCase()}`}
                      onClick={() => pickRow({ sheet: t.sheet, row: r.row })}
                      aria-pressed={beside ? undefined : sameRow(row, { sheet: t.sheet, row: r.row })}
                      aria-label={`Row ${r.row}: ${r.status === "MAPPED" ? `${r.lines} rate lines` : `${r.status.toLowerCase()}, ${r.reason}`}. ${beside ? "Show it in the sheet" : "Show its cells here"}`}
                    >
                      <span className="mono">Row {r.row}</span>
                      <span>{r.status === "MAPPED" ? `${r.lines} line${r.lines === 1 ? "" : "s"}` : `${r.status === "SKIPPED" ? "skipped" : "rejected"}: ${r.reason}`}</span>
                    </button>
                  </li>
                ))}
              </ol>
              {row !== null && row.sheet === t.sheet && t.rows.some((r) => r.row === row.row) ? <RowExcerpt at={row} /> : null}
              <p className="recon-lines">
                {mapped.map((r) => r.lines).join(" + ")} = <strong>{t.lines} rate lines</strong>
                <span className="muted small block">
                  {mapped.every((r) => r.lines === 1) ? "One rate line per mapped row." : "One line per equipment column with an amount; a blank cell makes none."}
                </span>
              </p>
              {Object.keys(t.skipped_by_reason).length > 0 ? (
                <p className="muted small">Skipped by reason: {Object.entries(t.skipped_by_reason).map(([k, v]) => `${k} ${v}`).join(", ")}. A skip needs a reason the mapping declares.</p>
              ) : null}
            </section>
          );
        })}
      </div>
    </div>
  );
}

// --- 4. The change report --------------------------------------------------------------------------

function DeltaBar({ pct, limit, max }: { pct: string; limit: number; max: number }) {
  const v = Math.abs(Number(pct));
  const over = v > limit;
  return (
    <span className={`dbar${over ? " is-over" : ""}`}>
      <span className="dbar-track" aria-hidden="true">
        <span className="dbar-fill" style={{ width: `${(v / max) * 100}%` }} />
        <span className="dbar-limit" style={{ left: `${(limit / max) * 100}%` }} />
      </span>
      <span className="dbar-v mono">{pct} %</span>
    </span>
  );
}

interface LaneGroup {
  key: string;
  bucket: IngestChangeRow["bucket"];
  carrier: string;
  origin: string;
  destination: string;
  equipment: string[];
  charges: string[];
  rows: RowRef[];
}

function laneGroups(rows: IngestChangeRow[]): LaneGroup[] {
  const out = new Map<string, LaneGroup>();
  for (const r of rows) {
    if (r.bucket === "CHANGED") continue;
    const key = [r.bucket, r.carrier, r.origin, r.destination].join("|");
    const g = out.get(key) ?? { key, bucket: r.bucket, carrier: r.carrier, origin: r.origin, destination: r.destination, equipment: [], charges: [], rows: [] };
    if (r.equipment && !g.equipment.includes(r.equipment)) g.equipment.push(r.equipment);
    if (!g.charges.includes(r.charge)) g.charges.push(r.charge);
    const row = r.cell ? { sheet: sheetOf(r.cell), row: parseCell(local(r.cell)).row } : null;
    if (row !== null && !g.rows.some((x) => sameRow(x, row))) g.rows.push(row);
    out.set(key, g);
  }
  return [...out.values()];
}

function ChangeReport({ w }: { w: IngestWalkthrough }) {
  const c = w.change!;
  const [row, pickRow, beside] = useRowRef();
  const changed = c.rows.filter((r) => r.bucket === "CHANGED");
  const limit = Number(c.jump_threshold_pct);
  const max = Math.max(limit, ...changed.map((r) => Math.abs(Number(r.delta_pct ?? 0)))) * 1.12;
  const tiles: { key: keyof typeof c.counts; label: string }[] = [
    { key: "CHANGED", label: "changed" },
    { key: "ADDED", label: "added" },
    { key: "REMOVED", label: "removed" },
    { key: "VALIDITY_ONLY", label: "new dates only" },
  ];
  return (
    <div className="stack-lg">
      <p className="ri-against">
        This sheet’s {c.current.lines} lines against <strong>{c.previous.label}</strong>: {c.previous.lines} lines valid{" "}
        <span className="nowrap">{date(c.previous.valid_from)}</span> – <span className="nowrap">{date(c.previous.valid_to)}</span>, read by{" "}
        <span className="mono nowrap">{c.previous.mapping}</span>.
      </p>
      <ul className="tiles" aria-label="Charges compared">
        {tiles.map((t) => (
          <li key={t.key} className={`tile tile-${t.key.toLowerCase()}`}>
            <span className="tile-v mono">{c.counts[t.key]}</span>
            <span className="tile-l">{t.label}</span>
          </li>
        ))}
      </ul>
      <div className="ri-split ri-split-wide">
        <div>
          <h3 className="ri-h3">Changed rates, largest move first</h3>
          <div className="table-wrap">
            <table className="chg">
              <thead>
                <tr>
                  <th scope="col">Carrier and lane</th>
                  <th scope="col">Equipment</th>
                  <th scope="col">Charge</th>
                  <th scope="col" className="num">
                    Δ against {c.previous.label}
                  </th>
                  <th scope="col">Cell</th>
                </tr>
              </thead>
              <tbody>
                {changed.map((r, k) => (
                  <tr key={k} className={Math.abs(Number(r.delta_pct)) > limit ? "is-jump" : undefined}>
                    <th scope="row">
                      {r.carrier}
                      <span className="block muted small">
                        {r.origin} → {r.destination}
                      </span>
                    </th>
                    <td data-label="Equipment">{r.equipment}</td>
                    <td data-label="Charge" className="mono">
                      {r.charge}
                    </td>
                    <td data-label="Δ" className="num">
                      {r.delta_pct ? <DeltaBar pct={r.delta_pct} limit={limit} max={max} /> : "—"}
                    </td>
                    <td data-label="Cell">{r.cell ? <CellLink cell={r.cell} /> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small">
            The bar marks the {c.jump_threshold_pct} % jump threshold. The amounts are the forwarder’s buy rates: this page shows them only as the carrier’s own cells, so each
            row links to its cell instead.
          </p>
        </div>
        <div>
          <h3 className="ri-h3">Lanes added and dropped</h3>
          <ul className="lanes">
            {laneGroups(c.rows).map((g) => (
              <li key={g.key} className={`lane lane-${g.bucket.toLowerCase()}`}>
                <span className="lane-bucket">{g.bucket === "ADDED" ? "Added" : "Dropped"}</span>
                <span className="lane-name">
                  <strong>{g.carrier}</strong> · {g.origin} → {g.destination}
                </span>
                <span className="lane-what small">
                  {g.equipment.length > 0 ? `${g.equipment.join(", ")} · ` : ""}
                  <span className="mono">{g.charges.join(", ")}</span>
                </span>
                {g.rows.length > 0 ? (
                  <span className="lane-cells">
                    {g.rows.map((r) => (
                      <button
                        key={`${r.sheet}!${r.row}`}
                        type="button"
                        className="cell-link"
                        aria-pressed={beside ? undefined : sameRow(row, r)}
                        aria-label={`${rowLabel(w, r)}: ${beside ? "show it in the sheet" : "show its cells here"}`}
                        onClick={() => pickRow(r)}
                      >
                        <Icon name="grid" size={13} />
                        <span className="mono">{rowLabel(w, r).replace(/^row/, "Row")}</span>
                      </button>
                    ))}
                  </span>
                ) : (
                  <span className="muted small">Only in the previous quarter’s sheet</span>
                )}
                {row !== null && g.rows.some((r) => sameRow(row, r)) ? <RowExcerpt at={row} /> : null}
              </li>
            ))}
          </ul>
          <h3 className="ri-h3">To acknowledge</h3>
          <ul className="issues">
            {c.warnings.map((i, k) => (
              <IssueCard key={k} i={i} />
            ))}
          </ul>
        </div>
      </div>
      <Why label="Where the previous quarter comes from">
        <p>
          {c.previous.label} is a fixture made for this page: {w.golden.id}’s own workbook at that quarter’s dates and rates, read through{" "}
          <span className="mono">{c.previous.mapping}</span> into {c.previous.lines} lines. Here the diff runs offline against it. In production its base is the database’s
          active snapshots of the mapping, which the import records and activation checks again (step 5).
        </p>
      </Why>
    </div>
  );
}

// --- 5. Activation ---------------------------------------------------------------------------------

const RULES: { icon: IconName; title: string; body: (w: IngestWalkthrough) => string; proof: string; source: string }[] = [
  {
    icon: "person",
    title: "Reviewer only",
    body: () => "Only a signed-in user of the tenant can activate. Anonymous callers and the service role cannot even execute the function.",
    proof: "supabase/tests/p2a_rate_import_activate.sql",
    source: "supabase/migrations/0039_rate_ingestion_diff_base.sql",
  },
  {
    icon: "repeat",
    title: "Idempotent",
    body: () => "A second call, even with other acknowledgements, returns the first activation’s result and writes nothing.",
    proof: "supabase/tests/p2a_rate_import_activate.sql",
    source: "supabase/migrations/0039_rate_ingestion_diff_base.sql",
  },
  {
    icon: "scale",
    title: "The diff base is checked",
    body: (w) => `The import names the snapshots its diff was computed against. If the mapping’s active set has changed since, activation is refused and the import must be re-run, so ${w.change ? "the change report in step 4" : "the change report"} is the one being approved.`,
    proof: "supabase/tests/p2a_rate_diff_base.sql",
    source: "supabase/migrations/0039_rate_ingestion_diff_base.sql",
  },
  {
    icon: "layers",
    title: "The old snapshot is retired by supplier mapping",
    body: (w) =>
      w.activation.supersedes
        ? `Every active snapshot from the same mapping is superseded, even under another tariff id: here ${w.activation.supersedes.label}, from ${date(w.activation.supersedes.from)}. A lane dropped from the new sheet cannot stay live.`
        : "Every active snapshot from the same mapping is superseded, even under another tariff id.",
    proof: "supabase/tests/p2a_rate_supersede_mapping.sql",
    source: "supabase/migrations/0039_rate_ingestion_diff_base.sql",
  },
  {
    icon: "lock",
    title: "Frozen afterwards",
    body: () => "Imports, snapshots and mappings are evidence: no API role can edit or delete them, whatever grants exist later. The only change is active → superseded, inside a later activation.",
    proof: "supabase/tests/p2a_rate_freeze.sql",
    source: "supabase/migrations/0036_rate_ingestion.sql",
  },
];

const STATE: Record<IngestWalkthrough["activation"]["status"], string> = { blocked: "Blocked", needs_acknowledgement: "Needs acknowledgement", ready: "Ready" };

/** The dashboard shots of this import (public/shots, recorded in its manifest.json). */
const SHOTS = [
  {
    file: "rates-review",
    alt: "The QuoteAgent dashboard reviewing the G10 import (sheet.xlsx, mapping kopjeveld/durban-export v1, an FCL and an LCL tariff): Needs 1 acknowledgement, the rows equation 10 = 10 mapped + 0 skipped + 0 rejected → 10 rate lines, 16 charges added, the hidden-sheet warning ticked with its cell Old rates (do not use)!A1, the cell’s amounts masked, and Activate import enabled.",
  },
  {
    file: "rates-activated",
    alt: "The same import after activation: Activated, two snapshots written, who activated it and when, the warning they acknowledged, the reconciliation and the diff as reviewed.",
  },
] as const;

function Activation({ w }: { w: IngestWalkthrough }) {
  const a = w.activation;
  // The trial imports the sheet with no earlier quarter, so only the sheet's own warnings need acknowledging.
  const sheetWarnings = w.issues.filter((i) => i.severity === "warn").length;
  const what = w.sheets.length > 1 ? "workbook" : "sheet";
  return (
    <div className="stack-lg">
      <ol className="act-flow" aria-label="From stored import to active snapshot">
        <li className="act-node">
          <span className="act-label">Stored import</span>
          <span className={`state state-${a.status}`}>{STATE[a.status]}</span>
          <span className="small muted">
            {a.to_acknowledge.length} warning code{a.to_acknowledge.length === 1 ? "" : "s"}, {a.blocking.length} blocking
          </span>
        </li>
        <li className="act-node act-human">
          <span className="act-label">
            <span className="actor actor-chip-human">A person</span> acknowledges, by name
          </span>
          <span className="act-codes">
            {a.to_acknowledge.map((c) => (
              <span key={c.code} className="chip" title={c.code}>
                <Icon name="check" size={12} />
                {c.label}
              </span>
            ))}
          </span>
        </li>
        <li className="act-node">
          <span className="act-label">Then</span>
          <span className={`state state-${a.after_acknowledgement}`}>{STATE[a.after_acknowledgement]}</span>
          <span className="small muted">
            <code className="code">activate_rate_import</code>
          </span>
        </li>
        {a.snapshots.length > 0 ? (
          <li className="act-node act-done">
            <span className="act-label">{a.snapshots.length === 1 ? "Active snapshot" : `${a.snapshots.length} active snapshots`}</span>
            <span className="mono act-version">{[...new Set(a.snapshots.map((s) => s.version))].join(", ")}</span>
            {a.snapshots.map((s) => (
              <span key={s.tariff} className="small muted">
                {a.snapshots.length > 1 ? <span className="mono">{s.tariff} · </span> : null}
                {s.lines} lines · {date(s.valid_from)} – {date(s.valid_to)}
              </span>
            ))}
            <span className="small muted mono">{a.snapshots[0]!.mapping}</span>
          </li>
        ) : null}
      </ol>
      <ul className="rules" aria-label="What the database enforces">
        {RULES.map((r) => (
          <li key={r.title} className="rule">
            <span className="rule-icon" aria-hidden="true">
              <Icon name={r.icon} size={18} />
            </span>
            <div className="rule-text">
              <h3>{r.title}</h3>
              <p>{r.body(w)}</p>
            </div>
            <p className="rule-proof">
              <RepoLink path={r.source}>{r.source.split("/").pop()}</RepoLink>
              <span>
                proof <RepoLink path={r.proof}>{r.proof.split("/").pop()}</RepoLink>
              </span>
            </p>
          </li>
        ))}
      </ul>
      <figure className="ri-shots">
        <div className="ri-shots-row">
          {SHOTS.map((s) => (
            // A whole 1440 × 900 window: shown at the step's width, and opened full size on a click.
            <a key={s.file} className="shot-frame shot-link" href={`${BASE}shots/${s.file}.webp`} aria-label={`${s.alt} Open the full-size screenshot.`}>
              <img
                src={`${BASE}shots/${s.file}.webp`}
                width={2000}
                height={1250}
                srcSet={`${BASE}shots/${s.file}-1200w.webp 1200w, ${BASE}shots/${s.file}.webp 2000w`}
                sizes="(min-width: 1100px) 46vw, calc(100vw - 32px)"
                alt={s.alt}
                loading="lazy"
                decoding="async"
              />
            </a>
          ))}
        </div>
        <figcaption className="small muted">
          The same {what} in the dashboard, running <code className="code">npm run trial</code> on a local stack where no earlier quarter is active: only the {what}’s own{" "}
          {sheetWarnings === 1 ? "warning waits for a person, who acknowledges it" : `${sheetWarnings} warnings wait for a person, who acknowledges each`} by name and activates the import. Its
          diff counts one row per charge of the new rate lines; the dashboard masks every amount. Click a screenshot to open it full size.
        </figcaption>
      </figure>
      <Why label="Why this page has no database">
        <p>
          This page is static: the states above are what <code className="code">packages/rates</code> computes for this import, and the five rules are the database’s (the
          activation function and the freeze triggers), each proven by a test in <code className="code">supabase/tests</code>. The dashboard above activates this same {what} on a
          local Supabase stack, and <code className="code">npm run eval:ingest-e2e</code> activates three other golden sheets the same way and prices from the stored snapshots.
        </p>
      </Why>
    </div>
  );
}

// --- 6. The quote ----------------------------------------------------------------------------------

const BASIS: Record<string, string> = { PER_CONTAINER: "per container", PER_TEU: "per TEU", PER_SHIPMENT: "per shipment", PER_WM: "per W/M" };
const basis = (b: string) => BASIS[b] ?? b.toLowerCase().replace(/_/g, " ");

function Quote({ w }: { w: IngestWalkthrough }) {
  const q = w.quote!;
  const o = q.pricing.options[0]!;
  const others = q.pricing.options.slice(1);
  const freight = q.receipt.lines[0]!;
  const fx = o.fx[0];
  const reading = q.reading;
  return (
    <div className="stack-lg">
      <div className="ri-split">
        <div className="stack">
          <h3 className="ri-h3">The request</h3>
          <div className="mail">
            <dl className="mail-head">
              <div>
                <dt>From</dt>
                <dd>{q.email.from}</dd>
              </div>
              <div>
                <dt>Subject</dt>
                <dd>{q.email.subject}</dd>
              </div>
            </dl>
            <p className="mail-body">{q.email.body}</p>
          </div>
          <dl className="kv">
            <div className="kv-row">
              <dt>Read as</dt>
              <dd>
                {reading.mode} · <code className="code">{reading.origin.code}</code> → <code className="code">{reading.destination.code}</code> ·{" "}
                {reading.containers.map((c) => `${c.qty} × ${c.label}`).join(", ")}
              </dd>
            </div>
            <div className="kv-row">
              <dt>Cargo ready</dt>
              <dd>{reading.ready_date ? date(reading.ready_date) : "Not stated"}</dd>
            </div>
            <div className="kv-row">
              <dt>Priced on</dt>
              <dd>
                {date(q.pricing.pricing_date)}, requested {date(q.as_of)}
              </dd>
            </div>
          </dl>
          <p className="note small">No model ran here: this email was written for the page, so its hand-written gold reading stands in for the extraction.</p>
          <Why>
            <p>
              The email has no recorded model run, so its gold reading (the request a perfect extraction gives, written by hand in the golden set’s format) stands in for the
              extraction, and the reply’s language and tone are fixed. Everything else is the real pipeline: the checks, pricing, the independent guard and the reply. The
              forwarder’s FX snapshot is re-dated to the request date, as the CLI’s demo mode does.
            </p>
          </Why>
        </div>
        <div className="stack">
          <h3 className="ri-h3">What the customer is quoted</h3>
          <OptionCard o={o} />
          {others.length > 0 ? (
            <p className="muted small">
              Also offered: {others.map((x) => `option ${x.n} ${money(x.total)}`).join(", ")}, the other carriers on the lane.
            </p>
          ) : null}
          <p className={q.guard.status === "clean" ? "pass" : "fail"}>
            <Icon name={q.guard.status === "clean" ? "shield" : "stop"} size={16} />
            Guard: {q.guard.status === "clean" ? "0 violations" : "violation"}, {q.guard.lines_checked} line{q.guard.lines_checked === 1 ? "" : "s"} and {q.guard.fx_checked} FX conversion{q.guard.fx_checked === 1 ? "" : "s"} re-derived independently.
          </p>
        </div>
      </div>

      <section className="chain-wrap" aria-labelledby="chain-title">
        <h3 id="chain-title" className="ri-h3">
          The receipt: from the quote line back to the cell
        </h3>
        <ol className="chain">
          <li className="chain-node chain-cell">
            <span className="chain-k">The carrier’s cell</span>
            <span className="chain-big mono">{freight.cell}</span>
            <span className="small">
              {q.receipt.carrier} · {freight.label.toLowerCase()}, {reading.containers[0]?.label}
            </span>
            <CellLink cell={freight.cell} label="Show it in the sheet" />
          </li>
          <li className="chain-node">
            <span className="chain-k">The rate line</span>
            <span className="chain-v">
              {q.receipt.carrier} · {reading.origin.code} → {reading.destination.code} · {reading.containers[0]?.label} · <span className="mono">{freight.code}</span> {basis(freight.basis)},{" "}
              {freight.currency}
            </span>
            <span className="chain-cells small">
              Valid {date(freight.validity.from)} – {date(freight.validity.to)}
              <CellLink cell={freight.validity.from_cell} label={local(freight.validity.from_cell)} />
              <CellLink cell={freight.validity.to_cell} label={local(freight.validity.to_cell)} />
            </span>
            {freight.included.map((i) => (
              <span key={i.code} className="chain-cells small">
                {i.label} included, “incl.”
                <CellLink cell={i.cell} label={local(i.cell)} />
              </span>
            ))}
          </li>
          <li className="chain-node">
            <span className="chain-k">The snapshot</span>
            <span className="chain-v mono">{q.receipt.snapshot}</span>
            <span className="small">
              Read from <span className="mono">{q.receipt.file}</span> by <span className="mono">{q.receipt.mapping}</span>; activated by a named reviewer (step 5)
            </span>
          </li>
          <li className="chain-node chain-quote">
            <span className="chain-k">The quote line</span>
            <span className="chain-v">
              Option {q.receipt.option} · {freight.label}, {freight.quantity}
            </span>
            <span className="small">
              {fx ? `${fx.from} → ${fx.to} at ${fx.base} 1 = ${fx.from} ${num(fx.from_per_base)}, ` : ""}
              in the total <strong>{money(o.total)}</strong>
            </span>
          </li>
        </ol>
        <div className="table-wrap">
          <table className="rcpt">
            <caption className="sr-only">Every line of option {q.receipt.option}, with the cells it was read from</caption>
            <thead>
              <tr>
                <th scope="col">Quote line</th>
                <th scope="col">Quantity</th>
                <th scope="col">Amount read from</th>
                <th scope="col">Validity read from</th>
                <th scope="col">Includes</th>
              </tr>
            </thead>
            <tbody>
              {q.receipt.lines.map((l) => (
                <tr key={l.code}>
                  <th scope="row">
                    {l.label} <span className="code-dim mono">{l.code}</span>
                  </th>
                  <td data-label="Quantity">{l.quantity}</td>
                  <td data-label="Amount read from">
                    <CellLink cell={l.cell} />
                  </td>
                  <td data-label="Validity read from">
                    <span className="cells-row">
                      <CellLink cell={l.validity.from_cell} label={local(l.validity.from_cell)} />
                      <CellLink cell={l.validity.to_cell} label={local(l.validity.to_cell)} />
                    </span>
                  </td>
                  <td data-label="Includes">
                    {l.included.length > 0 ? (
                      <span className="cells-row">
                        {l.included.map((i) => (
                          <CellLink key={i.code} cell={i.cell} label={`${i.code} · ${local(i.cell)}`} />
                        ))}
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Why label="Why no line amounts">
          <p>
            The sheet holds buy rates, so the customer sees the charges and the total, never a line amount: a line priced at cost plus a uniform markup would reveal the
            forwarder’s cost. The cell itself is the carrier’s own input, shown in step 1. The receipt also names the tariff’s content hash and the FX snapshot; this page leaves
            the hashes out.
          </p>
        </Why>
      </section>
    </div>
  );
}

function Outro({ w }: { w: IngestWalkthrough }) {
  return (
    <section className="section ri-outro" aria-labelledby="outro-title">
      <div className="wrap">
        <h2 id="outro-title">Read the code behind it</h2>
        <nav className="doc-links" aria-label="Rate-import sources">
          <RepoLink className="doc-link" path="packages/rates/src/index.ts">
            packages/rates
            <Icon name="arrow" size={15} />
          </RepoLink>
          <RepoLink className="doc-link" path={`evals/ingest/${w.golden.id}/mapping.yaml`}>
            The {w.golden.id} golden sheet
            <Icon name="arrow" size={15} />
          </RepoLink>
          <RepoLink className="doc-link" path="docs/research/rate-sheet-ingestion.md">
            The messiness catalogue
            <Icon name="arrow" size={15} />
          </RepoLink>
          <RepoLink className="doc-link" path="supabase/migrations/0039_rate_ingestion_diff_base.sql">
            activate_rate_import
            <Icon name="arrow" size={15} />
          </RepoLink>
          <a className="doc-link" href={PAGES.runs}>
            The recorded emails
            <Icon name="arrow" size={15} />
          </a>
        </nav>
      </div>
    </section>
  );
}
