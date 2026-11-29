import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RateImportApp } from "./RateImport";
import "./styles.css";

document.documentElement.classList.add("js");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RateImportApp />
  </StrictMode>,
);
