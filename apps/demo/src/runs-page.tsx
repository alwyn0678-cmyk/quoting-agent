import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RunsApp } from "./Runs";
import "./styles.css";

document.documentElement.classList.add("js");
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RunsApp />
  </StrictMode>,
);
