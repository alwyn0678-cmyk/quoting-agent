import { useRef, type ReactNode } from "react";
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
  { label: "Evals", href: (home) => `${home}#proof` },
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

export function Logo() {
  return (
    <span className="logo-mark" aria-hidden="true">
      <svg width="15" height="15" viewBox="0 0 14 14" fill="none" stroke="#02110e" strokeWidth="1.6" strokeLinecap="round">
        <path d="M2 4h10M2 7h6M2 10h8" />
      </svg>
    </span>
  );
}

/** The floating nav island. Phones open the links from a disclosure that works without script. */
export function TopBar({ page }: { page: Page }) {
  const home = page === "home" ? "" : HOME;
  const repo = repoHref();
  const menu = useRef<HTMLDetailsElement>(null);
  const close = () => {
    if (menu.current) menu.current.open = false;
  };
  const links = NAV.map((n) => ({ ...n, url: n.href(home), current: n.page === page }));
  return (
    <>
      <a className="skip" href="#main">
        Skip to the content
      </a>
      <header className="nav-wrap">
        <div className="wrap">
          <nav className="nav" aria-label="Site">
            <a className="logo" href={HOME} aria-label="QuoteAgent demo home">
              <Logo />
              QuoteAgent
            </a>
            <div className="nav-links">
              {links.map((l) => (
                <a key={l.label} href={l.url} aria-current={l.current ? "page" : undefined}>
                  {l.label}
                </a>
              ))}
            </div>
            <div className="nav-end">
              {repo ? (
                <a className="nav-cta" href={repo}>
                  <Icon name="github" size={16} />
                  Source
                </a>
              ) : (
                <a className="nav-cta" href={PAGES.doc("case-study")}>
                  Case study
                </a>
              )}
              <details className="menu" ref={menu}>
                <summary aria-label="Menu">
                  <span className="menu-lines" aria-hidden="true" />
                </summary>
                <div className="menu-panel" onClick={close}>
                  {links.map((l) => (
                    <a key={l.label} href={l.url} aria-current={l.current ? "page" : undefined}>
                      {l.label}
                      <Icon name="arrow" size={15} />
                    </a>
                  ))}
                  {repo ? (
                    <a href={repo}>
                      Source on GitHub
                      <Icon name="github" size={15} />
                    </a>
                  ) : null}
                </div>
              </details>
            </div>
          </nav>
        </div>
      </header>
    </>
  );
}

export function Footer() {
  const repo = repoHref();
  return (
    <footer className="footer">
      <div className="wrap">
        <div className="foot">
          <div>
            <a className="logo" href={HOME}>
              <Logo />
              QuoteAgent
            </a>
            <p>{BYLINE}</p>
          </div>
          <nav aria-label="Footer">
            {repo ? <a href={repo}>Source</a> : null}
            {DOCS.map((d) => (
              <a key={d.slug} href={PAGES.doc(d.slug)}>
                {d.title}
              </a>
            ))}
            {repoHref(AUDIT_LOG) ? <a href={repoHref(AUDIT_LOG)!}>Audit log</a> : <span className="foot-plain">Audit log</span>}
          </nav>
        </div>
        <small>
          Linkport Forwarders is a fictional demo tenant: every email, rate and customer on this site is generated. The site is static: it replays recorded runs, makes no
          model calls and collects nothing. QuoteAgent is open source (MIT).
        </small>
      </div>
    </footer>
  );
}

/** Top bar, main and footer, shared by every page. `page` marks the current one in the nav. */
export function Shell({ page, children }: { page: Page; children: ReactNode }) {
  return (
    <>
      <div className={page === "home" ? "sky" : "sky sky-short"} aria-hidden="true" />
      <TopBar page={page} />
      <main id="main">{children}</main>
      <Footer />
    </>
  );
}
