import "./theme.css";
import "./globals.css";
import "./shell.css";
import "./review.css";
import "./rates.css";
import "./pages.css";
import "./overview.css";
import "./customers.css";
import "./palette.css";
import "./team.css";
import type { ReactNode } from "react";
import localFont from "next/font/local";
import { THEME_SCRIPT } from "../src/lib/theme";

// Self-hosted, preloaded, no third-party request. Geist (variable, Latin) for the UI; Newsreader at its 72 pt
// optical size (the demo's "Newsreader Display" instance, apps/demo/scripts/fonts.ts) for titles and money totals.
// Licences: public/fonts/OFL-*.txt and NOTICE.
const geist = localFont({
  src: "../node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2",
  weight: "100 900",
  variable: "--font-geist",
  display: "swap",
});
const display = localFont({
  src: "./fonts/newsreader-display-normal.woff2",
  weight: "400",
  variable: "--font-display",
  display: "swap",
  adjustFontFallback: "Times New Roman",
});

export const metadata = {
  title: "QuoteAgent — Reviewer",
  description: "Inbound quote requests awaiting review.",
};

export const viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f8f7f3" },
    { media: "(prefers-color-scheme: dark)", color: "#141311" },
  ],
};

/** The theme script sets <html data-theme> before the first paint (no flash); the DOM wins on hydration. */
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${geist.variable} ${display.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
