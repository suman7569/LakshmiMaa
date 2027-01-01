import type { PropsWithChildren } from "react";

type PageShellProps = PropsWithChildren<{
  title: string;
}>;

export function PageShell({ title, children }: PageShellProps) {
  return (
    <main className="page-shell">
      <header className="page-header">
        <h1>{title}</h1>
      </header>
      {children}
    </main>
  );
}
