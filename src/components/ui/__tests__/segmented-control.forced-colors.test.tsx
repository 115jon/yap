import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  type Browser,
  chromium,
  type Locator,
  type Page,
} from "playwright-core";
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

/** Runs each step until a shared end, and names the finished ones on failure. */
function stepsUntil(end: number) {
  const finished: string[] = [];
  const left = () => Math.max(Math.round(end - performance.now()), 1);
  return {
    left,
    async step<T>(name: string, run: () => Promise<T>): Promise<T> {
      const from = performance.now();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stuck = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const ms = Math.round(performance.now() - from);
          reject(new Error(`"${name}" not finished after ${ms} ms`));
        }, left());
      });
      try {
        const result = await Promise.race([run(), stuck]);
        finished.push(`${name} ${Math.round(performance.now() - from)} ms`);
        return result;
      } finally {
        clearTimeout(timer);
      }
    },
    nameSteps(error: unknown) {
      if (error instanceof Error)
        error.message += `\nFinished steps: ${finished.join(", ") || "none"}`;
    },
  };
}

it.skipIf(!process.env.CI && !executablePath)(
  "shows the chosen label and its focus ring under forced colours",
  async () => {
    // Before the test's own limit, which could not say what is stuck.
    const { step, left, nameSteps } = stepsUntil(performance.now() + 28_000);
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
    let browser: Browser | undefined;
    try {
      const css = await step("compile styles", async () => {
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
        return tailwind.build(html.split(/[\s"]+/));
      });
      // A second sooner than the step, for the browser's own account of it.
      const timeout = Math.max(left() - 1000, 1);
      const running = await step("launch browser", () =>
        chromium.launch(
          executablePath
            ? { executablePath, timeout }
            : { channel: "chrome", timeout },
        ),
      );
      browser = running;
      for (const colorScheme of ["light", "dark"] as const) {
        const page = await step(`${colorScheme}: open page`, () =>
          running.newPage({ colorScheme, forcedColors: "active" }),
        );
        await step(`${colorScheme}: set content`, () =>
          page.setContent(`<style>${css}</style>${html}`),
        );
        const cell = page.getByRole("radio", { checked: true });
        // By their pixels: the browser may paint Highlight half see-through.
        const [ground] = await step(`${colorScheme}: cell colours`, () =>
          colours(page, cell),
        );
        const label = await step(`${colorScheme}: label colours`, () =>
          colours(page, cell.locator("span")),
        );
        // Mostly the cell's own colour, with letters in others.
        expect(label[0], colorScheme).toBe(ground);
        expect(label.length, colorScheme).toBeGreaterThan(2);
        const [focused, ring, fill] = await step(
          `${colorScheme}: focus`,
          async () => {
            await page.keyboard.press("Tab");
            return cell.evaluate((button) => {
              const { outlineColor, backgroundColor } =
                getComputedStyle(button);
              return [
                button === document.activeElement,
                outlineColor,
                backgroundColor,
              ];
            });
          },
        );
        expect(focused).toBe(true);
        expect(ring, colorScheme).not.toBe(fill);
        await step(`${colorScheme}: close page`, () => page.close());
      }
      await step("close browser", () => running.close());
    } catch (error) {
      // Not awaited: a stuck browser must not hide which step it was.
      void browser?.close().catch(() => undefined);
      nameSteps(error);
      throw error;
    }
  },
  30_000,
);
