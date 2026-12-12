import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// The shell is what the server renders around every route: HeadContent and
// Scripts stand in for the router's tags so their place in the document shows.
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  HeadContent: () => <noscript data-at="head-content" />,
  Scripts: () => <noscript data-at="scripts" />,
}));

import { Route } from "./__root";

function renderShell(): string {
  const { shellComponent: Shell } = Route.options as unknown as {
    shellComponent: React.ComponentType<{ children: React.ReactNode }>;
  };
  return renderToStaticMarkup(
    <Shell>
      <main>page</main>
    </Shell>,
  );
}

describe("root document boot watchdog", () => {
  it("renders the inline script once, before the head tags and the entry", () => {
    const html = renderShell();
    const scripts = [...html.matchAll(/<script>(.*?)<\/script>/gs)];
    expect(scripts).toHaveLength(1);
    const body = scripts[0][1];
    expect(body).toContain("yap-boot-reload:");
    expect(html.indexOf("<script>")).toBeLessThan(
      html.indexOf('data-at="head-content"'),
    );
    expect(html.indexOf("<script>")).toBeLessThan(
      html.indexOf('data-at="scripts"'),
    );
  });

  it("keeps the script under its size budget", () => {
    const html = renderShell();
    const body = /<script>(.*?)<\/script>/s.exec(html)?.[1] ?? "";
    expect(new TextEncoder().encode(body).length).toBeLessThan(600);
  });

  it("renders the hidden alert with a real Reload button", () => {
    const html = renderShell();
    expect(html).toMatch(/<div id="yap-boot" role="alert" hidden=""/);
    expect(html).toContain('<button onclick="location.reload()"');
    expect(html.indexOf('id="yap-boot"')).toBeLessThan(html.indexOf("<main>"));
  });
});
