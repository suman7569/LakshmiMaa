import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/ui/styles.css";
import { EmptyState } from "../shared/ui/EmptyState";
import { PageShell } from "../shared/ui/PageShell";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Settings root element was not found.");
}

createRoot(rootElement).render(
  <StrictMode>
    <PageShell title="Settings">
      <EmptyState text="Settings are ready for future content." />
    </PageShell>
  </StrictMode>,
);
