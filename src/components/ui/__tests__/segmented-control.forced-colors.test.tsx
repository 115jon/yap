import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { chromium, type Locator, type Page } from "playwright-core";
import { renderToStaticMarkup } from "react-dom/server";
import { compile } from "tailwindcss";
import { expect, it } from "vitest";
import { SegmentedControl } from "../segmented-control";

/** The colours painted in it, the most common first. */
async function colours(page: Page, part: Locator) {
  const picture = (await part.screenshot()).toString("base64");
  return page.evaluate(async (src) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    const count = new Map<string, number>();
    for (let i = 0; i < data.length; i += 4) {
      const colour = data.slice(i, i + 3).join();
      count.set(colour, (count.get(colour) ?? 0) + 1);
    }
    return [...count].sort((a, b) => b[1] - a[1]).map(([colour]) => colour);
  }, `data:image/png;base64,${picture}`);
}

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
        // By their pixels: the browser may paint Highlight half see-through.
        const [ground] = await colours(page, cell);
        const label = await colours(page, cell.locator("span"));
        // Mostly the cell's own colour, with letters in others.
        expect(label[0], colorScheme).toBe(ground);
        expect(label.length, colorScheme).toBeGreaterThan(2);
        await page.keyboard.press("Tab");
        const [focused, ring, fill] = await cell.evaluate((button) => {
          const { outlineColor, backgroundColor } = getComputedStyle(button);
          return [
            button === document.activeElement,
            outlineColor,
            backgroundColor,
          ];
        });
        expect(focused).toBe(true);
        expect(ring, colorScheme).not.toBe(fill);
        await page.close();
      }
    } finally {
      await browser.close();
    }
  },
  30_000,
);
