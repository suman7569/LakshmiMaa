import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/ui/styles.css";
import { KiteStatusPanel } from "../shared/ui/KiteStatusPanel";
import { PageShell } from "../shared/ui/PageShell";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Connecting root element was not found.");
}

createRoot(rootElement).render(
  <StrictMode>
    <PageShell title="Kite connection">
      <KiteStatusPanel connectingPage />
    </PageShell>
  </StrictMode>,
);
