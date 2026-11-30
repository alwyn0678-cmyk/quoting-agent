/**
 * Modals (dashboard Stage 4 review): ONE answer to "does a dialog own the keyboard?" — any element with aria-modal="true"
 * (the ⌘K palette; the receipt sheet on narrow screens). Every page keyboard handler (the review screen's J/K/A/R/Esc,
 * the rate review's ⌘↵ and J/K, the Overview's Escape) asks modalOpen() first and stands down; a modal handles its own
 * keys. While a modal is open, everything outside it is inert (no focus, no clicks, nothing read by assistive tech):
 * inertOutside marks each ancestor's other children and undoes only what it changed. modal.test.ts.
 */

export const MODAL_SELECTOR = '[aria-modal="true"]';

export interface ModalRoot {
  querySelectorAll(selector: string): ArrayLike<unknown>;
}

/** A modal dialog is open (in the document by default) — other than `except`, a modal's own element, whose own handler
 *  is asking. */
export function modalOpen(root?: ModalRoot | null, except?: unknown): boolean {
  const r = root ?? (globalThis as { document?: ModalRoot }).document ?? null;
  if (!r) return false;
  return Array.from(r.querySelectorAll(MODAL_SELECTOR)).some((m) => m !== except);
}

export interface InertNode {
  tagName: string;
  parentElement: InertNode | null;
  children: ArrayLike<InertNode>;
  hasAttribute(name: string): boolean;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

/**
 * Makes everything outside `el` inert, up to `body`: at each level, the other children of el's ancestors (scripts and
 * styles are left alone, and so is anything already inert — and a live region, which holds nothing to focus or click and
 * must keep announcing: the shell's one polite region is portalled to <body> for this). Returns the undo, which removes
 * only the marks it added.
 */
export function inertOutside(el: InertNode, body: InertNode): () => void {
  const marked: InertNode[] = [];
  for (let node: InertNode = el; node !== body && node.parentElement; node = node.parentElement) {
    for (const sibling of Array.from(node.parentElement.children)) {
      if (sibling === node || /^(SCRIPT|STYLE|LINK|TEMPLATE)$/.test(sibling.tagName) || sibling.hasAttribute("inert") || sibling.hasAttribute("aria-live")) continue;
      sibling.setAttribute("inert", "");
      marked.push(sibling);
    }
  }
  return () => {
    for (const n of marked) n.removeAttribute("inert");
  };
}
