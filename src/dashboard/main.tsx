import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/ui/styles.css";
import { EmptyState } from "../shared/ui/EmptyState";
import { PageShell } from "../shared/ui/PageShell";
import { KiteStatusPanel } from "../shared/ui/KiteStatusPanel";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Dashboard root element was not found.");
}

createRoot(rootElement).render(
  <StrictMode>
    <PageShell title="Dashboard" current="dashboard">
      <KiteStatusPanel />
      <EmptyState text="Dashboard is ready for future content." />
    </PageShell>
  </StrictMode>,
);
