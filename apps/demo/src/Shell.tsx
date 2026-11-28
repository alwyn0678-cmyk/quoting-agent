import { useEffect, useState, type ReactNode } from "react";
import { Icon } from "./icons";
import { REPO } from "./site";

/** The site's pages, by their path under the Vite base (GitHub Pages serves each folder's index.html). */
export const HOME = import.meta.env.BASE_URL;
export const RATE_IMPORT = `${import.meta.env.BASE_URL}rate-import/`;

export type Page = "home" | "rate-import";

/** Top bar, main and footer, shared by every page. `page` marks the current one in the nav. */
export function Shell({ page, children }: { page: Page; children: ReactNode }) {
  const home = page === "home" ? "" : HOME;
  return (
    <>
      <a className="skip" href="#main">
        Skip to the content
      </a>
      <header className="topbar">
        <div className="wrap topbar-inner">
          <a className="brand" href={HOME} aria-label="QuoteAgent demo home">
            <span className="brand-mark" aria-hidden="true">
              <svg viewBox="0 0 32 32" width="22" height="22">
                <rect width="32" height="32" rx="7" fill="currentColor" />
                <path d="M8 11.5h16M8 16h10M8 20.5h6" stroke="var(--bg)" strokeWidth="2.4" strokeLinecap="round" />
                <circle cx="22.5" cy="20.5" r="2.6" fill="var(--bg)" />
              </svg>
            </span>
            QuoteAgent
          </a>
          <nav className="topnav" aria-label="Site">
            <a href={`${home}#examples`}>Examples</a>
            <a href={`${home}#how`}>How it works</a>
            <a href={RATE_IMPORT} className="topnav-keep" aria-current={page === "rate-import" ? "page" : undefined}>
              Rate import
            </a>
            <a href={REPO} className="topnav-gh" aria-label="Source on GitHub">
              <Icon name="github" size={17} />
              <span>Source</span>
            </a>
            <ThemeToggle />
          </nav>
        </div>
      </header>
      <main id="main">{children}</main>
      <footer className="footer">
        <div className="wrap footer-inner">
          <p>
            QuoteAgent is open source (MIT). Every forwarder, carrier, rate and customer on this page is fictional. This page is static: it replays recorded runs, makes no
            model calls and collects nothing.
          </p>
          <p>
            <a href={REPO}>github.com/alwyn0678-cmyk/quoting-agent</a>
          </p>
        </div>
      </footer>
    </>
  );
}

type Theme = "light" | "dark";
function ThemeToggle() {
  const systemDark = () => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
  const read = (): Theme => {
    const t = document.documentElement.getAttribute("data-theme");
    return t === "light" || t === "dark" ? t : systemDark() ? "dark" : "light";
  };
  const [theme, setTheme] = useState<Theme>(read);
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    const on = () => setTheme(read());
    mq?.addEventListener("change", on);
    return () => mq?.removeEventListener("change", on);
  }, []);
  const next: Theme = theme === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      className="icon-button"
      aria-label={`Switch to ${next} theme`}
      title={`Switch to ${next} theme`}
      onClick={() => {
        document.documentElement.setAttribute("data-theme", next);
        try {
          localStorage.setItem("qa-theme", next);
        } catch {
          /* storage unavailable: the choice lasts for this page view */
        }
        setTheme(next);
      }}
    >
      <Icon name={theme === "dark" ? "sun" : "moon"} size={18} />
    </button>
  );
}
