import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Footer, TopBar } from "./Shell";
import "./styles.css";

// A document page (docs/<slug>/): its article is static HTML, rendered from the Markdown at build time
// (scripts/docs.ts); the shared top bar and footer render around it.
document.documentElement.classList.add("js");
createRoot(document.getElementById("top")!).render(
  <StrictMode>
    <TopBar page="docs" />
  </StrictMode>,
);
createRoot(document.getElementById("foot")!).render(
  <StrictMode>
    <Footer />
  </StrictMode>,
);
