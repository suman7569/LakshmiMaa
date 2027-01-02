import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PageShell } from "./PageShell";

describe("PageShell", () => {
  it("links to both pages and marks Dashboard current", () => {
    render(
      <PageShell title="Dashboard" current="dashboard">
        Dashboard content
      </PageShell>,
    );

    expect(screen.getByRole("link", { name: "Dashboard" })).toHaveAttribute(
      "href",
      "dashboard.html",
    );
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute(
      "href",
      "settings.html",
    );
    expect(screen.getByRole("link", { name: "Dashboard" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("link", { name: "Settings" })).not.toHaveAttribute(
      "aria-current",
    );
  });

  it("marks only Settings current", () => {
    render(
      <PageShell title="Settings" current="settings">
        Settings content
      </PageShell>,
    );

    expect(screen.getByRole("link", { name: "Dashboard" })).not.toHaveAttribute(
      "aria-current",
    );
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("shows no navigation without current", () => {
    render(<PageShell title="Connecting">Connecting content</PageShell>);

    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Connecting" })).toBeVisible();
    expect(screen.getByText("Connecting content")).toBeVisible();
  });
});
