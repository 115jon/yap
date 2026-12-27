// Measure the real, persistent audio error over a local voice fixture.
import { mkdirSync, readFileSync } from "node:fs";
import { chromium, firefox } from "playwright-core";

const [side, out] = process.argv.slice(2);
const base = `http://127.0.0.1:${process.env.PORT || 5241}/ui-fixtures?surface=voice&theme=dark`;
const error = "Couldn't connect your audio. Leave and join again.";
mkdirSync(out, { recursive: true });

const dockSelector = "[data-voice-dock]";
const toastSelector = '[data-sonner-toast] [data-kind="error"]';

async function read({ dockSelector, toastSelector, dismiss }) {
  if (dismiss) {
    const card = document.querySelector(toastSelector);
    const item = card.closest("[data-sonner-toast]");
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("no exit")), 1000);
      const observer = new MutationObserver(() => {
        if (item.dataset.removed !== "true") return;
        observer.disconnect();
        clearTimeout(timeout);
        resolve();
      });
      observer.observe(item, {
        attributes: true,
        attributeFilter: ["data-removed"],
      });
      card.querySelector('button[aria-label="Dismiss"]').click();
    });
  }
  const painted = (el) => {
    const box = el.getBoundingClientRect();
    const item = el.closest("[data-sonner-toast]");
    if (!item || !getComputedStyle(item).clipPath.startsWith("inset("))
      return box;
    const clip = item.getBoundingClientRect();
    const y = Math.max(box.top, clip.top);
    return new DOMRect(
      box.x,
      y,
      box.width,
      Math.max(0, Math.min(box.bottom, clip.bottom) - y),
    );
  };
  const rect = (el) => {
    if (!el) return null;
    const { x, y, width, height } = painted(el);
    return [x, y, width, height];
  };
  const dock = document.querySelector(dockSelector);
  const cards = [...document.querySelectorAll(toastSelector)];
  const toast = cards[0];
  const composer = document
    .querySelector("[data-floating-avoid] textarea")
    ?.closest("[data-floating-avoid]");
  const overlap = (el) =>
    cards.reduce((sum, card) => {
      if (!el) return 0;
      const a = painted(card),
        b = el.getBoundingClientRect();
      return (
        sum +
        Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
          Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
      );
    }, 0);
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
      toastHit: cards.some((card) => card.contains(hit)),
      area: overlap(button),
    });
  }
  return {
    dock: rect(dock),
    toast: rect(toast),
    cards: cards.map(rect),
    dismiss: cards.map((card) => {
      const button = card.querySelector('button[aria-label="Dismiss"]');
      if (!button) return false;
      const [x, y, w, h] = rect(button);
      return button.contains(document.elementFromPoint(x + w / 2, y + h / 2));
    }),
    overDock: overlap(dock),
    composer: rect(composer),
    overComposer: overlap(composer),
    controls,
  };
}
const grab = (page) => page.evaluate(read, { dockSelector, toastSelector });
const switchDock = async (page, on) => {
  const trace = page.evaluate(async (selector) => {
    const positions = [];
    const start = performance.now();
    do {
      const y = document.querySelector(selector)?.getBoundingClientRect().top;
      if (y !== positions.at(-1)) positions.push(y);
      await new Promise(requestAnimationFrame);
    } while (performance.now() - start < 500);
    return positions;
  }, toastSelector);
  await page.evaluate(
    (detail) =>
      window.dispatchEvent(new CustomEvent("fixture-bar", { detail })),
    on,
  );
  await page
    .locator(dockSelector)
    .waitFor({ state: on ? "visible" : "detached" });
  await page.waitForTimeout(550);
  return trace;
};
const show = async (page, kind) => {
  await page.evaluate(
    async ({ message, kind }) => {
      const { toast } = await import("/src/components/ui/toast.tsx");
      if (kind === "stack" || kind.startsWith("equal-")) {
        toast.error(message);
        toast.error(message);
      } else if (kind === "collapsed") {
        toast.error("Upload failed.", {
          description:
            "The connection was interrupted before your attachment finished uploading. Check your connection and try sending the file again.",
        });
        toast.error("Couldn't save your settings.");
      }
      toast.error(
        message,
        kind === "description"
          ? {
              description:
                "Check the microphone permission for this site, then try the call again.",
            }
          : undefined,
      );
    },
    { message: error, kind },
  );
  await page
    .locator(toastSelector)
    .filter({ hasText: error })
    .first()
    .waitFor();
  await page.waitForTimeout(500);
  if (kind === "stack") {
    await page.locator(toastSelector).first().hover();
    await page
      .locator('[data-sonner-toast][data-expanded="true"]')
      .nth(2)
      .waitFor();
    await page.waitForTimeout(500);
  }
};

let bad = 0;
const cases = [
  { width: 1280, kind: "equal-dark" },
  { width: 1280, kind: "equal-light" },
  { width: 390, height: 844, kind: "collapsed" },
  { width: 390, height: 844, kind: "stack" },
  { width: 390, height: 500, kind: "stack" },
  { width: 390, height: 500, kind: "stack", surface: "dm-call-active" },
  { width: 390, height: 500, kind: "description", surface: "dm-call-video" },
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
      kind = "single",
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
        const equal = kind.startsWith("equal-");
        const theme = kind === "equal-light" ? "light" : "dark";
        await page.goto(
          base
            .replace("surface=voice", "surface=" + surface)
            .replace("theme=dark", "theme=" + theme),
        );
        await page.locator(dockSelector).waitFor({ timeout: 60000 });
        if (equal)
          await page.waitForFunction(
            (expected) =>
              getComputedStyle(document.documentElement)
                .getPropertyValue("--t-scheme")
                .trim() === expected,
            theme,
          );
        await page
          .locator('section[aria-label^="Notifications"]')
          .first()
          .waitFor({ state: "attached" });
        if (surface !== "voice")
          await page.locator("[data-floating-avoid] textarea").first().focus();
        const states =
          width >= 768 || appears || height === 500 || kind !== "single"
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
        await show(page, kind);
        const initial = await grab(page);
        const up = appears ? await switchDock(page, true) : [];
        for (const [i, [h, safe]] of states.entries()) {
          if (!appears) await size(h, safe);
          const key = [
            side,
            engine.name(),
            surface,
            width + "x" + h,
            "safe" + safe,
            kind !== "single"
              ? kind
              : appears
                ? "appears"
                : height === 500
                  ? "short"
                  : "resize",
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
          const inside = after.cards.every(
            ([x, y, w, ch]) =>
              x >= 0 && x + w <= width && y >= 0 && y + ch <= h,
          );
          await page.screenshot({ path: out + "/" + key + ".png" });
          if (equal) {
            const path = out + "/" + key + "-area.png";
            const area = await page.screenshot({
              path,
              clip: { x: 856, y: 568, width: 424, height: 192 },
            });
            const heights = await page
              .locator(toastSelector)
              .evaluateAll((cards) => cards.map((card) => card.offsetHeight));
            const collapsed = await page
              .locator('[data-sonner-toast][data-expanded="false"]')
              .count();
            const samePixels =
              side === "before"
                ? null
                : area.equals(
                    readFileSync(
                      out +
                        "/" +
                        key.replace(/^after-/, "before-") +
                        "-area.png",
                    ),
                  );
            console.log(
              "SHADOW",
              key,
              JSON.stringify({ heights, collapsed, samePixels }),
            );
            if (
              collapsed !== 3 ||
              after.toast[1] !== 641 ||
              heights.some((h) => h !== 68) ||
              samePixels === false
            )
              bad++;
          }
          let gone = null;
          let down = [];
          if (appears) {
            down = await switchDock(page, false);
            gone = await grab(page);
            await page.screenshot({ path: out + "/" + key + "-gone.png" });
          }
          const returned =
            !appears ||
            (!!gone.toast &&
              JSON.stringify(gone.toast) === JSON.stringify(initial.toast));
          const ok =
            same &&
            after.cards.length ===
              (kind === "stack" || kind === "collapsed" || equal ? 3 : 1) &&
            up.length <= 2 &&
            down.length <= 2 &&
            returned &&
            (surface === "voice" || !!after.composer);
          if (
            !ok ||
            (side === "after" &&
              (!inside ||
                covered ||
                after.overDock ||
                after.overComposer ||
                !(kind === "collapsed" || equal
                  ? after.dismiss[0]
                  : after.dismiss.every(Boolean)) ||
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
              up,
              down,
              gone: gone?.toast,
              before,
              after,
            }),
          );
          if (kind === "single" && surface === "dm-call-active") {
            // Move the same mounted dock by the measured audio/video stage delta.
            const stage = page
              .locator(dockSelector)
              .locator("..")
              .locator("xpath=preceding-sibling::*[1]");
            for (const delta of [81, 0]) {
              await stage.evaluate((el, delta) => {
                el.style.height = delta ? el.offsetHeight + delta + "px" : "";
              }, delta);
              await page.waitForTimeout(500);
              const moved = await grab(page);
              console.log("STAGE", key, delta, JSON.stringify(moved));
              if (
                moved.dock[1] !== after.dock[1] + delta ||
                (side === "after" &&
                  (moved.overDock ||
                    moved.controls.some((c) => !c.reached) ||
                    (!delta && moved.toast[1] !== after.toast[1])))
              )
                bad++;
            }
          }
          if (
            kind === "single" &&
            !appears &&
            width === 390 &&
            height === 500 &&
            surface === "voice"
          ) {
            const exiting = await page.evaluate(read, {
              dockSelector,
              toastSelector,
              dismiss: true,
            });
            console.log("EXIT", key, JSON.stringify(exiting));
            if (side === "after" && exiting.controls.some((c) => !c.reached))
              bad++;
          }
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
