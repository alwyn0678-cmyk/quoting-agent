import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { Icon } from "./icons";
import { AUDIT_LOG, BYLINE, DOCS, pagesFor, repoHref } from "./site";

/** The site's pages, by their path under the Vite base ("/" on Vercel, "/quoting-agent/" on GitHub Pages). */
export const BASE = import.meta.env.BASE_URL;
export const PAGES = pagesFor(BASE);
export const HOME = PAGES.home;
export const RATE_IMPORT = PAGES.rateImport;

export type Page = "home" | "runs" | "rate-import" | "docs";

const NAV: { label: string; href: (home: string) => string; page?: Page }[] = [
  { label: "How it works", href: (home) => `${home}#how` },
  { label: "Recorded runs", href: () => PAGES.runs, page: "runs" },
  { label: "Rate import", href: () => PAGES.rateImport, page: "rate-import" },
  { label: "Evals", href: (home) => `${home}#evals` },
  { label: "Docs", href: () => PAGES.doc("case-study"), page: "docs" },
];

/** A file in the repository: a link to it on GitHub while the repository is public, else its path as text. */
export function RepoLink({ path, children, className }: { path: string; children?: ReactNode; className?: string }) {
  const href = repoHref(path);
  return href ? (
    <a className={className} href={href}>
      {children ?? path}
    </a>
  ) : (
    <span className={className ? `${className} code` : "code"}>{children ?? path}</span>
  );
}

/** The mark: the favicon's, inline. */
export function Logo() {
  return (
    <svg className="brand-mark" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="7" fill="#0e6f5c" />
      <path d="M8 11.5h16M8 16h10M8 20.5h6" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="22.5" cy="20.5" r="2.6" fill="#fff" />
    </svg>
  );
}

/** A disclosure that closes on Escape (focus back on its button), when focus leaves it, and on a click outside
 *  it. Without script it still opens and closes from its button. */
function useDismiss(ref: RefObject<HTMLDetailsElement | null>) {
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !d.open) return;
      d.open = false;
      d.querySelector("summary")?.focus();
    };
    const onFocusOut = (e: FocusEvent) => {
      const to = e.relatedTarget;
      if (d.open && to instanceof Node && !d.contains(to)) d.open = false;
    };
    const onPointer = (e: Event) => {
      if (d.open && !(e.target instanceof Node && d.contains(e.target))) d.open = false;
    };
    document.addEventListener("keydown", onKey);
    d.addEventListener("focusout", onFocusOut);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      d.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [ref]);
}

/** The top bar. Below 1100 px the links open from a disclosure that works without script. */
export function TopBar({ page }: { page: Page }) {
  const home = page === "home" ? "" : HOME;
  const repo = repoHref();
  const menu = useRef<HTMLDetailsElement>(null);
  useDismiss(menu);
  const close = () => {
    if (menu.current) menu.current.open = false;
  };
  const links = NAV.map((n) => ({ ...n, url: n.href(home), current: n.page === page }));
  return (
    <>
      <a className="skip" href="#main">
        Skip to the content
      </a>
      <header className="topbar">
        <div className="wrap topbar-in">
          <a className="brand" href={HOME} aria-label="QuoteAgent demo home">
            <Logo />
            QuoteAgent
          </a>
          <nav className="links" aria-label="Site">
            {links.map((l) => (
              <a key={l.label} href={l.url} aria-current={l.current ? "page" : undefined}>
                {l.label}
              </a>
            ))}
          </nav>
          <div className="topbar-end">
            {repo ? (
              <a className="gh" href={repo}>
                <Icon name="github" size={17} />
                Star on GitHub
              </a>
            ) : null}
            <details className="menu" ref={menu}>
              <summary aria-label="Menu">
                <span className="menu-lines" aria-hidden="true" />
              </summary>
              <nav className="menu-panel" aria-label="Site" onClick={close}>
                {links.map((l) => (
                  <a key={l.label} href={l.url} aria-current={l.current ? "page" : undefined}>
                    {l.label}
                    <Icon name="arrow" size={15} />
                  </a>
                ))}
              </nav>
            </details>
          </div>
        </div>
      </header>
    </>
  );
}

export function Footer() {
  const repo = repoHref();
  const audit = repoHref(AUDIT_LOG);
  return (
    <footer className="footer">
      <div className="wrap foot">
        <a className="brand" href={HOME}>
          <Logo />
          QuoteAgent
        </a>
        <nav aria-label="Footer">
          <a href={PAGES.runs}>Recorded runs</a>
          <a href={PAGES.rateImport}>Rate import</a>
          {DOCS.map((d) => (
            <a key={d.slug} href={PAGES.doc(d.slug)}>
              {d.title}
            </a>
          ))}
          {audit ? <a href={audit}>Audit log</a> : <span className="foot-plain">Audit log</span>}
          {repo ? <a href={repo}>Source</a> : null}
        </nav>
        <p className="foot-note">
          <span className="byline">{BYLINE}</span> Every tenant, email and rate here is fictional; the site replays recorded runs and collects nothing. MIT licensed.
        </p>
      </div>
    </footer>
  );
}

/** Top bar, main and footer, shared by every page. `page` marks the current one in the nav. */
export function Shell({ page, children }: { page: Page; children: ReactNode }) {
  return (
    <>
      <TopBar page={page} />
      <main id="main">{children}</main>
      <Footer />
    </>
  );
}
