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
  it("renders the inline script once and first, then the theme, before the head tags and the entry", () => {
    const html = renderShell();
    const scripts = [...html.matchAll(/<script>(.*?)<\/script>/gs)];
    expect(scripts).toHaveLength(2);
    expect(scripts[0][1]).toContain("yap:asset-recovery");
    expect(scripts[1][1]).toContain("data-theme-family");
    expect(html.lastIndexOf("<script>")).toBeLessThan(
      html.indexOf('data-at="head-content"'),
    );
    expect(html.indexOf("<script>")).toBeLessThan(
      html.indexOf('data-at="scripts"'),
    );
  });

  it("keeps the script under its size budget", () => {
    const html = renderShell();
    const body = /<script>(.*?)<\/script>/s.exec(html)?.[1] ?? "";
    expect(new TextEncoder().encode(body).length).toBeLessThan(2_300);
  });

  it("renders the hidden overlay with its message and Reload button", () => {
    const html = renderShell();
    expect(html).toMatch(
      /<div id="yap-boot" role="status" aria-labelledby="yap-boot-text" hidden=""/,
    );
    expect(html).toContain(
      '<p id="yap-boot-text"></p><button type="button" hidden style=',
    );
    expect(html.indexOf('id="yap-boot"')).toBeLessThan(html.indexOf("<main>"));
  });
});
