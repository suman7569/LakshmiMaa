import type { PropsWithChildren } from "react";

type PageShellProps = PropsWithChildren<{
  title: string;
  current?: "dashboard" | "settings";
}>;

export function PageShell({ title, current, children }: PageShellProps) {
  return (
    <main className="page-shell">
      <header className="page-header">
        {current && (
          <nav className="page-nav" aria-label="Pages">
            <a
              href="dashboard.html"
              aria-current={current === "dashboard" ? "page" : undefined}
            >
              Dashboard
            </a>
            <a
              href="settings.html"
              aria-current={current === "settings" ? "page" : undefined}
            >
              Settings
            </a>
          </nav>
        )}
        <h1>{title}</h1>
      </header>
      {children}
    </main>
  );
}
