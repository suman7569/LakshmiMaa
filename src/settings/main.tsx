import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/ui/styles.css";
import "./settings.css";
import { Settings } from "./Settings";
import { KiteStatusPanel } from "../shared/ui/KiteStatusPanel";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Settings root element was not found.");
}

createRoot(rootElement).render(
  <StrictMode>
    <Settings />
    <KiteStatusPanel />
  </StrictMode>,
);
