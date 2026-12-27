// Measure the real, persistent audio error over a local voice fixture.
import { mkdirSync } from "node:fs";
import { chromium, firefox } from "playwright-core";

const [side, out] = process.argv.slice(2);
const base = `http://127.0.0.1:${process.env.PORT || 5241}/ui-fixtures?surface=voice&theme=dark`;
const error = "Couldn't connect your audio. Leave and join again.";
mkdirSync(out, { recursive: true });

const dockSelector = "[data-voice-dock]";
const toastSelector = '[data-sonner-toast] [data-kind="error"]';

function read({ dockSelector, toastSelector }) {
  const rect = (el) => {
    if (!el) return null;
    const { x, y, width, height } = el.getBoundingClientRect();
    return [x, y, width, height];
  };
  const dock = document.querySelector(dockSelector);
  const toast = document.querySelector(toastSelector);
  const composer = document
    .querySelector("[data-floating-avoid] textarea")
    ?.closest("[data-floating-avoid]");
  const overlap = (el) => {
    if (!toast || !el) return 0;
    const a = toast.getBoundingClientRect(),
      b = el.getBoundingClientRect();
    return (
      Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
      Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
    );
  };
  const controls = [];
  for (const button of document.querySelectorAll(
    '[data-voice-dock] button, [data-call-strip] button, button[aria-label="Mute"], button[aria-label="Unmute"], button[aria-label="Deafen"], button[aria-label="Undeafen"]',
  )) {
    const label = button.getAttribute("aria-label");
    const box = rect(button);
    const [x, y, w, h] = box;
    if (!w || !h || button.closest("[inert]")) continue;
    const hit = document.elementFromPoint(x + w / 2, y + h / 2);
    controls.push({
      label,
      box,
      reached: button.contains(hit),
      toastHit: !!toast?.contains(hit),
      area: overlap(button),
    });
  }
  return {
    dock: rect(dock),
    toast: rect(toast),
    overDock: overlap(dock),
    composer: rect(composer),
    overComposer: overlap(composer),
    controls,
  };
}
const grab = (page) => page.evaluate(read, { dockSelector, toastSelector });
const switchDock = async (page, on) => {
  await page.evaluate(
    (detail) =>
      window.dispatchEvent(new CustomEvent("fixture-bar", { detail })),
    on,
  );
  await page
    .locator(dockSelector)
    .waitFor({ state: on ? "visible" : "detached" });
  await page.waitForTimeout(550);
};
const show = async (page) => {
  await page.evaluate(async (message) => {
    const { toast } = await import("/src/components/ui/toast.tsx");
    toast.error(message);
  }, error);
  await page.locator(toastSelector).filter({ hasText: error }).waitFor();
  await page.waitForTimeout(500);
};

let bad = 0;
const cases = [
  ...[390, 767, 768, 1280].map((width) => ({ width })),
  ...[390, 767].map((width) => ({ width, appears: true })),
  ...["voice", "dm-call-active", "dm-call-video"].map((surface) => ({
    width: 390,
    height: 500,
    surface,
  })),
];
for (const engine of [chromium, firefox]) {
  const browser = await engine.launch();
  try {
    for (const {
      width,
      height = 844,
      surface = "voice",
      appears = false,
    } of cases) {
      const context = await browser.newContext({
        viewport: { width, height },
        reducedMotion: "reduce",
        ...(width < 768 && engine === chromium
          ? { isMobile: true, hasTouch: true }
          : {}),
      });
      try {
        // No external services. Replace the signed-in fixture name before the page loads.
        await context.route(/^/, (route) =>
          /^(http|ws):\/\/127\.0\.0\.1:|^(data|blob):/.test(
            route.request().url(),
          )
            ? route.fallback()
            : route.abort(),
        );
        await context.route(/\/dev\/UiFixtures\.tsx/, async (route) => {
          const response = await route.fetch();
          let body = await response.text();
          const user =
            /id: "u-me",\s*username: "(\w+)",\s*display_name: "(\w+)"/.exec(
              body,
            );
          if (!user) return route.abort();
          for (const word of user.slice(1))
            body = body.replaceAll(
              new RegExp("\\b" + word + "\\b", "g"),
              /^[A-Z]/.test(word) ? "Robin" : "robin",
            );
          await route.fulfill({ response, body });
        });

        const page = await context.newPage();
        await page.goto(base.replace("surface=voice", "surface=" + surface));
        await page.locator(dockSelector).waitFor({ timeout: 60000 });
        await page
          .locator('section[aria-label^="Notifications"]')
          .first()
          .waitFor({ state: "attached" });
        if (surface !== "voice")
          await page.locator("[data-floating-avoid] textarea").first().focus();
        const states =
          width >= 768 || appears || height === 500
            ? [[height, 0]]
            : [
                [844, 0],
                [500, 0],
                [844, 34],
                [500, 34],
              ];
        const size = async (h, safe) => {
          await page.evaluate(
            (px) =>
              document.documentElement.style.setProperty(
                "--safe-area-bottom",
                px + "px",
              ),
            safe,
          );
          await page.setViewportSize({ width, height: h });
          await page.waitForTimeout(550);
        };
        const baseline = [];
        for (const [h, safe] of states) {
          await size(h, safe);
          const before = await grab(page);
          for (const pattern of [
            /^Leave call$/,
            /^(Unmute|Mute)$/,
            /^(Undeafen|Deafen)$/,
          ]) {
            if (
              !before.controls.some((c) => pattern.test(c.label) && c.reached)
            )
              throw new Error(
                "missing or unreachable " +
                  pattern +
                  " on " +
                  surface +
                  " " +
                  width +
                  " " +
                  JSON.stringify(before.controls),
              );
          }
          baseline.push(before);
        }
        await size(height, 0);
        if (appears) await switchDock(page, false);
        await show(page);
        const initial = await grab(page);
        if (appears) await switchDock(page, true);
        for (const [i, [h, safe]] of states.entries()) {
          if (!appears) await size(h, safe);
          const key = [
            side,
            engine.name(),
            surface,
            width + "x" + h,
            "safe" + safe,
            appears ? "appears" : height === 500 ? "short" : "resize",
          ].join("-");
          const before = baseline[i],
            after = await grab(page);
          const layout = (m) =>
            JSON.stringify([m.dock, m.controls.map((c) => [c.label, c.box])]);
          const same = layout(before) === layout(after);
          const covered = after.controls.filter((c) => c.area > 0).length;
          const leaveMiss = after.controls.some(
            (c) => c.label === "Leave call" && !c.reached,
          );
          const inside =
            !!after.toast &&
            after.toast[1] >= 0 &&
            after.toast[1] + after.toast[3] <= h;
          await page.screenshot({ path: out + "/" + key + ".png" });
          let gone = null;
          if (appears) {
            await switchDock(page, false);
            gone = await grab(page);
            await page.screenshot({ path: out + "/" + key + "-gone.png" });
          }
          const returned =
            !appears ||
            (!!gone.toast &&
              JSON.stringify(gone.toast) === JSON.stringify(initial.toast));
          const ok =
            same &&
            !!after.toast &&
            returned &&
            (surface === "voice" || !!after.composer);
          if (
            !ok ||
            (side === "after" &&
              (!inside ||
                covered ||
                leaveMiss ||
                after.controls.some((c) => !c.reached)))
          )
            bad++;
          console.log(
            "TOAST",
            key,
            JSON.stringify({
              ok,
              same,
              covered,
              leaveMiss,
              inside,
              returned,
              initial: initial.toast,
              gone: gone?.toast,
              before,
              after,
            }),
          );
        }
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
}
if (bad) process.exitCode = 6;
