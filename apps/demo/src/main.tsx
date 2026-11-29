import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { legacyRunsRedirect } from "./site";
import "./styles.css";

// The run explorer moved to runs/: an old ?example=…#examples link goes there, keeping its run.
const moved = legacyRunsRedirect(window.location.search, window.location.hash, import.meta.env.BASE_URL);
if (moved) window.location.replace(moved);
else {
  // Reveals hide content only when script runs (styles.css: .js [data-reveal]).
  document.documentElement.classList.add("js");
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
