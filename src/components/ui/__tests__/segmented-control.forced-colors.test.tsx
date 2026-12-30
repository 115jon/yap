import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
import { renderToStaticMarkup } from "react-dom/server";
import { compile } from "tailwindcss";
import { expect, it } from "vitest";
import { SegmentedControl } from "../segmented-control";

// Only a browser paints forced colours. CI has Chrome; elsewhere name one.
const executablePath = process.env.CHROME_PATH;

it.skipIf(!process.env.CI && !executablePath)(
  "shows the chosen label and its focus ring under forced colours",
  async () => {
    const html = renderToStaticMarkup(
      <SegmentedControl
        label="Light or dark"
        items={[
          { value: "light", label: "Light" },
          { value: "dark", label: "Dark" },
        ]}
        value="dark"
        onValueChange={() => undefined}
      />,
    );
    const path = createRequire(import.meta.url).resolve(
      "tailwindcss/index.css",
    );
    const tailwind = await compile('@import "tailwindcss";', {
      loadStylesheet: async () => ({
        path,
        base: "",
        content: readFileSync(path, "utf8"),
      }),
    });
    const css = tailwind.build(html.split(/[\s"]+/));
    const browser = await chromium.launch(
      executablePath ? { executablePath } : { channel: "chrome" },
    );
    try {
      for (const colorScheme of ["light", "dark"] as const) {
        const page = await browser.newPage({
          colorScheme,
          forcedColors: "active",
        });
        await page.setContent(`<style>${css}</style>${html}`);
        const cell = page.getByRole("radio", { checked: true });
        const picture = await cell.locator("span").screenshot();
        const [ground, ...painted] = await cell.evaluate(
          async (button, src) => {
            const image = new Image();
            image.src = src;
            await image.decode();
            const canvas = new OffscreenCanvas(image.width, image.height);
            const context = canvas.getContext("2d")!;
            context.drawImage(image, 0, 0);
            const { data } = context.getImageData(
              0,
              0,
              image.width,
              image.height,
            );
            const count = new Map<string, number>();
            for (let i = 0; i < data.length; i += 4) {
              const colour = `rgb(${data.slice(i, i + 3).join(", ")})`;
              count.set(colour, (count.get(colour) ?? 0) + 1);
            }
            return [
              getComputedStyle(button).backgroundColor,
              ...[...count].sort((a, b) => b[1] - a[1]).map(([c]) => c),
            ];
          },
          `data:image/png;base64,${picture.toString("base64")}`,
        );
        // Mostly the cell's own colour, with letters in others.
        expect(painted[0], colorScheme).toBe(ground);
        expect(painted.length, colorScheme).toBeGreaterThan(2);
        await page.keyboard.press("Tab");
        const ring = await cell.evaluate(
          (button) =>
            button === document.activeElement &&
            getComputedStyle(button).outlineColor,
        );
        expect(ring, colorScheme).toMatch(/^rgb/);
        expect(ring, colorScheme).not.toBe(ground);
        await page.close();
      }
    } finally {
      await browser.close();
    }
  },
  30_000,
);
